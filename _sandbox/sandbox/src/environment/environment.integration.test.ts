import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import type { Services } from "../composition.js";
import { environmentSourcesOf } from "../environment-composers.js";
import { environmentSourcesFake } from "../seams/environment-sources.testing.js";
import { unstubbed } from "@intentic/testing";
import { readWorkspaceFile, removeWorkspacePath, writeWorkspaceFile } from "../workspace/files/workspace-files.js";
import { AUTO_MARKER } from "./auto-drafts.js";
import { readEnvironmentContents } from "./contents.js";
import { fileRuntimeInstallsStore } from "./runtime-installs.js";
import { DEFAULT_PRIVACY_SHIELD } from "@intentic/sandbox-contract/schemas/privacy";
import { rebuildPending } from "@intentic/sandbox-contract/state/sandbox-build";
import { hasOfficialBase } from "@intentic/sandbox-contract/policy/overlay-lint";
import { approveDraft, approveEnvironment, decideRuntimeInstall, draftsDir, proposalPath, proposeDraft, readEnvironment, rejectDraft, rejectEnvironment, removeFromEnvironment } from "./environment.js";
import { approvedPath, composeEnvironment, composedOverlay, customPath, baseImageOf, pinnedBase, withoutRuntimeDirectives } from "./overlay.js";
import { readPack } from "../image/packs.js";
import { PROVIDER_MODULES } from "../runtimes/runtime-table.js";

// Pins PACK_STAMPS_DIR to an empty directory so every compose here means "no base image bakes this pack," regardless of
// whether the machine running the suite has /opt/packs (CI does not, a sandbox does).
process.env["INTENTIC_PACK_STAMPS_DIR"] = mkdtempSync(join(tmpdir(), "environment-stamps-"));
// And the Nix profile to a root that holds none, so no row or answer comes from the /nix of whatever machine runs it; the
// one test about the profile points it at a fake of its own.
process.env["INTENTIC_NIX_ROOT"] = mkdtempSync(join(tmpdir(), "environment-no-nix-"));

// A proposal is custom-section content only: the daemon owns the FROM.
const CUSTOM = "RUN apt-get update && apt-get install -y cowsay\n";

// The moving release tag the base falls back to when nothing official is available.
const RELEASE = "ghcr.io/intentic/sandbox:stable";

// The real first-party connectors/discord extensions, so a cli capability's image fragment resolves.
const EXTENSIONS_DIR = join(repoRoot(import.meta.url), "_extensions");

const stubServices = (environmentHashApplied = "", capabilities: Capability[] = [], image = "", baseImage = ""): Services => {
    const services: Services = unstubbed<Services>("services", {
        // The real fragment sources over these very services, as composition.ts fills the port.
        environmentSources: environmentSourcesOf(() => services),
        // The real module list: which packs a connected provider wants is each module's own answer.
        providerModules: PROVIDER_MODULES,
        config: unstubbed<Services["config"]>("config", {
            // `sandbox` is spelled out whole, not stubbed: a throw-on-read stand-in would make an unread field look
            // set.
            sandbox: {
                profile: "container",
                port: 8787,
                host: "0.0.0.0",
                publicUrl: "",
                vm: false,
                grant: "",
                allowUnauthenticated: false,
                environmentHash: environmentHashApplied,
                name: "intentic-sandbox-demo",
                image,
                baseImage,
                baseDigest: "",
                channel: "",
                previousImage: "",
                definitionSeed: "",
                devRoot: undefined,
                manager: undefined,
                composeCredentials: undefined,
                prewarm: false,
                projectDir: "",
            },
            extensionsDir: EXTENSIONS_DIR,
            // Read by the provider-pack fragment source (codexConnected) on every compose, empty: no provider.
            openaiApiKey: "",
        }),
        workspace: unstubbed<Services["workspace"]>("workspace", { root: mkdtempSync(join(tmpdir(), "environment-")) }),
        files: unstubbed<Services["files"]>("files", { read: readWorkspaceFile, write: writeWorkspaceFile, remove: removeWorkspacePath }),
        // Real store on the throwaway root; readEnvironment folds the ledger in, so a stub would throw immediately.
        runtimeInstalls: fileRuntimeInstallsStore(join(tmpdir(), `runtime-installs-${Math.random().toString(36).slice(2)}.json`)),
        logger: unstubbed<Services["logger"]>("logger", { warn: () => undefined }),
        // Titles the card names installing sessions by; s1 is known, every other id is not.
        agents: unstubbed<Services["agents"]>("agents", {
            get: (id: string) =>
                id === "s1" ? unstubbed<NonNullable<ReturnType<Services["agents"]["get"]>>>("summary", { title: "Cross-build the ic binaries" }) : undefined,
        }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => capabilities }),
        // Empty auth dir plus no xAI sign-in means compose carries no provider fragments, which these tests assume.
        authRoot: mkdtempSync(join(tmpdir(), "environment-auth-")),
        // Composing reads the shield's policy for its readers' pack (privacy-pack.ts): the default, off, so none rides along.
        privacyShield: unstubbed<Services["privacyShield"]>("privacyShield", { policy: async () => ({ ...DEFAULT_PRIVACY_SHIELD }) }),
        openCode: unstubbed<Services["openCode"]>("openCode", { connected: async () => false }),
    });
    return services;
};

const vpn = (id: string): Capability => ({
    id,
    kind: "vpn",
    config: { provider: "wireguard", config: "[Interface]\nPrivateKey = P\n", autoConnect: "on" },
});
const discord: Capability = { id: "discord", kind: "cli", config: { provider: "discord", botToken: "t" } };

test("pinnedBase adds the runner's digest to a reference that names none, and only a real digest", () => {
    const digest = `sha256:${"ab".repeat(32)}`;
    expect(pinnedBase("ghcr.io/intentic/sandbox:stable", digest)).toBe(`ghcr.io/intentic/sandbox:stable@${digest}`);
    expect(pinnedBase("ghcr.io/intentic/sandbox:stable", "")).toBe("ghcr.io/intentic/sandbox:stable");
    expect(pinnedBase("ghcr.io/intentic/sandbox:stable", "latest")).toBe("ghcr.io/intentic/sandbox:stable");
    // A hosted machine's reference already names its digest.
    const hosted = `ghcr.io/intentic/sandbox@sha256:${"cd".repeat(32)}`;
    expect(pinnedBase(hosted, digest)).toBe(hosted);
});

test("baseImageOf prefers the runner-named base, else an official running image, else the release tag", () => {
    const latest = "ghcr.io/intentic/sandbox:latest";
    // Fresh connect.sh run: no base named, so the running image is the base.
    expect(baseImageOf("", latest)).toBe(latest);
    expect(baseImageOf("", "ghcr.io/intentic/sandbox:sha-abc1234")).toBe("ghcr.io/intentic/sandbox:sha-abc1234");
    // After a rebuild the running image is the overlay's own tag, not a base; the named base wins instead.
    expect(baseImageOf(latest, "intentic-sandbox-env-demo:abc123def456")).toBe(latest);
    // The dev loop: an unofficial ref is honoured only because the runner named it explicitly.
    expect(baseImageOf("intentic-sandbox:dev", "intentic-sandbox-dev-env-demo:abc123def456")).toBe("intentic-sandbox:dev");
    // Nothing named: an unofficial running image is never promoted to a base by inference.
    expect(baseImageOf("", "")).toBe(RELEASE);
    expect(baseImageOf("", "intentic-sandbox:dev")).toBe(RELEASE);
    expect(baseImageOf("", "evil.example.com/sandbox:latest")).toBe(RELEASE);
    // An overlay tag is not a base, so it falls to the release rather than a spurious rebuild prompt.
    expect(baseImageOf("", "intentic-sandbox-env-demo:abc123def456")).toBe(RELEASE);
    expect(baseImageOf("", "intentic-sandbox-env:abc123def456")).toBe(RELEASE);
    // Unset/blank must never reach the FROM line verbatim: FROM undefined is an overlay that cannot build.
    expect(baseImageOf(undefined, undefined)).toBe(RELEASE);
    expect(baseImageOf("   ", "")).toBe(RELEASE);
});

test("a rebuild is version-preserving: composing again after one is byte-identical", async () => {
    const latest = "ghcr.io/intentic/sandbox:latest";
    const services = stubServices("", [vpn("office")], latest);

    const first = await composeEnvironment(services);
    const approved = (await services.files.read(approvedPath(services)))!;
    expect(approved).toContain(`FROM ${latest}`);
    expect(hasOfficialBase(approved)).toBe(true);

    // Simulates post-rebuild boot: running the overlay's own tag; identical hash keeps the card quiet.
    const rebuilt = stubServices(first!.hash, [vpn("office")], "intentic-sandbox-env-demo:abc123def456", latest);
    expect(await composeEnvironment(rebuilt)).toEqual(first);
    expect(await rebuilt.files.read(approvedPath(rebuilt))).toBe(approved);
});

// What an image's composer prints for `ic` before a swap onto it (compose-overlay.ts) is the very overlay that image's
// daemon materializes once it boots there, and asking writes nothing: the composition is the target's, from its own
// base's pack stamps, so a pack the new base bakes is left out before the build rather than found pending after it.
test("the overlay a target composes for a swap is what its daemon composes at boot there, and asking writes nothing", async () => {
    const reddit: Capability = { id: "reddit", kind: "browser", config: { platform: "reddit" } };
    const stamps = process.env["INTENTIC_PACK_STAMPS_DIR"];
    const next = "ghcr.io/intentic/sandbox:1.500.0";
    try {
        // The running base bakes nothing: its daemon composes the browser pack into the overlay.
        const browser = (await readPack("browser"))!;
        const running = stubServices("", [reddit], "", RELEASE);
        const old = await composeEnvironment(running);
        expect(old?.content).toContain(browser.content);
        // The target base bakes the browser pack: its composer leaves it out, and says so without touching the file.
        const baked = mkdtempSync(join(tmpdir(), "environment-stamps-baked-"));
        writeFileSync(join(baked, "browser"), browser.hash);
        process.env["INTENTIC_PACK_STAMPS_DIR"] = baked;
        const asked = stubServices(old!.hash, [reddit], "", next);
        const target = await composedOverlay(asked);
        expect(target?.content).toContain(`FROM ${next}`);
        expect(target?.content).not.toContain(browser.content);
        expect(await asked.files.read(approvedPath(asked))).toBeUndefined();
        // Booted there with the hash ic stamped from that answer, the daemon composes the same bytes: nothing pending.
        const booted = stubServices(sha256Hex(target!.content), [reddit], "intentic-sandbox-env-demo:abc123def456", next);
        const atBoot = await composeEnvironment(booted);
        expect(atBoot?.content).toBe(target?.content);
        expect(rebuildPending(atBoot?.hash, sha256Hex(target!.content))).toBe(false);
    } finally {
        process.env["INTENTIC_PACK_STAMPS_DIR"] = stamps;
    }
});

test("propose → approve stores the custom section and recomposes; applied derives from the composed hash", async () => {
    const services = stubServices();
    expect(await readEnvironment(services)).toEqual({ container: "intentic-sandbox-demo" });

    // The agent's write of the proposal file is the proposal.
    await services.files.write(proposalPath(services), CUSTOM);
    const hash = sha256Hex(CUSTOM);
    expect(await readEnvironment(services)).toEqual({ proposal: { content: CUSTOM, hash }, container: "intentic-sandbox-demo" });

    expect(await approveEnvironment(services, hash)).toBeUndefined();
    const state = await readEnvironment(services);
    expect(state.proposal).toBeUndefined();
    expect(state.custom).toEqual({ content: CUSTOM, hash });
    // The approved file is the daemon-composed artifact: pinned base + the custom section verbatim (trimmed).
    expect(state.approved).toEqual(expect.any(Object));
    expect(hasOfficialBase(state.approved!.content)).toBe(true);
    expect(state.approved!.content).toContain("# ---- custom (owner-approved) ----");
    expect(state.approved!.content).toContain(CUSTOM.trim());
    expect(state.approved!.hash).not.toBe(hash);

    // The executor stamps SANDBOX_ENVIRONMENT_HASH on recreate: the UI reads applied from the hash equality.
    const applied = await readEnvironment(stubServices(state.approved!.hash));
    expect(applied.appliedHash).toBe(state.approved!.hash);
});

test("approve refuses a missing proposal, a reviewed-content mismatch, a FROM line, and a runtime directive", async () => {
    const services = stubServices();
    expect(await approveEnvironment(services, "whatever")).toBe("missing");

    await services.files.write(proposalPath(services), CUSTOM);
    // The TOCTOU gate: the hash the owner reviewed no longer matches the file's content.
    expect(await approveEnvironment(services, sha256Hex("RUN evil\n"))).toBe("mismatch");

    const withFrom = "FROM alpine:latest\nRUN true\n";
    await services.files.write(proposalPath(services), withFrom);
    expect(await approveEnvironment(services, sha256Hex(withFrom))).toBe("invalid");

    const withDirective = "RUN true\n# intentic:runtime --cap-add=SYS_ADMIN\n";
    await services.files.write(proposalPath(services), withDirective);
    expect(await approveEnvironment(services, sha256Hex(withDirective))).toBe("invalid");

    // No failure path writes the custom or approved files.
    const state = await readEnvironment(services);
    expect(state.custom).toBeUndefined();
    expect(state.approved).toBeUndefined();
});

test("reject deletes the proposal and leaves the approved custom section untouched", async () => {
    const services = stubServices();
    await services.files.write(proposalPath(services), CUSTOM);
    expect(await approveEnvironment(services, sha256Hex(CUSTOM))).toBeUndefined();

    await services.files.write(proposalPath(services), `${CUSTOM}RUN echo next\n`);
    await rejectEnvironment(services);
    const state = await readEnvironment(services);
    expect(state.proposal).toBeUndefined();
    expect(state.custom).toEqual({ content: CUSTOM, hash: sha256Hex(CUSTOM) });
    expect(state.approved).toEqual(expect.any(Object));
});

// A land, a commit or a checkout rewrites the custom section on disk without an approve, and nothing of the daemon's runs.
// The card composed from its inputs on the read, so it shows what they say now, and the file `ic` copies out for the
// rebuild holds those very bytes: before, the card read a copy composed before the move, the rebuild baked it, and the
// boot after composed the moved inputs and read "pending rebuild" (2026-10-12, the second time).
test("the card shows the overlay its inputs compose now, however they moved, and the file a rebuild copies is that one", async () => {
    const services = stubServices();
    await services.files.write(customPath(services), "# ---- htop ----\nRUN apt-get install -y htop\n");
    const before = (await readEnvironment(services)).approved;

    await services.files.write(customPath(services), "# ---- cowsay ----\nRUN apt-get install -y cowsay\n");
    const after = (await readEnvironment(services)).approved;
    const copied = (await services.files.read(approvedPath(services)))!;
    expect(after).toEqual({ content: copied, hash: sha256Hex(copied) });
    expect(copied).toContain("cowsay");
    expect(after?.hash).not.toBe(before?.hash);
});

// The scenario of 2026-10-07, 10-12 and 10-13: the owner rebuilt from what the card offered, and the card still said pending.
test("a container rebuilt from the overlay the card offered is applied, and one a moved input outdated waits again", async () => {
    const services = stubServices("", [vpn("office")]);
    await services.files.write(customPath(services), "# ---- htop ----\nRUN apt-get install -y htop\n");
    const offered = (await readEnvironment(services)).approved!;

    const rebuilt = { ...stubServices(offered.hash, [vpn("office")]), workspace: services.workspace, runtimeInstalls: services.runtimeInstalls };
    const after = await readEnvironment(rebuilt);
    expect(rebuildPending(after.approved?.hash, after.appliedHash)).toBe(false);

    await rebuilt.files.write(customPath(rebuilt), "# ---- htop ----\nRUN apt-get install -y htop btop\n");
    const moved = await readEnvironment(rebuilt);
    expect(rebuildPending(moved.approved?.hash, moved.appliedHash)).toBe(true);
});

test("compose folds a capability's fragment (install + runtime directives) into a valid overlay", async () => {
    const services = stubServices("", [vpn("office")]);
    const hash = (await composeEnvironment(services))?.hash;
    const approved = await services.files.read(approvedPath(services));
    expect(approved).toEqual(expect.any(String));
    expect(hash).toBe(sha256Hex(approved!));
    expect(hasOfficialBase(approved!)).toBe(true);
    expect(approved).toContain("wireguard-tools");
    expect(approved).toContain("# intentic:runtime --device=/dev/net/tun");
    expect(approved).toContain("# intentic:runtime --cap-add=NET_ADMIN");
});

// The environment reads what capabilities, extensions and connected providers contribute only through its port: a
// source the port names rides the overlay, attributed to nothing the environment knows of itself.
test("compose takes every contributed fragment from the environment sources port", async () => {
    const real = stubServices("", [vpn("office")]);
    const asked: string[] = [];
    const services: Services = {
        ...real,
        environmentSources: environmentSourcesFake({
            capabilityFragments: async (capability) => {
                asked.push(capability.id);
                return [`# ${capability.id} from the port\nRUN echo capability`];
            },
            workspaceExtensionFragments: async () => ["# extension from the port\nRUN echo extension"],
            providerPackFragments: async () => ["# provider from the port\nRUN echo provider"],
        }),
    };
    await composeEnvironment(services);
    const approved = (await services.files.read(approvedPath(services)))!;
    expect(asked).toEqual(["office"]);
    expect(approved).toContain("# office from the port\nRUN echo capability");
    expect(approved).toContain("# extension from the port\nRUN echo extension");
    expect(approved).toContain("# provider from the port\nRUN echo provider");
    // The vpn handler's own fragment is the real source's answer, which this port did not give.
    expect(approved).not.toContain("wireguard-tools");
});

test("compose dedupes identical fragments and orders distinct ones canonically", async () => {
    // Discord composes nothing: its voice is heard by the daemon's own speech engine, not a tool of its own.
    const services = stubServices("", [vpn("office"), discord, vpn("home-lab")]);
    await composeEnvironment(services);
    const approved = (await services.files.read(approvedPath(services)))!;
    expect(approved.split("wireguard-tools").length - 1).toBe(1);
    expect(approved).not.toContain("whisper");

    const reordered = stubServices("", [discord, vpn("office")]);
    await composeEnvironment(reordered);
    // Same content and hash regardless of manifest order or duplicate count, asserted as byte equality.
    expect(await services.files.read(approvedPath(reordered))).toBe(approved);
});

test("compose with nothing left removes the overlay on a stock container, keeps a bare one on an overlay build", async () => {
    // Stock container (no applied hash): removing the last fragment reverts to no overlay at all.
    const stock = stubServices();
    await stock.files.write(approvedPath(stock), "stale");
    expect(await composeEnvironment(stock)).toBeUndefined();
    expect(await stock.files.read(approvedPath(stock))).toBeUndefined();

    // A container built from an overlay keeps a bare FROM overlay: the hash-pinned rebuild path back to stock.
    const overlayBuilt = stubServices("deadbeef");
    const hash = (await composeEnvironment(overlayBuilt))?.hash;
    const bare = await overlayBuilt.files.read(approvedPath(overlayBuilt));
    expect(bare).toEqual(expect.any(String));
    expect(hash).toBe(sha256Hex(bare!));
    expect(hasOfficialBase(bare!)).toBe(true);
    expect(bare).not.toContain("# ---- custom");
});

test("an empty approved proposal clears the custom section", async () => {
    const services = stubServices();
    await services.files.write(proposalPath(services), CUSTOM);
    expect(await approveEnvironment(services, sha256Hex(CUSTOM))).toBeUndefined();
    await services.files.write(proposalPath(services), "");
    expect(await approveEnvironment(services, sha256Hex(""))).toBeUndefined();
    expect(await services.files.read(customPath(services))).toBe("");
    // Nothing left to compose on a stock container ⇒ the overlay is gone.
    expect(await services.files.read(approvedPath(services))).toBeUndefined();
});

// Agents draft into environment.d/<tool>.Dockerfile, not the proposal, since parallel worktree-isolated agents writing
// one shared file would lose a concurrent draft.
test("drafts from parallel agents compose into one proposal, in a stable order", async () => {
    const services = stubServices();
    const dir = draftsDir(services);
    await services.files.write(join(dir, "ffmpeg.Dockerfile"), "RUN apt-get install -y ffmpeg\n");
    await services.files.write(join(dir, "cowsay.Dockerfile"), "RUN apt-get install -y cowsay\n");

    const { proposal } = await readEnvironment(services);
    expect(proposal?.content).toContain("ffmpeg");
    expect(proposal?.content).toContain("cowsay");
    // Sorted by filename so the same set of drafts always hashes the same; no re-approve for nothing new.
    expect(proposal!.content.indexOf("cowsay")).toBeLessThan(proposal!.content.indexOf("ffmpeg"));
});

// Folding drafts happens on read, writing only when something changed: an unconditional write would look like a change
// to the workspace watcher, retriggering the very GET /environment query that just ran.
test("re-reading unchanged drafts writes nothing, so the watcher has no change to report", async () => {
    const services = stubServices();
    await services.files.write(join(draftsDir(services), "ffmpeg.Dockerfile"), "RUN apt-get install -y ffmpeg\n");

    const written: string[] = [];
    const counted = unstubbed<Services>("services", {
        config: services.config,
        workspace: services.workspace,
        logger: services.logger,
        capabilities: services.capabilities,
        runtimeInstalls: services.runtimeInstalls,
        // The read composes the approved overlay too, from the same sources, and must stay silent the same way.
        environmentSources: services.environmentSources,
        providerModules: services.providerModules,
        authRoot: services.authRoot,
        privacyShield: services.privacyShield,
        openCode: services.openCode,
        files: unstubbed<Services["files"]>("files", {
            read: services.files.read,
            remove: services.files.remove,
            write: async (path, content) => {
                written.push(path);
                await services.files.write(path, content);
            },
        }),
    });

    // The first read composes something the disk does not have yet, so it persists the proposal exactly once.
    expect((await readEnvironment(counted)).proposal?.content).toContain("ffmpeg");
    expect(written).toEqual([proposalPath(counted)]);

    // Every read after it composes the same bytes, and so must be silent.
    written.length = 0;
    await readEnvironment(counted);
    await readEnvironment(counted);
    expect(written).toEqual([]);
});

test("a draft carries the already-approved custom section forward", async () => {
    const services = stubServices();
    await services.files.write(proposalPath(services), CUSTOM);
    expect(await approveEnvironment(services, sha256Hex(CUSTOM))).toBeUndefined();

    await services.files.write(join(draftsDir(services), "ffmpeg.Dockerfile"), "RUN apt-get install -y ffmpeg\n");
    const { proposal } = await readEnvironment(services);
    // Approval REPLACES the custom section, so dropping cowsay here would uninstall it on the next rebuild.
    expect(proposal?.content).toContain("cowsay");
    expect(proposal?.content).toContain("ffmpeg");
});

test("a draft replaces its approved tool and an identical draft asks for no approval", async () => {
    const services = stubServices();
    const original = "# ---- zcode ----\nRUN install zcode-v1\n";
    await services.files.write(proposalPath(services), original);
    expect(await approveEnvironment(services, sha256Hex(original))).toBeUndefined();

    await services.files.write(join(draftsDir(services), "zcode.Dockerfile"), "RUN install zcode-v1\n");
    expect((await readEnvironment(services)).proposal).toBeUndefined();

    await services.files.write(join(draftsDir(services), "zcode.Dockerfile"), "RUN install zcode-v2\n");
    const proposal = (await readEnvironment(services)).proposal!;
    expect(proposal.content).toBe("# ---- zcode ----\nRUN install zcode-v2\n");
    expect(await approveEnvironment(services, proposal.hash)).toBeUndefined();
    expect((await readEnvironment(services)).custom?.content).toBe(proposal.content);
});

test("approving an older proposal collapses repeated named blocks", async () => {
    const services = stubServices();
    const repeated = "# ---- zcode ----\nRUN install zcode\n\n# ---- zcode ----\nRUN install zcode\n";
    await services.files.write(proposalPath(services), repeated);
    expect(await approveEnvironment(services, sha256Hex(repeated))).toBeUndefined();
    expect((await readEnvironment(services)).custom?.content).toBe("# ---- zcode ----\nRUN install zcode\n");
});

test("a stored repeated block is read but composed only once", async () => {
    const services = stubServices();
    const repeated = "# ---- zcode ----\nRUN install zcode\n\n# ---- zcode ----\nRUN install zcode\n";
    await services.files.write(customPath(services), repeated);
    await composeEnvironment(services);
    expect((await readEnvironment(services)).custom?.content).toBe(repeated);
    expect((await services.files.read(approvedPath(services)))?.match(/RUN install zcode/g)).toHaveLength(1);
});

test("approving clears the drafts, so the same request is not proposed forever", async () => {
    const services = stubServices();
    await services.files.write(join(draftsDir(services), "ffmpeg.Dockerfile"), "RUN apt-get install -y ffmpeg\n");
    const { proposal } = await readEnvironment(services);
    expect(await approveEnvironment(services, proposal!.hash)).toBeUndefined();

    const after = await readEnvironment(services);
    expect(after.custom?.content).toContain("ffmpeg");
    expect(after.proposal).toBeUndefined();
    // Neither the drafts nor the proposal file are left behind: nothing sits in the owner's Changes, and a custom
    // section edited afterwards finds nothing to fold back in.
    expect(await services.files.read(proposalPath(services))).toBeUndefined();
    expect(await services.files.read(join(draftsDir(services), "ffmpeg.Dockerfile"))).toBeUndefined();
    await services.files.write(customPath(services), "RUN true\n");
    expect((await readEnvironment(services)).proposal).toBeUndefined();
});

test("rejecting drops the drafts, not just the composed proposal", async () => {
    const services = stubServices();
    await services.files.write(join(draftsDir(services), "ffmpeg.Dockerfile"), "RUN apt-get install -y ffmpeg\n");
    await readEnvironment(services);

    await rejectEnvironment(services);
    expect((await readEnvironment(services)).proposal).toBeUndefined();
});

test("rejecting an AUTO-drafted step tombstones its tool; an agent's draft is only deleted", async () => {
    const services = stubServices();
    await services.runtimeInstalls.record([{ kind: "apt", tool: "nsis" }], "apt-get install -y nsis", "s1", 1_000);
    await services.files.write(join(draftsDir(services), "nsis.Dockerfile"), `${AUTO_MARKER} nsis\nRUN apt-get install -y nsis\n`);
    await services.files.write(join(draftsDir(services), "ffmpeg.Dockerfile"), "RUN apt-get install -y ffmpeg\n");
    await readEnvironment(services);

    await rejectEnvironment(services);
    const { installs } = await services.runtimeInstalls.read();
    // The machine is told to stop repeating itself; the agent remains free to ask again.
    expect(installs.find((entry) => entry.tool === "nsis")?.declinedAt).toEqual(expect.any(Number));
    expect((await readEnvironment(services)).proposal).toBeUndefined();
});

test("the payload carries recurring runtime installs, and drops the ones the custom section already bakes", async () => {
    const services = stubServices();
    await services.runtimeInstalls.record([{ kind: "cargo", tool: "cargo-xwin" }], "cargo install --locked cargo-xwin", "s1", 1_000);
    await services.runtimeInstalls.record([{ kind: "cargo", tool: "cargo-xwin" }], "cargo install --locked cargo-xwin", "s2", 2_000);
    await services.runtimeInstalls.record([{ kind: "apt", tool: "ffmpeg" }], "apt-get install -y ffmpeg", "s1", 1_000);
    await services.runtimeInstalls.record([{ kind: "apt", tool: "ffmpeg" }], "apt-get install -y ffmpeg", "s2", 2_000);
    await services.files.write(customPath(services), "# ---- ffmpeg ----\nRUN apt-get update && apt-get install -y ffmpeg\n");

    const { recurring } = await readEnvironment(services);
    // ffmpeg is already the owner's approved custom section: recurrence about it is stale news.
    expect(recurring?.map((entry) => entry.tool)).toEqual(["cargo-xwin"]);
    expect(recurring?.[0]).toMatchObject({ kind: "cargo", sessions: 2 });
    // The evidence travels with the count, so the card can say who installed it and how.
    expect(recurring?.[0]).toMatchObject({ sessionIds: ["s1", "s2"], commands: ["cargo install --locked cargo-xwin"] });
});

// The sandbox's Nix profile (nix/nix-profile.ts) is a row of its own on the card, and a runtime install it already answers
// asks for nothing: every rebuild keeps the profile, so a step baking the tool would only repeat it.
test("a Nix profile is listed as its generation, and a recurring install it provides drops off the card", async () => {
    const empty = process.env["INTENTIC_NIX_ROOT"];
    const root = mkdtempSync(join(tmpdir(), "environment-nix-"));
    const profiles = join(root, "var/nix/profiles");
    const generation = join(profiles, "intentic-4-link");
    mkdirSync(join(generation, "bin"), { recursive: true });
    writeFileSync(join(generation, "bin/cargo-xwin"), "#!/bin/sh\n");
    symlinkSync("intentic-4-link", join(profiles, "intentic"));
    const services = stubServices();
    for (const session of ["s1", "s2"]) {
        await services.runtimeInstalls.record([{ kind: "cargo", tool: "cargo-xwin" }], "cargo install --locked cargo-xwin", session, 1_000);
        await services.runtimeInstalls.record([{ kind: "cargo", tool: "cargo-zigbuild" }], "cargo install --locked cargo-zigbuild", session, 1_000);
    }
    try {
        process.env["INTENTIC_NIX_ROOT"] = root;
        const { recurring } = await readEnvironment(services);
        expect(recurring?.map((entry) => entry.tool)).toEqual(["cargo-zigbuild"]);
        const { items } = await readEnvironmentContents(services);
        expect(items.find((item) => item.id === "nix:profile")).toMatchObject({
            name: "Nix profile",
            origin: "custom",
            originLabel: "environment nix, generation 4",
            state: "active",
            tools: [{ name: "cargo-xwin" }],
        });
    } finally {
        process.env["INTENTIC_NIX_ROOT"] = empty;
    }
    // Without the profile both tools recur again and the row is gone.
    expect((await readEnvironment(services)).recurring?.map((entry) => entry.tool).toSorted()).toEqual(["cargo-xwin", "cargo-zigbuild"]);
    expect((await readEnvironmentContents(services)).items.some((item) => item.id === "nix:profile")).toBe(false);
});

test("each unanswered row carries its advice, the titles of the sessions behind it, and its batch", async () => {
    const services = stubServices();
    const now = Date.now();
    const batch = "apt-get install -y meson ninja-build";
    await services.runtimeInstalls.record([{ kind: "cargo", tool: "cargo-zigbuild" }], "cargo install --locked cargo-zigbuild", "s1", now - 1_000);
    await services.runtimeInstalls.record([{ kind: "cargo", tool: "cargo-zigbuild" }], "cargo install --locked cargo-zigbuild", "s2", now);
    for (const session of ["s1", "s2"]) {
        await services.runtimeInstalls.record([{ kind: "apt", tool: "meson" }, { kind: "apt", tool: "ninja-build" }], batch, session, now);
    }
    await services.runtimeInstalls.record([{ kind: "apt", tool: "nasm" }], "apt-get install -y nasm", "s1", 1_000);
    await services.runtimeInstalls.record([{ kind: "apt", tool: "nasm" }], "apt-get install -y nasm", "s2", 2_000);
    await services.runtimeInstalls.saveOwners({ at: now, found: [{ tool: "cargo-zigbuild", path: "scripts/build-ic.sh", image: false }] });

    const rows = new Map(((await readEnvironment(services)).recurring ?? []).map((entry) => [entry.tool, entry]));
    // A script that installs it whenever a run needs it outranks two sessions' worth of history.
    expect(rows.get("cargo-zigbuild")).toMatchObject({ advice: { verdict: "dismiss", reason: "repo-script", path: "scripts/build-ic.sh" } });
    expect(rows.get("cargo-zigbuild")?.sessionTitles).toEqual({ s1: "Cross-build the ic binaries" });
    expect(rows.get("cargo-zigbuild")?.group).toBeUndefined();
    // Not live here (no drift snapshot), installed recently: a rebuild cleared it and nobody has needed it since.
    expect(rows.get("meson")).toMatchObject({ advice: { verdict: "wait", reason: "gone" }, group: "meson" });
    expect(rows.get("ninja-build")?.group).toBe("meson");
    // Nobody has installed it since 1970: folded away, and sunk below every row still asking.
    expect(rows.get("nasm")).toMatchObject({ advice: { verdict: "dismiss", reason: "unused" }, stale: true });
    expect([...rows.keys()].at(-1)).toBe("nasm");

    await decideRuntimeInstall(services, { tool: "meson", decision: "dismiss" });
    const meson = (await readEnvironment(services)).recurring?.find((entry) => entry.tool === "meson");
    // An answered row is advised no further.
    expect(meson?.advice).toBeUndefined();
    expect(meson?.declined).toBe(true);
});

test("a one-session install that is not live in this container stays off the card", async () => {
    const services = stubServices();
    await services.runtimeInstalls.record([{ kind: "apt", tool: "jq" }], "apt-get install -y jq", "s1", 1_000);
    expect((await readEnvironment(services)).recurring).toBeUndefined();
});

// Lets the owner answer one recurring entry directly (adopt, dismiss, restore), for ecosystems with no mechanical
// template that would otherwise have no route to a draft or a tombstone.

test("adopting writes the tool's overlay draft on the owner's say-so, without the sweep's gates", async () => {
    const services = stubServices();
    // One session, no corroboration: the sweep would refuse this, rightly, since nobody asked.
    await services.runtimeInstalls.record([{ kind: "cargo", tool: "cargo-xwin" }], "cargo install --locked cargo-xwin", "s1", 1_000);

    expect(await decideRuntimeInstall(services, { tool: "cargo-xwin", decision: "adopt" })).toBeUndefined();
    const draft = await readWorkspaceFile(join(draftsDir(services), "cargo-xwin.Dockerfile"));
    expect(draft).toContain("RUN cargo install --locked cargo-xwin");
    expect(draft?.split("\n")[0]).toBe(`${AUTO_MARKER} cargo-xwin`);
    // And it reaches the owner as a proposal to approve, which is the only reason writing it is worth anything.
    expect((await readEnvironment(services)).proposal?.content).toContain("cargo install --locked cargo-xwin");
});

test("a kind with no mechanical step cannot be adopted, and says so rather than writing nothing quietly", async () => {
    const services = stubServices();
    await services.runtimeInstalls.record([{ kind: "pip", tool: "zizmor" }], "pip install zizmor", "s1", 1_000);
    expect(await decideRuntimeInstall(services, { tool: "zizmor", decision: "adopt" })).toBe("unavailable");
});

test("dismissing tombstones one tool and takes its auto-draft with it; undoing clears the tombstone", async () => {
    const services = stubServices();
    await services.runtimeInstalls.record([{ kind: "apt", tool: "nsis" }], "apt-get install -y nsis", "s1", 1_000);
    await services.files.write(join(draftsDir(services), "nsis.Dockerfile"), `${AUTO_MARKER} nsis\nRUN apt-get install -y nsis\n`);
    // An agent's own draft carries no marker; dismissing a ledger line doesn't answer an agent's own ask.
    await services.files.write(join(draftsDir(services), "ffmpeg.Dockerfile"), "RUN apt-get install -y ffmpeg\n");

    await decideRuntimeInstall(services, { tool: "nsis", decision: "dismiss" });
    expect((await services.runtimeInstalls.read()).installs.find((entry) => entry.tool === "nsis")?.declinedAt).toEqual(expect.any(Number));
    expect(await readWorkspaceFile(join(draftsDir(services), "nsis.Dockerfile"))).toBeUndefined();
    expect(await readWorkspaceFile(join(draftsDir(services), "ffmpeg.Dockerfile"))).toContain("ffmpeg");

    await decideRuntimeInstall(services, { tool: "nsis", decision: "restore" });
    expect((await services.runtimeInstalls.read()).installs.find((entry) => entry.tool === "nsis")?.declinedAt).toBeUndefined();
});

test("dismissing the last drafted tool leaves no proposal standing over a file that is gone", async () => {
    const services = stubServices();
    await services.runtimeInstalls.record([{ kind: "apt", tool: "nsis" }], "apt-get install -y nsis", "s1", 1_000);
    await services.files.write(join(draftsDir(services), "nsis.Dockerfile"), `${AUTO_MARKER} nsis\nRUN apt-get install -y nsis\n`);
    expect((await readEnvironment(services)).proposal?.content).toContain("nsis");

    await decideRuntimeInstall(services, { tool: "nsis", decision: "dismiss" });
    expect((await readEnvironment(services)).proposal).toBeUndefined();
});

test("the recurring row carries the step that would bake it, so the card can show what a press would add", async () => {
    const services = stubServices();
    await services.runtimeInstalls.record([{ kind: "playwright", tool: "chromium-headless-shell" }], "npx playwright install", "s1", 1_000);
    await services.runtimeInstalls.record([{ kind: "playwright", tool: "chromium-headless-shell" }], "npx playwright install", "s2", 2_000);
    await services.runtimeInstalls.record([{ kind: "pip", tool: "zizmor" }], "pip install zizmor", "s1", 1_000);
    await services.runtimeInstalls.record([{ kind: "pip", tool: "zizmor" }], "pip install zizmor", "s2", 2_000);

    const { recurring } = await readEnvironment(services);
    expect(recurring?.find((entry) => entry.tool === "chromium-headless-shell")?.step).toContain("playwright install --with-deps");
    // Absent is the honest answer for a kind whose fix is a judgement call, and the card reads it as one.
    expect(recurring?.find((entry) => entry.tool === "zizmor")?.step).toBeUndefined();
});

test("a drift snapshot from a container that no longer exists is not reported", async () => {
    const services = stubServices();
    // bornAt 1970 can never be within jitter of the running container's birth.
    await services.runtimeInstalls.saveDrift({ bornAt: 1_000, at: 2_000, apt: ["xdg-utils"], paths: [] });
    expect((await readEnvironment(services)).drift).toBeUndefined();
});

// A directive-only fragment must vanish entirely: a hosted VM honours no runtime directive at all.
test("withoutRuntimeDirectives drops the directive lines and any fragment with no instruction left", () => {
    const directiveOnly = "# docker capability: this directive grants dockerd the privileges it needs\n# intentic:runtime --privileged";
    const install =
        "# vpn tools\nRUN apt-get install -y openconnect\n# intentic:runtime --cap-add=NET_ADMIN\n# intentic:runtime --device=/dev/net/tun";
    expect(withoutRuntimeDirectives([directiveOnly, install])).toEqual(["# vpn tools\nRUN apt-get install -y openconnect"]);
    expect(withoutRuntimeDirectives([])).toEqual([]);
});

// One tool at a time, as a need's card answers it (needs/kinds/environment-need.ts): filed on the main tree at once,
// approved or dropped alone, with every other agent's draft left pending.
const FFMPEG =
    "RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \\\n" +
    "    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \\\n" +
    "    apt-get update && apt-get install -y --no-install-recommends ffmpeg";

test("a proposed tool is filed as its own draft, approved alone into the custom section, and the others stay pending", async () => {
    const services = stubServices();
    expect(await proposeDraft(services, "ffmpeg", `${FFMPEG}\n`)).toEqual({ file: "ffmpeg.Dockerfile" });
    expect(
        await proposeDraft(services, "Rust Toolchain", "RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y\nENV PATH=/root/.cargo/bin:$PATH"),
    ).toEqual({
        file: "rust-toolchain.Dockerfile",
    });
    const approved = await approveDraft(services, "ffmpeg");
    expect(approved).toEqual({ hash: expect.any(String) });
    expect(await services.files.read(customPath(services))).toBe(`# ---- ffmpeg ----\n${FFMPEG}\n`);
    expect(await services.files.read(join(draftsDir(services), "ffmpeg.Dockerfile"))).toBeUndefined();
    // The other agent's draft is still the proposal, carried with the custom section it would join.
    expect(await services.files.read(proposalPath(services))).toContain("# ---- rust-toolchain ----");
    // The composed overlay holds what was approved, and its hash is what a rebuilt container will report.
    const overlay = await services.files.read(approvedPath(services));
    expect(overlay).toContain(FFMPEG);
    expect("hash" in approved ? approved.hash : undefined).toBe(sha256Hex(overlay ?? ""));
});

test("approving one tool's revised draft replaces its previous block", async () => {
    const services = stubServices();
    await services.files.write(customPath(services), "# ---- zcode ----\nRUN install zcode-v1\n");
    await services.files.write(join(draftsDir(services), "zcode.Dockerfile"), "RUN install zcode-v2\n");
    expect(await approveDraft(services, "zcode")).toEqual({ hash: expect.any(String) });
    expect(await services.files.read(customPath(services))).toBe("# ---- zcode ----\nRUN install zcode-v2\n");
});

// The card approves by the name the agent said ("Rust Toolchain"); the block is named as its file names it, the name a
// copy returning with a land is read by, so taking the tool out keeps it out.
test("a tool approved under its spoken name is filed under its draft's name, and stays out once removed", async () => {
    const services = stubServices();
    const RUST = "RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y";
    await proposeDraft(services, "Rust Toolchain", RUST);
    expect(await approveDraft(services, "Rust Toolchain")).toEqual({ hash: expect.any(String) });
    expect(await services.files.read(customPath(services))).toBe(`# ---- rust-toolchain ----\n${RUST}\n`);

    expect(await removeFromEnvironment(services, "rust-toolchain")).toBeUndefined();
    // The agent's branch still carries its draft; the land brings it back, and it asks nothing.
    await services.files.write(join(draftsDir(services), "rust-toolchain.Dockerfile"), `${RUST}\n`);
    await readEnvironment(services);
    expect(await services.files.read(proposalPath(services))).toBeUndefined();
    expect(await services.files.read(join(draftsDir(services), "rust-toolchain.Dockerfile"))).toBeUndefined();
});

// A block approved before approvals were named by their file keeps its raw spelling; removing it settles the file's
// name too.
test("removing a block approved under a raw spelling keeps its draft's copy from coming back", async () => {
    const services = stubServices();
    const RUST = "RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y";
    await services.files.write(customPath(services), `# ---- Rust Toolchain ----\n${RUST}\n`);

    expect(await removeFromEnvironment(services, "Rust Toolchain")).toBeUndefined();
    await services.files.write(join(draftsDir(services), "rust-toolchain.Dockerfile"), `${RUST}\n`);
    await readEnvironment(services);
    expect(await services.files.read(proposalPath(services))).toBeUndefined();
});

test("a dropped tool's draft goes, and with no drafts left there is no proposal asking for nothing", async () => {
    const services = stubServices();
    await proposeDraft(services, "ffmpeg", FFMPEG);
    await readEnvironment(services);
    expect(await services.files.read(proposalPath(services))).toContain("ffmpeg");
    await rejectDraft(services, "ffmpeg");
    expect(await services.files.read(join(draftsDir(services), "ffmpeg.Dockerfile"))).toBeUndefined();
    expect(await services.files.read(proposalPath(services))).toBeUndefined();
});

test("a draft is RUN, ENV and valued ARG lines only, and approving a tool with no draft says so", async () => {
    const services = stubServices();
    expect(await proposeDraft(services, "evil", "FROM alpine\nRUN true")).toEqual({
        problem: "the steps may not contain FROM (the sandbox owns the base image) or an intentic:runtime line",
    });
    expect(await proposeDraft(services, "copy", "COPY . /app")).toEqual({
        problem: 'only RUN, ENV and ARG NAME=value lines may be proposed, and "COPY . /app" is none of them',
    });
    expect(await proposeDraft(services, "pinned", "ARG TOOL_VERSION=1.2.3\nRUN echo $TOOL_VERSION")).toEqual({ file: "pinned.Dockerfile" });
    expect(await proposeDraft(services, "!!!", "RUN true")).toEqual({ problem: '"!!!" cannot name a draft: use letters, digits and dashes' });
    expect(await approveDraft(services, "ghost")).toEqual({ problem: "no draft is waiting for ghost" });
});

test("a proposed apt install carries both cache mounts and leaves the lists alone, while an older draft stays approvable", async () => {
    const services = stubServices();
    // Refused where the agent can fix it in one edit, not discovered by the owner as a rebuild that downloads it all again.
    expect(await proposeDraft(services, "ffmpeg", "RUN apt-get update && apt-get install -y ffmpeg")).toEqual({
        problem: expect.stringContaining("must mount both apt caches"),
    });
    const halfMounted = "RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \\\n    apt install -y ffmpeg";
    expect(await proposeDraft(services, "ffmpeg", halfMounted)).toEqual({ problem: expect.stringContaining("must mount both apt caches") });
    expect(await proposeDraft(services, "ffmpeg", `${FFMPEG} \\\n    && rm -rf /var/lib/apt/lists/*`)).toEqual({
        problem: expect.stringContaining("leave /var/lib/apt/lists alone"),
    });
    // A mount on one RUN does not vouch for an install on the next.
    expect(await proposeDraft(services, "two", `${FFMPEG}\nRUN apt-get install -y sox`)).toEqual({
        problem: expect.stringContaining("must mount both apt caches"),
    });
    // What installs nothing with apt owes no mounts.
    expect(await proposeDraft(services, "rust", "RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y")).toEqual({ file: "rust.Dockerfile" });
    // A draft filed before the rule (by hand, or by an older daemon) is still the owner's to approve.
    await services.files.write(join(draftsDir(services), "sox.Dockerfile"), "RUN apt-get install -y sox\n");
    expect(await approveDraft(services, "sox")).toEqual({ hash: expect.any(String) });
});

// E1: an owner who takes a tool out must not see it come back. Agents commit their drafts on their own branch, so every
// land can carry a copy of one the owner already answered back into environment.d.
test("removing an approved tool takes it out of the overlay, which then waits for a rebuild", async () => {
    const services = stubServices();
    await services.files.write(customPath(services), "# ---- zcode ----\nRUN install zcode\n\n# ---- ffmpeg ----\nRUN install ffmpeg\n");
    const before = (await composeEnvironment(services))?.hash;
    // The proposal an earlier approve left behind names zcode too; it must not come back as a decision.
    await services.files.write(proposalPath(services), "# ---- zcode ----\nRUN install zcode\n\n# ---- ffmpeg ----\nRUN install ffmpeg\n");

    expect(await removeFromEnvironment(services, "zcode")).toBeUndefined();

    expect(await services.files.read(customPath(services))).toBe("# ---- ffmpeg ----\nRUN install ffmpeg\n");
    const state = await readEnvironment(services);
    expect(state.proposal).toBeUndefined();
    expect(await services.files.read(proposalPath(services))).toBeUndefined();
    expect(state.approved?.content).not.toContain("zcode");
    expect(state.approved?.hash).not.toBe(before);
});

test("a removed tool's draft coming back with a land proposes nothing and is cleared away", async () => {
    const services = stubServices();
    await proposeDraft(services, "zcode", "RUN install zcode\n");
    expect(await approveDraft(services, "zcode")).toEqual({ hash: expect.any(String) });
    expect(await removeFromEnvironment(services, "zcode")).toBeUndefined();

    // The agent's branch still carries the file it wrote before proposing.
    await services.files.write(join(draftsDir(services), "zcode.Dockerfile"), "RUN install zcode\n");
    expect((await readEnvironment(services)).proposal).toBeUndefined();
    expect(await services.files.read(join(draftsDir(services), "zcode.Dockerfile"))).toBeUndefined();
    expect(await services.files.read(customPath(services))).toBe("");
});

test("an older version of an approved tool coming back with a land does not ask to replace the newer one", async () => {
    const services = stubServices();
    await proposeDraft(services, "zcode", "RUN install zcode-v1\n");
    await approveDraft(services, "zcode");
    await proposeDraft(services, "zcode", "RUN install zcode-v2\n");
    await approveDraft(services, "zcode");

    await services.files.write(join(draftsDir(services), "zcode.Dockerfile"), "RUN install zcode-v1\n");
    expect((await readEnvironment(services)).proposal).toBeUndefined();
    expect(await services.files.read(customPath(services))).toBe("# ---- zcode ----\nRUN install zcode-v2\n");
});

test("a declined draft coming back with a land is not proposed again", async () => {
    const services = stubServices();
    await proposeDraft(services, "cowsay", "RUN install cowsay\n");
    await rejectDraft(services, "cowsay");
    await services.files.write(join(draftsDir(services), "cowsay.Dockerfile"), "RUN install cowsay\n");
    expect((await readEnvironment(services)).proposal).toBeUndefined();

    // Rejecting the whole proposal answers each of its drafts the same way.
    await services.files.write(join(draftsDir(services), "sox.Dockerfile"), "RUN install sox\n");
    expect((await readEnvironment(services)).proposal?.content).toBe("# ---- sox ----\nRUN install sox\n");
    await rejectEnvironment(services);
    await services.files.write(join(draftsDir(services), "sox.Dockerfile"), "RUN install sox\n");
    expect((await readEnvironment(services)).proposal).toBeUndefined();
});

test("an agent asking again on purpose is heard, and a new version of an answered tool still asks", async () => {
    const services = stubServices();
    await proposeDraft(services, "zcode", "RUN install zcode\n");
    await approveDraft(services, "zcode");
    await removeFromEnvironment(services, "zcode");

    // A different step is a new question, whoever carried it in.
    await services.files.write(join(draftsDir(services), "zcode.Dockerfile"), "RUN install zcode --fixed\n");
    expect((await readEnvironment(services)).proposal?.content).toBe("# ---- zcode ----\nRUN install zcode --fixed\n");
    await rejectDraft(services, "zcode");

    // `environment propose` is the agent asking again, so the removal no longer stands in its way.
    expect(await proposeDraft(services, "zcode", "RUN install zcode\n")).toEqual({ file: "zcode.Dockerfile" });
    expect((await readEnvironment(services)).proposal?.content).toBe("# ---- zcode ----\nRUN install zcode\n");
});

test("removing a pending draft drops only that tool, and the rest of the proposal stays up", async () => {
    const services = stubServices();
    await services.files.write(customPath(services), "# ---- ffmpeg ----\nRUN install ffmpeg\n");
    await services.files.write(join(draftsDir(services), "zcode.Dockerfile"), "RUN install zcode\n");
    await services.files.write(join(draftsDir(services), "sox.Dockerfile"), "RUN install sox\n");
    await composeEnvironment(services);
    await readEnvironment(services);
    const approvedBefore = await services.files.read(approvedPath(services));
    expect(approvedBefore).toContain("RUN install ffmpeg");

    expect(await removeFromEnvironment(services, "zcode")).toBeUndefined();
    expect((await readEnvironment(services)).proposal?.content).toBe("# ---- ffmpeg ----\nRUN install ffmpeg\n\n# ---- sox ----\nRUN install sox\n");
    expect(await services.files.read(join(draftsDir(services), "zcode.Dockerfile"))).toBeUndefined();
    // Nothing approved changed, so nothing waits for a rebuild because of it.
    expect(await services.files.read(customPath(services))).toBe("# ---- ffmpeg ----\nRUN install ffmpeg\n");
    expect(await services.files.read(approvedPath(services))).toBe(approvedBefore);

    // The last pending draft gone, there is no proposal left asking for nothing.
    expect(await removeFromEnvironment(services, "sox")).toBeUndefined();
    expect((await readEnvironment(services)).proposal).toBeUndefined();
    expect(await services.files.read(proposalPath(services))).toBeUndefined();
});

test("removing a tool the daemon drafted from runtime installs declines it, so the sweep does not draft it again", async () => {
    const services = stubServices();
    await services.runtimeInstalls.record([{ tool: "nsis", kind: "apt" }], "apt-get install -y nsis", "s1", 1);
    await services.files.write(join(draftsDir(services), "nsis.Dockerfile"), `${AUTO_MARKER} nsis\nRUN apt-get install -y nsis\n`);
    expect(await removeFromEnvironment(services, "nsis")).toBeUndefined();
    expect((await services.runtimeInstalls.read()).installs.find((entry) => entry.tool === "nsis")?.declinedAt).toEqual(expect.any(Number));
});

test("a tool removed from inside an imported draft carrying several does not come back with it", async () => {
    const services = stubServices();
    await services.files.write(
        join(draftsDir(services), "workspace.Dockerfile"),
        "# ---- zcode ----\nRUN install zcode\n\n# ---- sox ----\nRUN install sox\n",
    );
    expect((await readEnvironment(services)).proposal?.content).toBe("# ---- zcode ----\nRUN install zcode\n\n# ---- sox ----\nRUN install sox\n");
    expect(await removeFromEnvironment(services, "zcode")).toBeUndefined();
    expect((await readEnvironment(services)).proposal?.content).toBe("# ---- sox ----\nRUN install sox\n");
});

test("removing a tool that is neither approved nor waiting says so and changes nothing", async () => {
    const services = stubServices();
    await services.files.write(customPath(services), "# ---- ffmpeg ----\nRUN install ffmpeg\n");
    expect(await removeFromEnvironment(services, "zcode")).toBe("missing");
    expect(await services.files.read(customPath(services))).toBe("# ---- ffmpeg ----\nRUN install ffmpeg\n");
    expect((await services.runtimeInstalls.read()).settled).toBeUndefined();
});
