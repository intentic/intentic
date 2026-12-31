import { RUNNER_CAPABILITIES, runnerSlug } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import type { Services } from "../composition.js";
import { adoptDefinitionSettings } from "../definition/apply-definition.js";
import { opt } from "../opt.js";
import { emitDefinitionToml, parseDefinitionToml, settingsDefinition } from "../definition/definition.js";
import { memorySettingsStore } from "../harness/route-stores.testing.js";
import { NIX_DRIFT_SUBJECT, parentNixForTest } from "../environment/nix/nix-runner-gap.js";
import { runnerSummaries } from "./runner-peer.js";

// Must match ic's own spelling (runner.blood SLUG_PREFIX), or the update/rebuild flow addresses a container that doesn't
// exist.
test("a runner's container is its name under ic's prefix", () => {
    expect(runnerSlug("rig")).toBe("runner-rig");
});

// The parity loop's two halves, tested without a socket: the parent's drift lines, and the runner's adopt. Adopting
// what the parent would send is what makes the drift go empty.

const summaryServices = (input: {
    parentSettings?: Record<string, unknown>;
    parentOverlayHash?: string;
    parentBase?: string;
    parentDigest?: string;
    runnerToml?: string;
    state?: Record<string, unknown>;
    facts?: Record<string, unknown>;
}): Services =>
    ({
        // Nothing is there, so the environment asks for no hardware.
        workspace: { root: "/nowhere" },
        config: {
            sandbox: { image: "", baseImage: input.parentBase ?? "", baseDigest: input.parentDigest ?? "", channel: "", environmentHash: input.parentOverlayHash ?? "" },
        },
        sandboxSettings: { get: async () => ({ ...input.parentSettings }) },
        // The overlay `built-in-turn` has its steps in another order than the listed one, which hashes to `h1`.
        runtimeInstalls: { read: async () => ({ installs: [], compositions: [{ hash: "built-in-turn", at: 0, blocks: [], listedHash: "h1" }] }) },
        runners: { list: async () => [{ id: "rig" }] },
        runnerHub: {
            // Never connected announces nothing; a connected runner carries its hello's claim beside the socket state.
            state: () =>
                input.state?.["image"] === undefined
                    ? { online: false }
                    : {
                          online: true,
                          ...opt("facts", input.facts),
                          announced: {
                              version: "0.0.0",
                              capabilities: [...RUNNER_CAPABILITIES],
                              ...input.state,
                              ...(input.runnerToml === undefined ? {} : { definitionToml: input.runnerToml }),
                          },
                      },
        },
    }) as unknown as Services;

// A runner's hello claim, built by the same helper the real link uses, so this test moves with the format.
const runnerClaim = async (settings: Record<string, unknown>): Promise<string> =>
    emitDefinitionToml(await settingsDefinition({ sandboxSettings: { get: async () => settings } } as unknown as Services));

test("agreement is an EMPTY drift list, distinct from the absent one a silent runner gets", async () => {
    const toml = await runnerClaim({ chatPages: false });
    const agreeing = await runnerSummaries(
        summaryServices({
            parentSettings: { chatPages: false },
            parentOverlayHash: "h1",
            runnerToml: toml,
            state: { image: "img", overlayHash: "h1" },
        }),
    );
    expect(agreeing[0]?.drift).toEqual([]);

    const silent = await runnerSummaries(summaryServices({ state: {} }));
    expect(silent[0]?.drift).toBeUndefined();
});

test("a runner with this sandbox's steps in the listed order is level with it, whatever order they were added in here", async () => {
    const [summary] = await runnerSummaries(
        summaryServices({
            parentOverlayHash: "built-in-turn",
            parentBase: "ghcr.io/intentic/sandbox:stable",
            state: { image: "img", baseImage: "ghcr.io/intentic/sandbox:stable", overlayHash: "h1" },
        }),
    );
    expect(summary).toMatchObject({ parity: "current", drift: [] });
});

test("a differing overlay hash and a differing setting each earn their line", async () => {
    const toml = await runnerClaim({});
    const summaries = await runnerSummaries(
        summaryServices({
            parentSettings: { chatPages: false },
            parentOverlayHash: "h1",
            runnerToml: toml,
            state: { image: "img", overlayHash: "h2" },
        }),
    );
    // The setting's remedy is the sync door, keyed off the "Setting " subject prefix.
    expect(summaries[0]?.drift?.map((line) => line.subject)).toEqual(["Environment overlay", "Setting chatPages"]);
});

test("a claim that does not parse costs its drift lines, never the list", async () => {
    const summaries = await runnerSummaries(summaryServices({ parentOverlayHash: "", runnerToml: "not = [valid", state: { image: "img" } }));
    expect(summaries[0]?.drift?.map((line) => line.subject)).toEqual(["Declared settings"]);
});

test("adopt REPLACES: an omitted key returns to its default, and adopting the parent's claim ends the drift", async () => {
    const sandboxSettings = memorySettingsStore({ documentSearch: false });
    const runner = { sandboxSettings } as unknown as Services;

    // The parent's claim omits documentSearch and sets chatPages; the runner starts with the opposite.
    const parentClaim = await runnerClaim({ chatPages: false });
    const applied = await adoptDefinitionSettings(runner, parseDefinitionToml(parentClaim));
    expect(applied).toEqual(["chatPages"]);
    const stored = await sandboxSettings.get();
    expect(stored.chatPages).toBe(false);
    expect(stored.documentSearch).toBe(SandboxSettingsSchema.parse({}).documentSearch);

    expect(await runnerClaim(stored)).toBe(parentClaim);
});

// The badge is buildParity (state/sandbox-build.ts) over the parent's stamped build and the runner's hello: the base by
// digest when both read one, the overlay by hash, and an overlay build's own tag never, since it names its container.
test("a runner's badge compares its announced base and overlay with the build this sandbox runs", async () => {
    const stable = "ghcr.io/intentic/sandbox:stable";
    const digest = `sha256:${"ab".repeat(32)}`;
    const parity = async (state: Record<string, unknown>): Promise<string | undefined> =>
        (await runnerSummaries(summaryServices({ parentBase: stable, parentDigest: digest, parentOverlayHash: "h1", state })))[0]?.parity;
    expect(await parity({ image: "intentic-sandbox-env-runner-omen:h1", baseImage: stable, baseDigest: digest, overlayHash: "h1" })).toBe("current");
    expect(await parity({ image: "intentic-sandbox-env-runner-omen:h1", baseImage: stable, baseDigest: `sha256:${"cd".repeat(32)}`, overlayHash: "h1" })).toBe("outdated");
    expect(await parity({ image: "intentic-sandbox-env-runner-omen:h2", baseImage: stable, baseDigest: digest, overlayHash: "h2" })).toBe("outdated");
    // A runner from before the hello named its base is measured by its own image; one started by hand names none.
    expect(await parity({ image: stable, overlayHash: "h1" })).toBe("current");
    expect(await parity({ image: "dev", overlayHash: "h1" })).toBe("unknown");
    // 2026-12-27: under a checkout-built parent omen read "unknown", so Devices offered no Update for the build the chat asked to update.
    expect(await parity({ image: "dev", overlayHash: "h1", capabilities: ["sync-keeps-work"] })).toBe("outdated");
});

// (2026-12-15) shinobi-society's runner on omen read "current" after its update, its overlay matching, while it had no
// Nix profile and the parent's Rust lived in one: three subagents there met `cargo: command not found`.
test("a runner whose Nix profile lacks this sandbox's packages earns a line; one that never said, or has them, does not", async () => {
    parentNixForTest(async () => ["intentic.rust", "fd"]);
    try {
        const drift = async (facts?: Record<string, unknown>) =>
            (await runnerSummaries(summaryServices({ parentOverlayHash: "h1", state: { image: "img", overlayHash: "h1" }, ...opt("facts", facts) })))[0]?.drift;
        const idle = { cpus: 8, memoryMb: 16_384, freeDiskMb: 50_000, load: 0 };
        const none = await drift({ ...idle, nixPackages: [] });
        expect(none?.map((line) => line.subject)).toEqual([NIX_DRIFT_SUBJECT]);
        expect(await drift({ ...idle, nixPackages: ["fd"] })).toHaveLength(1);
        expect(await drift({ ...idle, nixPackages: ["fd", "intentic.rust", "ripgrep"] })).toEqual([]);
        // A runner from before the question, or not measured yet, is not known to lack anything.
        expect(await drift(idle)).toEqual([]);
        expect(await drift()).toEqual([]);
        // A sandbox with no Nix profile of its own holds no runner's against it.
        parentNixForTest(async () => undefined);
        expect(await drift({ ...idle, nixPackages: [] })).toEqual([]);
        // Matching package names with a stale declaration hash still earn drift until the rebuilt profile matches.
        const v1 = `sha256:${"1".repeat(64)}`;
        const v2 = `sha256:${"2".repeat(64)}`;
        parentNixForTest(async () => ({ packages: ["intentic.rust", "fd"], declarationHash: v2 }));
        expect((await drift({ ...idle, nixPackages: ["intentic.rust", "fd"], nixDeclarationHash: v1 }))?.map((line) => line.subject)).toEqual([NIX_DRIFT_SUBJECT]);
        expect((await drift({ ...idle, nixPackages: ["intentic.rust", "fd"], nixDeclarationHash: "" }))?.map((line) => line.subject)).toEqual([NIX_DRIFT_SUBJECT]);
        expect(await drift({ ...idle, nixPackages: ["intentic.rust", "fd"], nixDeclarationHash: v2 })).toEqual([]);
        // A declaration that asks for nothing builds no profile on a runner that has none, so it is held against none; one
        // that has a profile of its own still differs.
        parentNixForTest(async () => ({ packages: [], declarationHash: v2, asksNothing: true }));
        expect(await drift({ ...idle, nixPackages: [], nixDeclarationHash: "" })).toEqual([]);
        expect(await drift({ ...idle, nixPackages: ["fd"], nixDeclarationHash: v1 })).toHaveLength(1);
        // An expression of someone's own names no package and still asks for something.
        parentNixForTest(async () => ({ packages: [], declarationHash: v2 }));
        expect(await drift({ ...idle, nixPackages: [], nixDeclarationHash: "" })).toHaveLength(1);
        parentNixForTest(async () => ({ packages: ["intentic.rust", "fd"], declarationHash: v2 }));
        // A runner that predates nixDeclarationHash stays unknown for hash comparison when all named packages match.
        expect(await drift({ ...idle, nixPackages: ["intentic.rust", "fd"] })).toEqual([]);
        // Markerless custom expressions (empty nixPackages) still drift on missing or stale provenance and clear on match.
        parentNixForTest(async () => ({ packages: [], declarationHash: v2 }));
        expect((await drift({ ...idle, nixPackages: [], nixDeclarationHash: "" }))?.[0]?.detail).toContain("has no Nix profile matching");
        expect((await drift({ ...idle, nixPackages: [], nixDeclarationHash: v1 }))?.[0]?.detail).toContain("stale Nix profile");
        expect(await drift({ ...idle, nixPackages: [], nixDeclarationHash: v2 })).toEqual([]);
    } finally {
        parentNixForTest(undefined);
    }
});
