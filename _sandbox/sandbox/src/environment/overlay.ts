import { queueOnFile } from "@intentic/base/fs";
import { isOfficialSandboxImage } from "@intentic/sandbox-contract/policy/overlay-lint";
import type { Environment, EnvironmentComposition, LiveEnvironment } from "@intentic/sandbox-contract/schemas/environment";
import { builtFromCheckout, rebuildPending, type SandboxBuild } from "@intentic/sandbox-contract/state/sandbox-build";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import type { Services } from "../composition.js";
import type { Config } from "../env.config.js";
import { opt } from "../opt.js";
import { customPathOf } from "./auto-drafts.js";
import { type OverlayStep, orderAfter } from "./block-order.js";
import { renderBlocks, splitBlocks, uniqueBlocks, withoutRepeats } from "./overlay-blocks.js";
import { liveEnvironmentNow } from "./live/live-environment.js";
import { privacyPackFragments } from "./privacy-pack.js";
import { rustCachePackFragments } from "./packs/rust-cache-pack.js";
import { statePath } from "../state-paths.js";

// THE TWO BUILDS A SANDBOX HOLDS: the one it runs, read off what the runner stamped on its container (runningBuild), and
// the overlay it wants, composed from its inputs on every ask (composeEnvironment). Every comparison between them is the
// contract's (state/sandbox-build.ts); the proposals and approvals that feed the custom section are environment.ts's.

// The composed overlay, written where `ic` copies it from; and the owner-approved custom section, one of its inputs.
export const approvedPath = (services: Services): string => statePath(services.workspace.root, ".intentic/local/environment.approved.Dockerfile");
export const customPath = (services: Services): string => customPathOf(services.workspace.root);

// Extends the image this sandbox is actually on, not a fixed tag, so a rebuild can't silently roll it back.
const RELEASE_IMAGE = "ghcr.io/intentic/sandbox:stable";

// Both inputs are runner-set, never agent-writable. `baseImage` wins since `runningImage` after a rebuild is the
// overlay's own tag, not a base; an unofficial ref is only honoured when the runner named it explicitly (the dev
// image).
export const baseImageOf = (baseImage: string | undefined, runningImage: string | undefined): string => {
    if (baseImage !== undefined && baseImage.trim() !== "") {
        return baseImage.trim();
    }
    const running = runningImage?.trim() ?? "";
    return isOfficialSandboxImage(running) ? running : RELEASE_IMAGE;
};

// The base named exactly: its reference with the registry digest the runner read (`ghcr.io/intentic/sandbox:stable@sha256:…`,
// which docker pulls by the digest and a reader still sees the channel in). For what a sandbox records about itself, a
// definition's `baseImage`; never what an overlay composes FROM, which follows the channel's tag. A reference that
// already names a digest, or a digest that is not one, leaves the reference as it is.
export const pinnedBase = (base: string, digest: string): string =>
    base.includes("@") || !/^sha256:[0-9a-f]{64}$/u.test(digest) ? base : `${base}@${digest}`;

// The build this container runs, as the runner stamped it on the container, none of it agent-writable: the one place a
// SandboxBuild is read off this sandbox, for the Environment card, runner parity and the needs alike. Its overlay is the
// one a live apply put into it since, when one did (live/live-environment.ts): the files are that build's now. That marker
// is a file in the container, so it moves only what this sandbox says it runs; what ic builds is ic's own record.
export const runningBuild = (
    { baseImage, image, baseDigest, environmentHash }: Config["sandbox"],
    live: LiveEnvironment | undefined = liveEnvironmentNow(environmentHash),
): SandboxBuild => ({
    base: baseImage.trim() === "" ? image.trim() : baseImage.trim(),
    ...opt("baseDigest", baseDigest === "" ? undefined : baseDigest),
    ...opt("overlay", live?.hash ?? (environmentHash === "" ? undefined : environmentHash)),
});

// Composed overlay must extend the official sandbox image; the FROM line is pinned in composeEnvironment, and every
// executor (`ic`, the hosted rebuild) re-checks it via the contract's `hasOfficialBase`.

const HEADER =
    "# Composed by the intentic sandbox daemon: do not edit by hand.\n" +
    "# Capability fragments are daemon-owned; the custom section mirrors .intentic/config/environment.custom.Dockerfile.";
const CUSTOM_MARKER = "# ---- custom (owner-approved) ----";
// Over fragments built after some of the owner's steps (block-order.ts), so none reads as part of the block above it.
const ADDED_MARKER = "# ---- added since, by an extension or a connection ----";

// Writes a derived file only when its content actually changed; on a read-triggered recompose, an unconditional write
// would retrigger the workspace watcher into refetching the same query forever.
export const writeComposed = async (services: Services, path: string, content: string): Promise<void> => {
    if ((await services.files.read(path)) === content) {
        return;
    }
    await services.files.write(path, content);
};

// On a hosted VM, already root over the whole machine, `# intentic:runtime` lines (privileges for a docker-run
// executor) are meaningless; stripped here along with any fragment left with no real instruction after they're gone.
const withoutRuntimeDirectives = (fragments: readonly string[]): string[] =>
    fragments
        .map((fragment) =>
            fragment
                .split("\n")
                .filter((line) => !line.trim().startsWith("# intentic:runtime"))
                .join("\n")
                .trim(),
        )
        .filter((fragment) => fragment.split("\n").some((line) => line.trim() !== "" && !line.trim().startsWith("#")));

// The steps of an overlay in the listed order (block-order.ts), each by the hash of its trimmed steps: every capability
// fragment, unnamed, then every custom-section block by its tool's name.
const listedSteps = (fragments: readonly string[], custom: string): OverlayStep[] => [
    ...fragments.map((body): OverlayStep => ({ custom: false, name: "", body, hash: sha256Hex(body.trim()) })),
    ...uniqueBlocks(splitBlocks(custom)).map(({ name, body }): OverlayStep => ({ custom: true, name, body, hash: sha256Hex(body.trim()) })),
];

// Steps in another order than the listed one, each run of the owner's or of contributed ones under its marker.
const renderSteps = (steps: readonly OverlayStep[]): string[] =>
    steps.flatMap((step, index) => {
        const body = step.custom ? renderBlocks([step]) : step.body;
        const opens = step.custom !== (steps[index - 1]?.custom ?? false);
        return opens ? [step.custom ? CUSTOM_MARKER : ADDED_MARKER, body] : [body];
    });

export interface ComposedOverlay {
    readonly content: string;
    readonly hash: string;
}

interface OverlayRecipe {
    readonly content: string;
    // What the same steps read in the listed order, where `content` has them in another.
    readonly listed?: string | undefined;
    readonly fragments: readonly string[];
    readonly steps: readonly OverlayStep[];
}

// Keeps the overlay's composition record and writes it where `ic` copies it from (recreate.blood APPROVED_FILE). The record
// first: the file is read back by it (writtenBlocks). What the record keeps is each step's hash, in the order built, so
// "does the running build carry this block" is answered by content (carriedBy) rather than by which overlay was newest
// when something was approved.
const materialize = async (services: Services, { content, listed, steps }: OverlayRecipe): Promise<ComposedOverlay> => {
    const hash = sha256Hex(content);
    await services.runtimeInstalls.recordComposition({
        hash,
        at: Date.now(),
        blocks: steps.map((step) => ({ name: step.name, hash: step.hash })),
        ...opt("listedHash", listed === undefined ? undefined : sha256Hex(listed)),
    });
    await writeComposed(services, approvedPath(services), content);
    return { content, hash };
};

const compositionOf = async (services: Pick<Services, "runtimeInstalls">, hash: string): Promise<EnvironmentComposition | undefined> =>
    (await services.runtimeInstalls.read()).compositions?.find((entry) => entry.hash === hash);

// The blocks of the overlay last written, in its order; none when nobody wrote one or its record is gone.
const writtenBlocks = async (services: Services): Promise<EnvironmentComposition["blocks"]> => {
    const written = await services.files.read(approvedPath(services));
    return written === undefined ? [] : ((await compositionOf(services, sha256Hex(written)))?.blocks ?? []);
};

// The blocks of the build this container runs, in its order. A build made by an update is on no record here until its
// daemon composes it: it was laid out after the overlay last written (compose-overlay.ts), so this reads the same one.
const runningBlocks = async (services: Services): Promise<EnvironmentComposition["blocks"]> => {
    const running = runningBuild(services.config.sandbox).overlay;
    return running === undefined ? [] : ((await compositionOf(services, running))?.blocks ?? (await writtenBlocks(services)));
};

/**
 * What an overlay's steps are laid out after (block-order.ts): the build this container runs; the overlay last written,
 * for an image asked before a swap onto it, which cannot see what a live apply put into the container; or nothing, for a
 * container that is new.
 */
export type LaidAfter = "running" | "written" | "nothing";

// The overlay these inputs compose, read and never written: its content and the capability fragments in it, or
// undefined when this sandbox wants none. What composeNow materializes, and what the image's own composer prints for
// `ic` before a swap onto it (compose-overlay.ts), so the two can never compose differently.
export const composedOverlay = async (services: Services, after: LaidAfter = "running"): Promise<OverlayRecipe | undefined> => {
    const capabilities = await services.capabilities.list();
    // Once per tool: a section an older release appended a repeat to builds that tool once, not once per copy.
    const custom = withoutRepeats(((await services.files.read(customPath(services))) ?? "").trim());
    // Each source reads files of its own, so they are read side by side.
    const [ofCapabilities, ofWorkspaceExtensions, ofProviders, ofPrivacy] = await Promise.all([
        Promise.all(capabilities.map((capability) => services.environmentSources.capabilityFragments(capability))),
        services.environmentSources.workspaceExtensionFragments(),
        // Helper binaries a connected provider needs, for a base image that doesn't already bake them.
        services.environmentSources.providerPackFragments(),
        // The privacy shield's readers, while its policy asks for one.
        privacyPackFragments(services),
    ]);
    const sourced = [...ofCapabilities.flat(), ...ofWorkspaceExtensions, ...ofProviders, ...ofPrivacy];
    // The Rust compiler cache, wherever any of the above or the custom section installs Rust, or the Nix declaration lists
    // it (rust-cache-pack.ts).
    const contributed = [...new Set([...sourced, ...(await rustCachePackFragments(services, [...sourced, custom]))])].toSorted();
    const fragments = services.config.sandbox.vm ? withoutRuntimeDirectives(contributed) : contributed;
    // The base this container was built from, so a rebuild is version-preserving rather than a silent rollback.
    const base = baseImageOf(services.config.sandbox.baseImage, services.config.sandbox.image);
    if (fragments.length === 0 && custom === "") {
        // Built from an overlay now empty; keep a bare one so the owner has a hash-pinned path back to stock.
        return runningBuild(services.config.sandbox).overlay === undefined
            ? undefined
            : { content: `${HEADER}\n\nFROM ${base}\n`, fragments: [], steps: [] };
    }
    const contentOf = (sections: readonly string[]): string => `${[HEADER, `FROM ${base}`, ...sections].join("\n\n")}\n`;
    // The owner's section byte for byte as written.
    const listed = contentOf([...fragments, ...(custom === "" ? [] : [CUSTOM_MARKER, custom])]);
    const inOrder = listedSteps(fragments, custom);
    const built = after === "nothing" ? [] : await (after === "running" ? runningBlocks : writtenBlocks)(services);
    const steps = orderAfter(built, inOrder);
    return steps.every((step, index) => step === inOrder[index])
        ? { content: listed, fragments, steps }
        : { content: contentOf(renderSteps(steps)), listed, fragments, steps };
};

const composeNow = async (services: Services): Promise<ComposedOverlay | undefined> => {
    const composed = await composedOverlay(services);
    if (composed === undefined) {
        await services.files.remove(approvedPath(services));
        return undefined;
    }
    return await materialize(services, composed);
};

// THE OVERLAY THIS SANDBOX WANTS, composed from its inputs now: the base it runs, every capability's fragment and the
// owner-approved custom section; undefined when it wants none. Everything that asks "what would a rebuild build" (the
// Environment card, a capability's "rebuild needed", a runner's overlay) asks this, never the file it writes: that copy
// was the answer once, kept fresh by each writer remembering to recompose, and a land, a commit or a hand edit moved an
// input behind it; a rebuild baked the stale copy and the card read "pending rebuild" right after (2026-10-12, the
// second time). One compose at a time per file, so the last to write composed from the newest inputs.
export const composeEnvironment = async (services: Services): Promise<ComposedOverlay | undefined> =>
    await queueOnFile(approvedPath(services), () => composeNow(services));

// The overlay a new runner is built from: this sandbox's in the listed order, which is the one the runner's own daemon
// composes, extending the published image where this one was built from a checkout. That image is a local tag of the
// computer that built it, so on any other the runner failed before it started (2026-12-28, radarsu-worker), and a runner
// follows the published release anyway (ic recreate.blood update_leaves_checkout).
export const runnerOverlay = async (services: Services): Promise<ComposedOverlay | undefined> => {
    const own = await composedOverlay(services, "nothing");
    if (own === undefined) {
        return undefined;
    }
    const { base } = runningBuild(services.config.sandbox);
    const content = builtFromCheckout({ base }) ? own.content.replace(`\nFROM ${base}\n`, `\nFROM ${RELEASE_IMAGE}\n`) : own.content;
    return { content, hash: sha256Hex(content) };
};

// The build this container runs, as another sandbox's is compared with it (runner parity): two that installed the same
// steps in another order are level, so its overlay goes by the hash the listed order has.
export const comparableBuild = async (services: Services): Promise<SandboxBuild> => {
    const build = runningBuild(services.config.sandbox);
    return build.overlay === undefined ? build : { ...build, overlay: (await compositionOf(services, build.overlay))?.listedHash ?? build.overlay };
};

// The overlay this sandbox wants now, where it is one it does not run.
export const overlayWaiting = async (services: Services): Promise<ComposedOverlay | undefined> => {
    const wanted = await composeEnvironment(services);
    return rebuildPending(wanted?.hash, runningBuild(services.config.sandbox).overlay) ? wanted : undefined;
};

// Whether there is one: what a change to an input answers its caller with.
export const rebuildNeeded = async (services: Services): Promise<boolean> => (await overlayWaiting(services)) !== undefined;

// What the runner stamped on THIS container, none of it agent-writable: the overlay it was built from, the name a
// rebuild targets, and whether its base was compiled from a checkout rather than published. That last one is the
// dogfood shape, and it changes what the Environment card can offer: such a sandbox is rebuilt from its checkout, and
// an update would move it onto the published image rather than refresh it.
export const containerFacts = (sandbox: Config["sandbox"]): Pick<Environment, "appliedHash" | "composeCredentials" | "container" | "localImage" | "manager"> => {
    const build = runningBuild(sandbox);
    return {
        ...opt("appliedHash", build.overlay),
        ...opt("container", sandbox.name === "" ? undefined : sandbox.name),
        ...opt("localImage", builtFromCheckout(build) ? { base: build.base, ...opt("root", sandbox.devRoot) } : undefined),
        ...opt("manager", sandbox.manager),
        ...opt("composeCredentials", sandbox.manager === undefined ? undefined : sandbox.composeCredentials),
    };
};

// The blocks the running build carries, by the hash of their steps (listedSteps), read from the record of the
// overlay it was built from: none on a stock image, unknown when that overlay's record is no longer kept.
export const carriedBy = async (services: Services): Promise<ReadonlySet<string> | undefined> => {
    const running = runningBuild(services.config.sandbox).overlay;
    if (running === undefined) {
        return new Set();
    }
    const built = await compositionOf(services, running);
    return built === undefined ? undefined : new Set(built.blocks.map((block) => block.hash));
};
