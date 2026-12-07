import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot as findRepoRoot } from "@intentic/constants/node";
import { PI_MCP_SINCE } from "@intentic/sandbox-contract/models/agent-runtimes";
import { versionAtLeast } from "../runtimes/pi/pi-rpc.js";
import { bakedPackHash, listPacks, packFragment, readPack } from "./packs.js";

const repoRoot = findRepoRoot(import.meta.url);
const sandboxRoot = join(repoRoot, "_sandbox/sandbox");

test("profiles name real packs, and placement/overlayability inference matches each pack's content", async () => {
    const packs = await listPacks();
    const byName = new Map(packs.map((pack) => [pack.name, pack]));
    const profiles = JSON.parse(readFileSync(join(sandboxRoot, "image-packs/profiles.json"), "utf8")).profiles as Record<string, string[]>;
    expect(profiles["core"]).toEqual([]);
    for (const name of profiles["standard"] ?? []) {
        expect(byName.has(name), `standard profile names unknown pack "${name}"`).toBe(true);
    }
    // vulkan and xwayland too: `environment propose <pack> --pack` is how an image gets them (bin/on-screen names them).
    for (const name of ["docker", "browser", "codex", "cursor", "devin", "grok-build", "kimi", "opencode", "pi", "translator", "vulkan", "xwayland"]) {
        expect(byName.get(name)?.overlayable, `${name} must be overlay-installable`).toBe(true);
        expect(byName.get(name)?.postTrees, `${name} must splice above the tree COPYs`).toBe(false);
    }
    // cursor's and devin's licences bar redistribution; only Connect installs them, not any profile (provider-packs.ts).
    for (const profile of Object.values(profiles)) {
        for (const closed of ["cursor", "devin"]) {
            expect(profile, `no profile may bake the ${closed} pack: its licence grants no redistribution`).not.toContain(closed);
        }
    }
    for (const name of ["messaging", "speech", "castd"]) {
        expect(byName.get(name)?.overlayable, `${name} is bake-only (COPYs from the trees context)`).toBe(false);
    }
    // messaging copies per-commit deploy trees; speech copies a static layer root, which splices above them.
    expect(byName.get("messaging")?.postTrees, "messaging must splice below the tree COPYs").toBe(true);
    expect(byName.get("speech")?.postTrees, "speech copies a static layer root and must splice above the tree COPYs").toBe(false);
    expect(byName.get("castd")?.postTrees, "castd copies a static layer root and must splice above the tree COPYs").toBe(false);
    // Privileges belong to capability handlers, not packs; rebuild executors grep for the runtime-directive token.
    for (const pack of packs) {
        expect(pack.content.includes("intentic:" + "runtime"), `${pack.name} must not carry the runtime-directive token`).toBe(false);
    }
});

test("packFragment answers by base stamp: absent → content, current → nothing, stale → content", async () => {
    const stamps = mkdtempSync(join(tmpdir(), "packs-"));
    const browser = (await readPack("browser"))!;
    expect(await packFragment("browser", stamps)).toBe(browser.content);
    writeFileSync(join(stamps, "browser"), browser.hash);
    expect(await packFragment("browser", stamps)).toBeUndefined();
    writeFileSync(join(stamps, "browser"), "0".repeat(64));
    expect(await packFragment("browser", stamps)).toBe(browser.content);
    expect(await bakedPackHash("browser", stamps)).toBe("0".repeat(64));
});

// Unknown pack names return undefined instead of throwing: a capability referencing a dropped pack must degrade, not
// crash.
test("bake-only and unknown packs compose no overlay fragment", async () => {
    const stamps = mkdtempSync(join(tmpdir(), "packs-"));
    expect(await packFragment("messaging", stamps)).toBeUndefined();
    expect(await packFragment("speech", stamps)).toBeUndefined();
    expect(await packFragment("no-such-pack", stamps)).toBeUndefined();
});

// An architecture-naming pack must ask which one it's building for (dpkg --print-architecture / uname -m); the same
// fragment composes into amd64 and arm64 alike.
test("a pack naming an architecture branches on the one it is building for", async () => {
    const NAMES_AN_ARCH = /x86_64|aarch64|[-_](x64|amd64|arm64)\b/i;
    const ASKS_WHICH = /dpkg --print-architecture|uname -m/;
    for (const pack of await listPacks()) {
        if (!NAMES_AN_ARCH.test(pack.content)) {
            continue;
        }
        expect(ASKS_WHICH.test(pack.content), `${pack.name} names an architecture but never asks which one it is building for`).toBe(true);
    }
});

// Pin-lockstep contracts each pack states in its ponytail comment; a bump on one side without the other fails here, not
// as a runtime skew.
//   browser : the packed playwright version matches the daemon's own.
//   codex : the packed CLI matches @openai/codex-sdk's exact dependency.
//   opencode: the packed CLI matches @opencode/client.
//   pi : the packed CLI is the Pi Agent capability's own pin, and at or past the floor the daemon's extension needs.
test("pack pins are in lockstep with the daemon's own dependency versions", async () => {
    const pin = (content: string, pattern: RegExp): string => {
        const match = pattern.exec(content);
        expect(match?.[1], `no pin matching ${String(pattern)}`).toEqual(expect.any(String));
        return match![1]!;
    };
    const version = (pkg: string): string => JSON.parse(readFileSync(join(sandboxRoot, "node_modules", pkg, "package.json"), "utf8")).version;
    const browser = (await readPack("browser"))!;
    expect(pin(browser.content, /playwright@(\S+) install/)).toBe(version("playwright"));
    const codex = (await readPack("codex"))!;
    const sdkDeps = JSON.parse(readFileSync(join(sandboxRoot, "node_modules/@openai/codex-sdk/package.json"), "utf8")).dependencies;
    expect(pin(codex.content, /@openai\/codex@(\S+) /)).toBe(sdkDeps["@openai/codex"]);
    const opencode = (await readPack("opencode"))!;
    expect(pin(opencode.content, /@opencode\/cli@(\S+) /)).toBe(version("@opencode/client"));
    // cursor: the packed module must match the daemon's compiled-against version; it's imported, not just invoked.
    const cursor = (await readPack("cursor"))!;
    expect(pin(cursor.content, /@cursor\/sdk@(\S+) /)).toBe(version("@cursor/sdk"));
    // pi: one Pi in the image whichever card runs it, and one new enough to mount a turn's MCP servers.
    const pi = pin((await readPack("pi"))!.content, /@earendil-works\/pi-coding-agent@(\d+\.\d+\.\d+)/);
    expect(pi).toBe(pin(readFileSync(join(repoRoot, "_extensions/pi-agent/env/pi.Dockerfile"), "utf8"), /@earendil-works\/pi-coding-agent@(\S+)$/m));
    expect(versionAtLeast(pi, PI_MCP_SINCE), `the pi pack's ${pi} is older than the extension's floor ${PI_MCP_SINCE.join(".")}`).toBe(true);
});

// The CI image carries the privacy shield's OCR models so the reader is tested against the real ones: the same
// revisions and the same bytes the pack installs, or CI would prove a model no sandbox runs.
test("the CI image's PP-OCRv6 models are the privacy pack's, revision for revision and digest for digest", async () => {
    const privacy = (await readPack("privacy"))!;
    const ciBase = readFileSync(join(repoRoot, "_tools/ci-base/Dockerfile"), "utf8");
    const pinsOf = (content: string): string[] =>
        [
            ...content.matchAll(
                /PP-OCRv6_medium_(?:det|rec)_onnx\/resolve\/(?:\$\{PRIVACY_OCR_(?:DET|REC)_REVISION\}|([0-9a-f]{40}))|\b([0-9a-f]{64}) "\$ocr\//gu,
            ),
        ]
            .map((match) => match[1] ?? match[2])
            .filter((pin): pin is string => pin !== undefined);
    const revisions = [...privacy.content.matchAll(/ARG PRIVACY_OCR_(?:DET|REC)_REVISION=([0-9a-f]{40})/gu)].map((match) => match[1] ?? "");
    const packPins = [...revisions, ...pinsOf(privacy.content)];
    expect(packPins).toHaveLength(6);
    expect(pinsOf(ciBase)).toEqual(packPins);
});

// compose-image-dockerfile.mjs and this module implement one stamp-hash protocol; a mismatch reads baked images as
// unbaked. Also pins placement: pre-trees packs splice above the daemon tree COPY, post-trees below it.
test("compose-image-dockerfile.mjs stamps the hashes this module computes, in the right halves", async () => {
    const composed = execFileSync("node", ["_tools/scripts/image/compose-image-dockerfile.mjs", "standard"], { cwd: repoRoot, encoding: "utf8" });
    const profiles = JSON.parse(readFileSync(join(sandboxRoot, "image-packs/profiles.json"), "utf8")).profiles as Record<string, string[]>;
    const standard = new Set(profiles["standard"] ?? []);
    for (const pack of await listPacks()) {
        if (!standard.has(pack.name)) {
            expect(composed, `${pack.name} is not in the standard profile and must not be stamped`).not.toContain(`> /opt/packs/${pack.name}`);
            continue;
        }
        expect(composed).toContain(`> /opt/packs/${pack.name}`);
        expect(composed, `stamp for ${pack.name} must be its content hash`).toContain(`'${pack.hash}' > /opt/packs/${pack.name}`);
    }
    const treesCopy = composed.indexOf("COPY --from=trees sandbox /opt/sandbox");
    expect(treesCopy).toBeGreaterThan(-1);
    expect(composed.indexOf("# ---- pack: docker ----")).toBeLessThan(treesCopy);
    expect(composed.indexOf("# ---- pack: browser ----")).toBeLessThan(treesCopy);
    expect(composed.indexOf("# ---- pack: messaging ----")).toBeGreaterThan(treesCopy);
    // Static layer roots sit below the first per-commit layer (the CLI tree), so a classic-store pull keeps them too.
    const cliCopy = composed.indexOf("COPY --from=trees cli /opt/intentic-cli");
    expect(cliCopy).toBeGreaterThan(-1);
    expect(composed.indexOf("# ---- pack: speech ----")).toBeLessThan(cliCopy);
    expect(composed.indexOf("COPY --link --from=trees layers/sandbox-deps/ /")).toBeLessThan(cliCopy);
    expect(composed.indexOf("COPY --link --from=trees layers/starter/ /")).toBeLessThan(cliCopy);
    // A post-trees pack's static layer root is hoisted with them: messaging's third-party packages, not its gateways.
    expect(composed.indexOf("COPY --link --from=trees layers/messaging-deps/ /")).toBeLessThan(cliCopy);
    expect(composed.indexOf("COPY --from=trees extensions/discord /opt/extensions/discord")).toBeGreaterThan(treesCopy);
    expect(composed.split("COPY --link --from=trees layers/messaging-deps/ /")).toHaveLength(2);
    // The core profile is the Dockerfile unmodified: the minimal image is not a variant.
    const core = execFileSync("node", ["_tools/scripts/image/compose-image-dockerfile.mjs", "core"], { cwd: repoRoot, encoding: "utf8" });
    expect(core).toBe(readFileSync(join(sandboxRoot, "Dockerfile"), "utf8"));
});

// The baked starter is installed by a build of its own (starter/starter.Dockerfile) into paths and versions the image
// must match: the store it pins as its storeDir, the pnpm that wrote its modules, the Node its packages were fetched
// for. The pnpm pin is one of the tool-pins check's sites; the base is held here.
test("the starter is built on the image's own base", () => {
    const fromOf = (file: string): string | undefined => /^FROM (\S+)/m.exec(readFileSync(join(sandboxRoot, file), "utf8"))?.[1];
    expect(fromOf("starter/starter.Dockerfile")).toMatch(/^node:\S+@sha256:[a-f0-9]{64}$/);
    expect(fromOf("starter/starter.Dockerfile")).toBe(fromOf("Dockerfile"));
});
