import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { rebuildPending } from "@intentic/sandbox-contract/state/sandbox-build";
import { hasOfficialBase, lintOverlay } from "@intentic/sandbox-contract/policy/overlay-lint";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { OVERLAY_RUNTIME_ENV } from "@intentic/sandbox-run";
import { stubEnv, unstubAllEnvs } from "@intentic/testing/bun";
import type { Services } from "../composition.js";
import { readPack } from "../image/packs.js";
import { environmentSourcesFake } from "../seams/environment-sources.testing.js";
import { AUTO_MARKER } from "./auto-drafts.js";
import { environmentServices } from "./environment-services.testing.js";
import {
    approveDraft,
    approveEnvironment,
    decideRuntimeInstall,
    draftsDir,
    proposalPath,
    proposeDraft,
    readEnvironment,
    rejectDraft,
    rejectEnvironment,
    removeFromEnvironment,
} from "./environment.js";
import {
    approvedPath,
    baseImageOf,
    comparableBuild,
    composedOverlay,
    composeEnvironment,
    customPath,
    pinnedBase,
    rebuildNeeded,
    runnerOverlay,
} from "./overlay.js";
import { liveApplyOf } from "./live/live-apply.js";

// A proposal is custom-section content only: the daemon owns the FROM.
const CUSTOM = "RUN apt-get update && apt-get install -y cowsay\n";
// The moving release tag the base falls back to when nothing official is available.
const RELEASE = "ghcr.io/intentic/sandbox:stable";
const FFMPEG =
    "RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \\\n" +
    "    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \\\n" +
    "    apt-get update && apt-get install -y --no-install-recommends ffmpeg";
const RUST = "RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y";

const vpn = (id: string): Capability => ({
    id,
    kind: "vpn",
    config: { provider: "wireguard", config: "[Interface]\nPrivateKey = P\n", autoConnect: "on" },
});

const read = (services: Services, path: string): Promise<string | undefined> => services.files.read(path);
const draftFile = (services: Services, tool: string): string => join(draftsDir(services), `${tool}.Dockerfile`);
// A draft as an agent's branch carries it in with a land: written on disk, asked for by nobody just now.
const land = (services: Services, tool: string, steps: string): Promise<void> => services.files.write(draftFile(services, tool), `${steps}\n`);
const proposed = async (services: Services): Promise<string | undefined> => (await readEnvironment(services)).proposal?.content;
const installed = async (services: Services, kind: "apt" | "cargo" | "pip" | "playwright", tool: string, sessions: readonly string[], at = 1_000): Promise<void> => {
    for (const session of sessions) {
        await services.runtimeInstalls.record([{ kind, tool }], `install ${tool}`, session, at);
    }
};

describe("the overlay composed from its inputs", () => {
    test.each([
        ["the running image, when it is official", "", "ghcr.io/intentic/sandbox:sha-abc1234", "ghcr.io/intentic/sandbox:sha-abc1234"],
        ["the base the runner named, over an overlay's own tag", RELEASE, "intentic-sandbox-env-demo:abc123def456", RELEASE],
        ["an unofficial base only because the runner named it", "intentic-sandbox:dev", "", "intentic-sandbox:dev"],
        ["the release for an unofficial running image nobody named", "", "evil.example.com/sandbox:latest", RELEASE],
        ["the release for an overlay's own tag", "", "intentic-sandbox-env-demo:abc123def456", RELEASE],
        // Unset must never reach the FROM line: FROM undefined is an overlay that cannot build.
        ["the release for nothing at all", undefined, undefined, RELEASE],
        ["the release for a blank base", "   ", "", RELEASE],
    ])("extends %s", (_what, base, running, expected) => {
        expect(baseImageOf(base, running)).toBe(expected);
    });

    test("pinnedBase adds the runner's digest to a reference that names none, and only a real digest", () => {
        const digest = `sha256:${"ab".repeat(32)}`;
        expect(pinnedBase(RELEASE, digest)).toBe(`${RELEASE}@${digest}`);
        expect(pinnedBase(RELEASE, "latest")).toBe(RELEASE);
        const hosted = `ghcr.io/intentic/sandbox@sha256:${"cd".repeat(32)}`;
        expect(pinnedBase(hosted, digest)).toBe(hosted);
    });

    // The scenario of 2026-10-07, 10-12 and 10-13: the owner rebuilt from what the card offered, and the card still said
    // pending, because it read a copy composed before a land, a commit or a checkout moved an input.
    test("the card offers what its inputs compose now, the file a rebuild copies is that one, and a rebuild from it is applied", async () => {
        const services = environmentServices({ image: "ghcr.io/intentic/sandbox:latest" }, [vpn("office")]);
        await services.files.write(customPath(services), "# ---- htop ----\nRUN apt-get install -y htop\n");
        const before = (await readEnvironment(services)).approved;
        await services.files.write(customPath(services), "# ---- cowsay ----\nRUN apt-get install -y cowsay\n");
        const offered = (await readEnvironment(services)).approved!;
        const copied = (await read(services, approvedPath(services)))!;
        expect(offered).toEqual({ content: copied, hash: sha256Hex(copied) });
        expect(copied).toContain("cowsay");
        expect(offered.hash).not.toBe(before?.hash);

        // Booted on the overlay's own tag, the base named: the same bytes, so nothing waits until an input moves again.
        const rebuilt: Services = {
            ...environmentServices(
                { environmentHash: offered.hash, image: "intentic-sandbox-env-demo:abc123def456", baseImage: "ghcr.io/intentic/sandbox:latest" },
                [vpn("office")],
            ),
            workspace: services.workspace,
        };
        const after = await readEnvironment(rebuilt);
        expect(after.approved).toEqual(offered);
        expect(rebuildPending(after.approved?.hash, after.appliedHash)).toBe(false);
        await rebuilt.files.write(customPath(rebuilt), "# ---- htop ----\nRUN apt-get install -y htop btop\n");
        const moved = await readEnvironment(rebuilt);
        expect(rebuildPending(moved.approved?.hash, moved.appliedHash)).toBe(true);
    });

    // What an image's composer prints for `ic` before a swap onto it (compose-overlay.ts) is the very overlay that image's
    // daemon materializes once it boots there, from its own base's pack stamps: a pack the new base bakes is left out before
    // the build rather than found pending after it.
    test("the overlay a target composes for a swap is what its daemon composes at boot there, and asking writes nothing", async () => {
        const reddit: Capability = { id: "reddit", kind: "browser", config: { platform: "reddit" } };
        const stamps = process.env["INTENTIC_PACK_STAMPS_DIR"];
        const next = "ghcr.io/intentic/sandbox:1.500.0";
        try {
            const browser = (await readPack("browser"))!;
            const old = await composeEnvironment(environmentServices({ baseImage: RELEASE }, [reddit]));
            expect(old?.content).toContain(browser.content);
            const baked = mkdtempSync(join(tmpdir(), "environment-stamps-baked-"));
            writeFileSync(join(baked, "browser"), browser.hash);
            process.env["INTENTIC_PACK_STAMPS_DIR"] = baked;
            const asked = environmentServices({ environmentHash: old!.hash, baseImage: next }, [reddit]);
            const target = (await composedOverlay(asked))!;
            expect(target.content).toContain(`FROM ${next}`);
            expect(target.content).not.toContain(browser.content);
            expect(await read(asked, approvedPath(asked))).toBeUndefined();
            const booted = environmentServices({ environmentHash: sha256Hex(target.content), image: "intentic-sandbox-env-demo:abc123def456", baseImage: next }, [reddit]);
            expect((await composeEnvironment(booted))?.content).toBe(target.content);
        } finally {
            process.env["INTENTIC_PACK_STAMPS_DIR"] = stamps;
        }
    });

    describe("steps added to a build", () => {
        // The privileges of the container a suite happens to run in are not this sandbox's.
        beforeEach(() => stubEnv(OVERLAY_RUNTIME_ENV, undefined));
        afterEach(() => unstubAllEnvs());
        const HTOP = "# ---- htop ----\nRUN apt-get install -y htop\n";
        const WINE = "# Runs Windows programs.\nRUN apt-get install -y wine";
        const FONTS = "# Fonts.\nRUN apt-get install -y fonts-noto";
        // One sandbox over time: what its container was built from, what its extensions contribute, the base it is on.
        const world = () => {
            const files = environmentServices();
            const at = (environmentHash: string, fragments: readonly string[], baseImage = RELEASE): Services => ({
                ...environmentServices({ environmentHash, baseImage }),
                workspace: files.workspace,
                runtimeInstalls: files.runtimeInstalls,
                environmentSources: environmentSourcesFake({ workspaceExtensionFragments: async () => [...fragments] }),
            });
            return { at, custom: (content: string) => files.files.write(customPath(files), content) };
        };
        const orderOf = (content: string): string[] => [...content.matchAll(/apt-get install -y (\S+)/g)].map((match) => match[1]!);

        test("an extension's come after the app the container has, and go in without a restart", async () => {
            const { at, custom } = world();
            await custom(HTOP);
            const first = (await composeEnvironment(at("", [])))!;
            const wanted = (await composeEnvironment(at(first.hash, [WINE])))!;
            expect(orderOf(wanted.content)).toEqual(["htop", "wine"]);
            expect(wanted.content.startsWith(first.content.trimEnd())).toBe(true);
            expect(await liveApplyOf(at(first.hash, [WINE]))).toEqual({ eligible: true });
            // Once it runs that build nothing waits, and the next app follows in turn.
            expect(await rebuildNeeded(at(wanted.hash, [WINE]))).toBe(false);
            await custom(`${HTOP}\n# ---- jq ----\nRUN apt-get install -y jq\n`);
            const next = (await composeEnvironment(at(wanted.hash, [WINE])))!;
            expect(orderOf(next.content)).toEqual(["htop", "wine", "jq"]);
            expect(lintOverlay(next.content)).toBeUndefined();
            expect(await liveApplyOf(at(wanted.hash, [WINE]))).toEqual({ eligible: true });
            expect(await rebuildNeeded(at(next.hash, [WINE]))).toBe(false);
        });

        test("an addition taken back before it was built leaves nothing waiting, and a step taken out puts the order back", async () => {
            const { at, custom } = world();
            await custom(HTOP);
            const first = (await composeEnvironment(at("", [])))!;
            const wine = (await composeEnvironment(at(first.hash, [WINE])))!;
            await composeEnvironment(at(wine.hash, [FONTS, WINE]));
            expect(await composeEnvironment(at(wine.hash, [WINE]))).toEqual(wine);

            await custom("# ---- jq ----\nRUN apt-get install -y jq\n");
            const without = (await composeEnvironment(at(wine.hash, [WINE])))!;
            expect(orderOf(without.content)).toEqual(["wine", "jq"]);
            expect((await liveApplyOf(at(wine.hash, [WINE])))?.eligible).toBe(false);
        });

        // An image asked before a swap sees the hash the container was created with, never what was applied to it since,
        // and the daemon that boots on the build finds no record of it: both go by the overlay last written.
        test("a swap onto another base keeps the order the container has, and its daemon asks for no rebuild", async () => {
            const { at, custom } = world();
            await custom(HTOP);
            const first = (await composeEnvironment(at("", [])))!;
            const wine = (await composeEnvironment(at(first.hash, [WINE])))!;
            const fonts = (await composeEnvironment(at(wine.hash, [FONTS, WINE])))!;
            expect(orderOf(fonts.content)).toEqual(["htop", "wine", "fonts-noto"]);
            const next = "ghcr.io/intentic/sandbox:1.500.0";
            const built = (await composedOverlay(at(first.hash, [FONTS, WINE], next), "written"))!;
            expect(built.content).toBe(fonts.content.replace(RELEASE, next));
            expect(await rebuildNeeded(at(sha256Hex(built.content), [FONTS, WINE], next))).toBe(false);

            // An image whose own steps changed builds them all again: the listed order, there and once it has booted.
            const newer = `${FONTS} fonts-inter`;
            const changed = (await composedOverlay(at(first.hash, [newer, WINE], next), "written"))!;
            expect(orderOf(changed.content)).toEqual(["fonts-noto", "wine", "htop"]);
            expect(await rebuildNeeded(at(sha256Hex(changed.content), [newer, WINE], next))).toBe(false);
        });

        test("a runner is built in the listed order, and is level with a sandbox that has the same steps in another", async () => {
            const { at, custom } = world();
            await custom(HTOP);
            const first = (await composeEnvironment(at("", [])))!;
            const wine = (await composeEnvironment(at(first.hash, [WINE])))!;
            const parent = at(wine.hash, [WINE]);
            const runner = (await runnerOverlay(parent))!;
            expect(orderOf(runner.content)).toEqual(["wine", "htop"]);
            expect((await comparableBuild(parent)).overlay).toBe(runner.hash);
            // One whose steps already stand as listed is compared by the hash it runs.
            expect((await comparableBuild(at(first.hash, []))).overlay).toBe(first.hash);
        });
    });

    test("capability fragments ride it once each, runtime directives included, whatever order the capabilities are in", async () => {
        const discord: Capability = { id: "discord", kind: "cli", config: { provider: "discord", botToken: "t" } };
        const composed = (await composeEnvironment(environmentServices({}, [vpn("office"), discord, vpn("home-lab")])))!;
        expect(hasOfficialBase(composed.content)).toBe(true);
        expect(composed.content.match(/wireguard-tools/g)).toHaveLength(1);
        expect(composed.content).toContain("# intentic:runtime --device=/dev/net/tun");
        expect(composed.content).toContain("# intentic:runtime --cap-add=NET_ADMIN");
        expect(await composeEnvironment(environmentServices({}, [discord, vpn("office")]))).toEqual(composed);
    });

    // A hosted VM is root over its whole machine: no runtime directive means anything there, nor a fragment of nothing else.
    test("a hosted machine's overlay carries no runtime directive, nor a fragment that was only one", async () => {
        const services: Services = {
            ...environmentServices({ vm: true }),
            environmentSources: environmentSourcesFake({
                providerPackFragments: async () => [
                    "# docker capability: grants dockerd its privileges\n# intentic:runtime --privileged",
                    "# vpn tools\nRUN apt-get install -y openconnect\n# intentic:runtime --cap-add=NET_ADMIN",
                ],
            }),
        };
        expect((await composedOverlay(services))?.fragments).toEqual(["# vpn tools\nRUN apt-get install -y openconnect"]);
    });

    test("with nothing left it is gone on a stock container, and a bare FROM on one built from an overlay", async () => {
        const stock = environmentServices();
        await stock.files.write(approvedPath(stock), "stale");
        expect(await composeEnvironment(stock)).toBeUndefined();
        expect(await read(stock, approvedPath(stock))).toBeUndefined();
        // The hash-pinned rebuild path back to stock.
        const bare = await composeEnvironment(environmentServices({ environmentHash: "deadbeef" }));
        expect(hasOfficialBase(bare!.content)).toBe(true);
        expect(bare!.content).not.toContain("# ---- custom");
    });
});

describe("a proposal and the owner's answer", () => {
    test("approving stores the custom section and composes it; approving an empty one clears it", async () => {
        const services = environmentServices();
        expect(await readEnvironment(services)).toEqual({ container: "intentic-sandbox-demo" });
        await services.files.write(proposalPath(services), CUSTOM);
        const hash = sha256Hex(CUSTOM);
        expect(await readEnvironment(services)).toEqual({ proposal: { content: CUSTOM, hash }, container: "intentic-sandbox-demo" });

        expect(await approveEnvironment(services, hash)).toBeUndefined();
        const state = await readEnvironment(services);
        expect(state.proposal).toBeUndefined();
        expect(state.custom).toEqual({ content: CUSTOM, hash });
        expect(hasOfficialBase(state.approved!.content)).toBe(true);
        expect(state.approved!.content).toContain(CUSTOM.trim());

        await services.files.write(proposalPath(services), "");
        expect(await approveEnvironment(services, sha256Hex(""))).toBeUndefined();
        expect(await read(services, customPath(services))).toBe("");
        expect(await read(services, approvedPath(services))).toBeUndefined();
    });

    test("approve refuses a missing proposal, one changed since it was reviewed, a FROM line and a runtime directive", async () => {
        const services = environmentServices();
        expect(await approveEnvironment(services, "whatever")).toBe("missing");
        await services.files.write(proposalPath(services), CUSTOM);
        expect(await approveEnvironment(services, sha256Hex("RUN evil\n"))).toBe("mismatch");
        for (const content of ["FROM alpine:latest\nRUN true\n", "RUN true\n# intentic:runtime --cap-add=SYS_ADMIN\n"]) {
            await services.files.write(proposalPath(services), content);
            expect(await approveEnvironment(services, sha256Hex(content))).toBe("invalid");
        }
        expect(await read(services, customPath(services))).toBeUndefined();
        expect(await read(services, approvedPath(services))).toBeUndefined();
    });

    // Parallel agents draft one file per tool. Approval replaces the custom section, so the proposal carries it forward: a
    // tool left out would be uninstalled by the next rebuild. An unconditional write would wake the workspace watcher into
    // the very read that made it.
    test("drafts join the approved section in a stable order, written once however often it is read", async () => {
        const services = environmentServices();
        await services.files.write(customPath(services), "# ---- jq ----\nRUN install jq\n");
        await land(services, "ffmpeg", "RUN install ffmpeg");
        await land(services, "cowsay", "RUN install cowsay");
        const written: string[] = [];
        const { write } = services.files;
        const counted: Services = {
            ...services,
            files: { ...services.files, read: services.files.read, remove: services.files.remove, write: async (path, content) => {
                written.push(path);
                await write(path, content);
            } },
        };
        const merged = "# ---- jq ----\nRUN install jq\n\n# ---- cowsay ----\nRUN install cowsay\n\n# ---- ffmpeg ----\nRUN install ffmpeg\n";
        expect(await proposed(counted)).toBe(merged);
        expect(written.toSorted()).toEqual([approvedPath(services), proposalPath(services)].toSorted());
        written.length = 0;
        expect(await proposed(counted)).toBe(merged);
        expect(written).toEqual([]);
    });

    test("a draft replaces its approved tool's block, an identical one asks nothing, and a repeated block counts once", async () => {
        const services = environmentServices();
        const v1 = "# ---- zcode ----\nRUN install zcode-v1\n";
        // An older release appended repeats: composed once as stored, collapsed by the next approve.
        await services.files.write(customPath(services), `${v1}\n${v1}`);
        expect((await composeEnvironment(services))?.content.match(/RUN install zcode-v1/g)).toHaveLength(1);
        await land(services, "zcode", "RUN install zcode-v1");
        expect(await proposed(services)).toBeUndefined();
        await land(services, "zcode", "RUN install zcode-v2");
        const { proposal } = await readEnvironment(services);
        expect(proposal?.content).toBe("# ---- zcode ----\nRUN install zcode-v2\n");
        expect(await approveEnvironment(services, proposal!.hash)).toBeUndefined();
        expect(await read(services, customPath(services))).toBe(proposal?.content);
    });

    test("rejecting drops the drafts, keeps the approved section, and tells the sweep to stop only what it drafted itself", async () => {
        const services = environmentServices();
        await services.files.write(customPath(services), CUSTOM);
        await installed(services, "apt", "nsis", ["s1"]);
        await land(services, "nsis", `${AUTO_MARKER} nsis\nRUN apt-get install -y nsis`);
        await land(services, "ffmpeg", "RUN apt-get install -y ffmpeg");
        expect(await proposed(services)).toContain("nsis");
        await rejectEnvironment(services);
        expect(await proposed(services)).toBeUndefined();
        expect(await read(services, customPath(services))).toBe(CUSTOM);
        expect((await services.runtimeInstalls.read()).installs[0]?.declinedAt).toEqual(expect.any(Number));
    });
});

describe("runtime installs on the card", () => {
    test("one is listed when several sessions made it and nothing answers it yet, with its evidence and the step that would bake it", async () => {
        const services = environmentServices();
        await installed(services, "playwright", "chromium-headless-shell", ["s1", "s2"]);
        await installed(services, "pip", "zizmor", ["s1", "s2"]);
        await installed(services, "apt", "jq", ["s1"]);
        await installed(services, "apt", "ffmpeg", ["s1", "s2"]);
        await services.files.write(customPath(services), "# ---- ffmpeg ----\nRUN apt-get update && apt-get install -y ffmpeg\n");
        // A snapshot of a container that no longer exists: born in 1970, never this one.
        await services.runtimeInstalls.saveDrift({ bornAt: 1_000, at: 2_000, apt: ["jq"], paths: [] });

        const { recurring, drift } = await readEnvironment(services);
        expect(drift).toBeUndefined();
        expect(recurring?.map((entry) => entry.tool).toSorted()).toEqual(["chromium-headless-shell", "zizmor"]);
        const browser = recurring?.find((entry) => entry.tool === "chromium-headless-shell");
        expect(browser).toMatchObject({ sessions: 2, sessionIds: ["s1", "s2"], commands: ["install chromium-headless-shell"] });
        expect(browser?.step).toContain("playwright install --with-deps");
        // No mechanical step for pip: the fix is a judgement call.
        expect(recurring?.find((entry) => entry.tool === "zizmor")?.step).toBeUndefined();
    });

    test("one the Nix profile provides drops off, since every rebuild keeps the profile", async () => {
        const empty = process.env["INTENTIC_NIX_ROOT"];
        const root = mkdtempSync(join(tmpdir(), "environment-nix-"));
        const generation = join(root, "var/nix/profiles/intentic-4-link");
        mkdirSync(join(generation, "bin"), { recursive: true });
        writeFileSync(join(generation, "bin/cargo-xwin"), "#!/bin/sh\n");
        symlinkSync("intentic-4-link", join(root, "var/nix/profiles/intentic"));
        const services = environmentServices();
        await installed(services, "cargo", "cargo-xwin", ["s1", "s2"]);
        await installed(services, "cargo", "cargo-zigbuild", ["s1", "s2"]);
        try {
            process.env["INTENTIC_NIX_ROOT"] = root;
            expect((await readEnvironment(services)).recurring?.map((entry) => entry.tool)).toEqual(["cargo-zigbuild"]);
        } finally {
            process.env["INTENTIC_NIX_ROOT"] = empty;
        }
    });

    test("each unanswered row carries its advice, the titles of the sessions behind it, and its batch", async () => {
        const services = environmentServices();
        const now = Date.now();
        await installed(services, "cargo", "cargo-zigbuild", ["s1", "s2"], now);
        for (const session of ["s1", "s2"]) {
            await services.runtimeInstalls.record(
                [{ kind: "apt", tool: "meson" }, { kind: "apt", tool: "ninja-build" }],
                "apt-get install -y meson ninja-build",
                session,
                now,
            );
        }
        await installed(services, "apt", "nasm", ["s1", "s2"]);
        await services.runtimeInstalls.saveOwners({ at: now, found: [{ tool: "cargo-zigbuild", path: "scripts/build-ic.sh", image: false }] });

        const rows = new Map(((await readEnvironment(services)).recurring ?? []).map((entry) => [entry.tool, entry]));
        expect(rows.get("cargo-zigbuild")).toMatchObject({
            advice: { verdict: "dismiss", reason: "repo-script", path: "scripts/build-ic.sh" },
            sessionTitles: { s1: "Cross-build the ic binaries" },
        });
        expect(rows.get("cargo-zigbuild")?.group).toBeUndefined();
        expect(rows.get("meson")).toMatchObject({ advice: { verdict: "wait", reason: "gone" }, group: "meson" });
        expect(rows.get("ninja-build")?.group).toBe("meson");
        // Nobody has installed it since 1970: folded away, below every row still asking.
        expect(rows.get("nasm")).toMatchObject({ advice: { verdict: "dismiss", reason: "unused" }, stale: true });
        expect([...rows.keys()].at(-1)).toBe("nasm");

        await decideRuntimeInstall(services, { tool: "meson", decision: "dismiss" });
        const meson = (await readEnvironment(services)).recurring?.find((entry) => entry.tool === "meson");
        expect(meson?.advice).toBeUndefined();
        expect(meson?.declined).toBe(true);
    });

    test("adopting drafts its step at once, without the sweep's gates; a kind with no mechanical step cannot be adopted", async () => {
        const services = environmentServices();
        await installed(services, "cargo", "cargo-xwin", ["s1"]);
        await installed(services, "pip", "zizmor", ["s1"]);
        expect(await decideRuntimeInstall(services, { tool: "cargo-xwin", decision: "adopt" })).toBeUndefined();
        expect((await read(services, draftFile(services, "cargo-xwin")))?.split("\n")[0]).toBe(`${AUTO_MARKER} cargo-xwin`);
        expect(await proposed(services)).toContain("RUN cargo install --locked cargo-xwin");
        expect(await decideRuntimeInstall(services, { tool: "zizmor", decision: "adopt" })).toBe("unavailable");
    });

    test("dismissing one takes its auto-draft and proposal with it, and never an agent's own draft; restoring undoes the no", async () => {
        const services = environmentServices();
        const declined = async (tool: string) => (await services.runtimeInstalls.read()).installs.find((entry) => entry.tool === tool)?.declinedAt;
        await installed(services, "apt", "nsis", ["s1"]);
        await installed(services, "apt", "sox", ["s1"]);
        await land(services, "nsis", `${AUTO_MARKER} nsis\nRUN apt-get install -y nsis`);
        expect(await proposed(services)).toContain("nsis");
        await decideRuntimeInstall(services, { tool: "nsis", decision: "dismiss" });
        expect(await declined("nsis")).toEqual(expect.any(Number));
        expect(await proposed(services)).toBeUndefined();
        expect(await read(services, draftFile(services, "nsis"))).toBeUndefined();
        await land(services, "sox", "RUN apt-get install -y sox");
        await decideRuntimeInstall(services, { tool: "sox", decision: "dismiss" });
        expect(await read(services, draftFile(services, "sox"))).toContain("sox");
        await decideRuntimeInstall(services, { tool: "nsis", decision: "restore" });
        expect(await declined("nsis")).toBeUndefined();
    });
});

// One tool at a time, as a need's card answers it (needs/kinds/environment-need.ts).
describe("one tool's draft", () => {
    test("is approved alone into the custom section, replacing its own block, and the others stay pending", async () => {
        const services = environmentServices();
        await services.files.write(customPath(services), "# ---- ffmpeg ----\nRUN install ffmpeg-old\n");
        expect(await proposeDraft(services, "ffmpeg", `${FFMPEG}\n`)).toEqual({ file: "ffmpeg.Dockerfile" });
        expect(await proposeDraft(services, "Rust Toolchain", RUST)).toEqual({ file: "rust-toolchain.Dockerfile" });
        const approved = await approveDraft(services, "ffmpeg");
        expect(await read(services, customPath(services))).toBe(`# ---- ffmpeg ----\n${FFMPEG}\n`);
        expect(await read(services, draftFile(services, "ffmpeg"))).toBeUndefined();
        expect(await read(services, proposalPath(services))).toContain("# ---- rust-toolchain ----");
        const overlay = (await read(services, approvedPath(services)))!;
        expect(overlay).toContain(FFMPEG);
        expect(approved).toEqual({ hash: sha256Hex(overlay) });
        expect(await approveDraft(services, "ghost")).toEqual({ problem: "no draft is waiting for ghost" });
    });

    test.each([
        ["a base image of its own", "FROM alpine\nRUN true", "may not contain FROM"],
        ["a file from no build context", "COPY . /app", '"COPY . /app" is none of them'],
        ["an ARG with no value", 'ARG TOKEN\nRUN echo "$TOKEN"', '"ARG TOKEN" is none of them'],
        ["an apt install without the cache mounts", "RUN apt-get update && apt-get install -y ffmpeg", "must mount both apt caches"],
        ["one with half of them", "RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \\\n    apt install -y ffmpeg", "must mount both apt caches"],
        // A mount on one RUN does not vouch for an install on the next.
        ["one after a RUN that has them", `${FFMPEG}\nRUN apt-get install -y sox`, "must mount both apt caches"],
        ["a deletion of the mounted lists", `${FFMPEG} \\\n    && rm -rf /var/lib/apt/lists/*`, "leave /var/lib/apt/lists alone"],
    ])("is refused for %s", async (_what, steps, problem) => {
        expect(await proposeDraft(environmentServices(), "tool", steps)).toEqual({ problem: expect.stringContaining(problem) });
    });

    test("takes a valued ARG, needs a name a file can have, and one filed before the apt rule is still the owner's to approve", async () => {
        const services = environmentServices();
        expect(await proposeDraft(services, "pinned", "ARG V=1.2.3\nRUN echo $V")).toEqual({ file: "pinned.Dockerfile" });
        expect(await proposeDraft(services, "!!!", "RUN true")).toHaveProperty("problem");
        await land(services, "sox", "RUN apt-get install -y sox");
        expect(await approveDraft(services, "sox")).toHaveProperty("hash");
    });
});

// Agents commit their drafts on their own branch, so every land can carry a copy of one the owner already answered back
// into environment.d: it must not ask again.
describe("a copy of an answered draft coming back with a land", () => {
    const STEPS = "RUN install zcode";
    const answers: readonly (readonly [string, (services: Services) => Promise<unknown>])[] = [
        ["approved, then taken out", async (services) => {
            await approveDraft(services, "zcode");
            await removeFromEnvironment(services, "zcode");
        }],
        ["approved, then approved again in a newer version", async (services) => {
            await approveDraft(services, "zcode");
            await proposeDraft(services, "zcode", "RUN install zcode-v2");
            await approveDraft(services, "zcode");
        }],
        ["declined on its own", (services) => rejectDraft(services, "zcode")],
        ["declined with the whole proposal", (services) => rejectEnvironment(services)],
        ["taken out while pending", (services) => removeFromEnvironment(services, "zcode")],
    ];
    test.each(answers)("%s, asks nothing and is cleared away", async (_how, answer) => {
        const services = environmentServices();
        await proposeDraft(services, "zcode", STEPS);
        await readEnvironment(services);
        await answer(services);
        expect(await read(services, proposalPath(services))).toBeUndefined();
        const custom = await read(services, customPath(services));
        await land(services, "zcode", STEPS);
        expect(await proposed(services)).toBeUndefined();
        expect(await read(services, draftFile(services, "zcode"))).toBeUndefined();
        expect(await read(services, customPath(services))).toBe(custom);
    });

    // The card approves by the name the agent said; the block is named as its file names it, which is what a returning copy
    // is read by. A block from before that keeps its raw spelling, and its removal settles the file's name too.
    test.each(["rust-toolchain", "Rust Toolchain"])("asks nothing after the block named %s was taken out", async (block) => {
        const services = environmentServices();
        if (block === "rust-toolchain") {
            await proposeDraft(services, "Rust Toolchain", RUST);
            await approveDraft(services, "Rust Toolchain");
        } else {
            await services.files.write(customPath(services), `# ---- Rust Toolchain ----\n${RUST}\n`);
        }
        expect(await removeFromEnvironment(services, block)).toBeUndefined();
        await land(services, "rust-toolchain", RUST);
        expect(await proposed(services)).toBeUndefined();
    });

    test("asks again for different steps, and for the same ones once an agent proposes them on purpose", async () => {
        const services = environmentServices();
        await proposeDraft(services, "zcode", STEPS);
        await rejectDraft(services, "zcode");
        await land(services, "zcode", `${STEPS} --fixed`);
        expect(await proposed(services)).toBe(`# ---- zcode ----\n${STEPS} --fixed\n`);
        await rejectDraft(services, "zcode");
        expect(await proposeDraft(services, "zcode", STEPS)).toEqual({ file: "zcode.Dockerfile" });
        expect(await proposed(services)).toBe(`# ---- zcode ----\n${STEPS}\n`);
    });
});

describe("taking a tool out", () => {
    test("an approved one leaves the overlay, which then waits for a rebuild; one that is nowhere changes nothing", async () => {
        const services = environmentServices();
        const both = "# ---- zcode ----\nRUN install zcode\n\n# ---- ffmpeg ----\nRUN install ffmpeg\n";
        await services.files.write(customPath(services), both);
        const before = (await composeEnvironment(services))?.hash;
        // The proposal an earlier approve left behind names zcode too; it must not come back as a decision.
        await services.files.write(proposalPath(services), both);
        expect(await removeFromEnvironment(services, "zcode")).toBeUndefined();
        const state = await readEnvironment(services);
        expect(state.custom?.content).toBe("# ---- ffmpeg ----\nRUN install ffmpeg\n");
        expect(state.proposal).toBeUndefined();
        expect(state.approved?.content).not.toContain("zcode");
        expect(state.approved?.hash).not.toBe(before);
        expect(await removeFromEnvironment(services, "nowhere")).toBe("missing");
        expect((await readEnvironment(services)).custom).toEqual(state.custom);
    });

    test("a pending one leaves the rest of the proposal up and the overlay as it was", async () => {
        const services = environmentServices();
        await services.files.write(customPath(services), "# ---- ffmpeg ----\nRUN install ffmpeg\n");
        await land(services, "zcode", "RUN install zcode");
        // One draft file may carry several tools (a workspace or definition import).
        await land(services, "workspace", "# ---- sox ----\nRUN install sox\n\n# ---- jq ----\nRUN install jq");
        const before = (await readEnvironment(services)).approved;
        for (const tool of ["zcode", "sox"]) {
            expect(await removeFromEnvironment(services, tool)).toBeUndefined();
        }
        const state = await readEnvironment(services);
        expect(state.proposal?.content).toBe("# ---- ffmpeg ----\nRUN install ffmpeg\n\n# ---- jq ----\nRUN install jq\n");
        expect(state.approved).toEqual(before);
    });

    test("one the daemon drafted from runtime installs is declined, so the sweep does not draft it again", async () => {
        const services = environmentServices();
        await installed(services, "apt", "nsis", ["s1"]);
        await land(services, "nsis", `${AUTO_MARKER} nsis\nRUN apt-get install -y nsis`);
        expect(await removeFromEnvironment(services, "nsis")).toBeUndefined();
        expect((await services.runtimeInstalls.read()).installs[0]?.declinedAt).toEqual(expect.any(Number));
    });
});
