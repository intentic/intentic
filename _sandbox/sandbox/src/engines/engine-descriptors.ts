import { execFile } from "node:child_process";
import { readFile, readdir, rm } from "node:fs/promises";
import { arch, platform } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { errorMessage, undefinedIfMissing } from "@intentic/base/errors";
import { pathExists } from "@intentic/base/fs";
import type { EngineId } from "@intentic/sandbox-contract/schemas/engines";
import { isNewer } from "@intentic/sandbox-contract/state/versions";
import { readPack } from "../image/packs.js";

// Per-engine table: what package upstream publishes it as, what a working install looks like, and what proves a copy
// still works. The floor is read from the pack that installs it (or Claude's own npm dependency), never restated by
// hand. Verification means the daemon's actual use still works, not just that the download finished.

const execFileAsync = promisify(execFile);

// Long enough for a cold binary's first exec; a timeout quarantines the copy instead of hanging the install.
const PROBE_TIMEOUT_MS = 60_000;
const MAX_BUFFER = 1024 * 1024;

export interface EnginePaths {
    // Module a consumer imports, for an engine that runs in this process; absent for a purely spawned engine.
    readonly jsEntry?: string;
    // The executable a consumer spawns. Absent for a purely in-process engine.
    readonly binPath?: string;
}

export type EngineSource =
    | { readonly kind: "npm"; readonly package: string }
    // Translator only: a GitHub release asset instead of npm; same store and channels, different fetch. `arch`, here and
    // below, is upstream's word for this machine's build, which is also the key engines.json records its sha256 by.
    | {
          readonly kind: "github-release";
          readonly repo: string;
          readonly arch: () => string;
          readonly asset: (version: string, arch: string) => string;
          readonly binary: string;
      }
    // A vendor that publishes neither (xAI's Grok Build): its newest version is the text a channel URL answers, and each
    // version is one gzipped binary at a URL of its own.
    | {
          readonly kind: "download";
          readonly channel: string;
          readonly arch: () => string;
          readonly artifact: (version: string, arch: string) => string;
          readonly binary: string;
      }
    // Muse Code only: Meta publishes the program on its own download host, one native binary per platform listed with its
    // sha256 in a per-version manifest, and names the newest version on a release channel. npm carries only its SDK.
    | {
          readonly kind: "meta-release";
          readonly channelUrl: string;
          readonly manifestUrl: (version: string) => string;
          readonly platform: string;
          readonly binary: string;
      };

export interface EngineDescriptor {
    readonly id: EngineId;
    readonly label: string;
    readonly source: EngineSource;
    // The name the image's own copy answers to on PATH; absent for an engine the daemon imports rather than spawns.
    readonly command?: string;
    // What lives where inside an installed prefix; whether paths exist is verify()'s question, not this one.
    readonly paths: (prefix: string) => Promise<EnginePaths>;
    // Version the image bakes; undefined is ordinary (no provider pack baked) and means store-only.
    readonly baked: () => Promise<string | undefined>;
    // Undefined when this installed prefix is fit to serve turns, else the sentence saying why it is not.
    readonly verify: (prefix: string) => Promise<string | undefined>;
    // What the engine calls itself when different from its published version; absent means they match.
    readonly reportedVersion?: (prefix: string) => Promise<string | undefined>;
    // Whether a published version satisfies a stated floor; only Claude overrides the default comparison.
    readonly satisfiesFloor?: (published: string, floor: string) => boolean;
    // Undefined when this daemon can drive a version at all, else the sentence saying why not. Checked wherever a
    // version could reach a turn (the store's pointer, a channel's target, an install), because a copy downloaded for an
    // older daemon outlives the upgrade on the volume.
    readonly incompatible?: (version: string) => string | undefined;
    // The engines.json key this build reads its blessed version under, when not the id. A major the released daemons
    // cannot drive gets a key of its own, so blessing it never reaches them: every daemon reads the list from main.
    readonly listKey?: string;
    // Runs on a freshly downloaded prefix before it is verified; trims what the package fetched and this machine never runs.
    readonly afterInstall?: (prefix: string) => Promise<void>;
}

const majorOf = (version: string): string => version.split(".")[0] ?? "";
const lastComponent = (version: string): number => Number(version.split(".").at(-1) ?? "0");

// The pin a pack's install line carries, the version the image bakes. Requires exactly one capture group match; more or
// none fails loudly rather than silently reading as no floor.
const packPin = async (pack: string, pattern: RegExp): Promise<string | undefined> => {
    const content = (await readPack(pack))?.content;
    const matches = content === undefined ? [] : [...content.matchAll(pattern)].map((match) => match[1]);
    return matches.length === 1 ? matches[0] : undefined;
};

// A binary that answers any of these is present and runnable; a non-zero exit still proves it launched, so only
// ENOENT/EACCES/ENOEXEC and a timeout count as failure.
const answersVersion = async (bin: string, args: readonly string[] = ["--version"]): Promise<string | undefined> => {
    try {
        await execFileAsync(bin, [...args], { timeout: PROBE_TIMEOUT_MS, maxBuffer: MAX_BUFFER });
        return undefined;
    } catch (error) {
        const code = (error as { code?: unknown }).code;
        const killed = (error as { killed?: unknown }).killed === true;
        if (killed) {
            return `${bin} did not answer ${args.join(" ")} within ${PROBE_TIMEOUT_MS / 1000}s`;
        }
        // Anything but "cannot execute this file" means the program ran and merely disliked the argument.
        return code === "ENOENT" || code === "EACCES" || code === "ENOEXEC" ? `${bin} could not be run (${String(code)})` : undefined;
    }
};

// Names the daemon calls on the Claude SDK; checked here so a missing export fails the install, not a turn.
export const CLAUDE_SDK_EXPORTS = [
    "query",
    "tool",
    "createSdkMcpServer",
    "getSessionInfo",
    "getSessionMessages",
    "getSubagentMessages",
    "listSessions",
    "USAGE_LIMIT_ERROR_PREFIXES",
] as const;

// Run by a child Node: imports the module named first and answers, as one line of JSON, which of the names after it the
// module does not export, or the sentence its import threw. Exits once that is written, so a module that leaves a
// handle open cannot keep the child waiting out the timeout.
const EXPORTS_PROBE = `const [entry, ...names] = process.argv.slice(1);
let answer;
try {
    const loaded = await import(entry);
    answer = { missing: names.filter((name) => loaded[name] === undefined) };
} catch (error) {
    // allow(primitive-tiers): this runs in the child Node, which has no @intentic/base to import.
    answer = { failed: error instanceof Error ? error.message : String(error) };
}
process.stdout.write(JSON.stringify(answer), () => process.exit(0));`;

// Reports which exports a module is missing, for the two engines the daemon loads rather than spawns; a module that
// throws on load fails the install here instead of a turn. The import happens in a short-lived child, never in the
// daemon: an ES module cannot be unloaded, so each version the updater verified stayed resident until the daemon
// restarted (the Cursor SDK alone is 24 MB of heap, verified even on a sandbox with no Cursor account).
const missingExports = async (entry: string, names: readonly string[]): Promise<string | undefined> => {
    let answer: { readonly missing?: readonly string[]; readonly failed?: string };
    try {
        const { stdout } = await execFileAsync(process.execPath, ["--input-type=module", "--eval", EXPORTS_PROBE, pathToFileURL(entry).href, ...names], {
            timeout: PROBE_TIMEOUT_MS,
            maxBuffer: MAX_BUFFER,
        });
        // SAFETY: EXPORTS_PROBE writes this one JSON shape to stdout and nothing else.
        answer = JSON.parse(stdout) as typeof answer;
    } catch (error) {
        const killed = (error as { killed?: unknown }).killed === true;
        return `${entry} could not be imported: ${killed ? `no answer within ${PROBE_TIMEOUT_MS / 1000}s` : errorMessage(error)}`;
    }
    if (answer.failed !== undefined) {
        return `${entry} could not be imported: ${answer.failed}`;
    }
    const missing = answer.missing ?? [];
    return missing.length === 0 ? undefined : `${entry} does not export ${missing.join(", ")}`;
};

// The Claude CLI binary as a package path, one per variant this platform can run, glibc before musl; an install carries
// the variant its libc runs, so an Alpine-based image needs no change here. Names the binary of either SDK copy.
export const claudeBinaryNames = (): string[] => {
    const target = `${platform()}-${arch()}`;
    const suffix = platform() === "win32" ? ".exe" : "";
    const names = platform() === "linux" ? [target, `${target}-musl`] : [target];
    return names.map((name) => `@anthropic-ai/claude-agent-sdk-${name}/claude${suffix}`);
};

// Computed rather than resolved through the loaded module, so the daemon can name the binary of a store copy directly.
const claudeBinCandidates = (prefix: string): string[] => claudeBinaryNames().map((name) => join(prefix, "node_modules", name));

const claudeBin = async (prefix: string): Promise<string | undefined> => {
    for (const candidate of claudeBinCandidates(prefix)) {
        if (await pathExists(candidate)) {
            return candidate;
        }
    }
    return undefined;
};

// Reads a package's own manifest to find its declared ESM entry, rather than assuming a path; require.resolve returns
// the CJS bundle and refuses a manifest subpath outside the package's `exports` map.
const readManifest = async (packageDir: string): Promise<Record<string, unknown> | undefined> =>
    readFile(join(packageDir, "package.json"), "utf8")
        .then((raw) => JSON.parse(raw) as Record<string, unknown>)
        .catch(() => undefined);

// The entry an installed package declares for ESM consumers, in the order Node itself consults.
const declaredEntry = (manifest: Record<string, unknown> | undefined): string | undefined => {
    const exported = (manifest?.["exports"] as { "."?: { import?: unknown } } | undefined)?.["."]?.import;
    return [exported, manifest?.["module"], manifest?.["main"]].find((value): value is string => typeof value === "string" && value !== "");
};

const declaredEsmEntry = async (packageDir: string): Promise<string | undefined> => {
    const declared = declaredEntry(await readManifest(packageDir));
    if (declared === undefined) {
        return undefined;
    }
    return isAbsolute(declared) ? declared : resolve(packageDir, declared);
};

const installedVersionOf = async (packageDir: string): Promise<string | undefined> => {
    const version = (await readManifest(packageDir))?.["version"];
    return typeof version === "string" ? version : undefined;
};

const CLAUDE_PACKAGE = "@anthropic-ai/claude-agent-sdk";

const claudeDescriptor: EngineDescriptor = {
    id: "claude",
    label: "Claude Code",
    source: { kind: "npm", package: CLAUDE_PACKAGE },
    paths: async (prefix) => {
        const bin = await claudeBin(prefix);
        return {
            jsEntry: join(prefix, "node_modules", CLAUDE_PACKAGE, "sdk.mjs"),
            ...(bin === undefined ? {} : { binPath: bin }),
        };
    },
    // The daemon's own npm dependency, resolved through Node rather than restated; this build's version of it is the
    // floor, so a catalog bump moves both together.
    baked: async () => {
        const entry = await import.meta.resolve(CLAUDE_PACKAGE);
        return installedVersionOf(dirname(new URL(entry).pathname));
    },
    verify: async (prefix) => {
        const { jsEntry, binPath } = await claudeDescriptor.paths(prefix);
        if (binPath === undefined) {
            return `no ${platform()}-${arch()} Claude Code binary in the downloaded package`;
        }
        return (await missingExports(jsEntry ?? "", CLAUDE_SDK_EXPORTS)) ?? (await answersVersion(binPath));
    },
    // The CLI's own version, read from the manifest the SDK ships beside its binaries rather than derived; it is the
    // number the API's floors are stated in.
    reportedVersion: async (prefix) => {
        const manifest = await readFile(join(prefix, "node_modules", CLAUDE_PACKAGE, "manifest.json"), "utf8")
            .then((raw) => JSON.parse(raw) as { version?: unknown })
            .catch(() => undefined);
        return typeof manifest?.version === "string" ? manifest.version : undefined;
    },
    // sdk 0.3.257 ships as Claude Code 2.1.257, sharing the last component; a CLI-numbered floor compares on that when
    // majors differ, else it compares normally. Only an assumption: the installed manifest version is re-checked
    // afterward.
    satisfiesFloor: (published, floor) => {
        if (majorOf(published) === majorOf(floor)) {
            return published === floor || isNewer(published, floor);
        }
        return lastComponent(published) >= lastComponent(floor);
    },
};

const codexDescriptor: EngineDescriptor = {
    id: "codex",
    label: "Codex",
    source: { kind: "npm", package: "@openai/codex" },
    command: "codex",
    // The wrapper, not the platform binary: it runs `codex app-server --stdio` and picks the platform package.
    paths: async (prefix) => ({ binPath: join(prefix, "node_modules", "@openai", "codex", "bin", "codex.js") }),
    baked: () => packPin("codex", /@openai\/codex@(\S+)/g),
    verify: async (prefix) => {
        const { binPath } = await codexDescriptor.paths(prefix);
        if (binPath === undefined || !(await pathExists(binPath))) {
            return "the downloaded package has no codex wrapper";
        }
        // Runs via this process's own Node; npm's executable bit lands on the .bin link, not always the file.
        return answersVersion(process.execPath, [binPath, "--version"]);
    },
};

const CURSOR_PACKAGE = "@cursor/sdk";

const cursorDescriptor: EngineDescriptor = {
    id: "cursor",
    label: "Cursor",
    source: { kind: "npm", package: CURSOR_PACKAGE },
    paths: async (prefix) => {
        const entry = await declaredEsmEntry(join(prefix, "node_modules", "@cursor", "sdk"));
        return entry === undefined ? {} : { jsEntry: entry };
    },
    baked: () => packPin("cursor", /@cursor\/sdk@(\S+)/g),
    verify: async (prefix) => {
        const { jsEntry } = await cursorDescriptor.paths(prefix);
        // No declared ESM entry means no copy at all; reporting found would let a bad download throw mid-turn instead.
        return jsEntry === undefined ? "the downloaded package declares no ESM entry" : missingExports(jsEntry, ["Cursor"]);
    },
};

const DEVIN_PACKAGE = "devin";

// The native binary inside a `devin` install. The package's own bin is a Node launcher that finds this file and runs it as
// a child; spawning the binary itself saves a process per agent and lets a kill reach the program that holds the session.
// npm installs only the platform package (`devin-linux-x64`, an alias of `devin@<version>-linux-x64`) this machine runs.
export const devinBinaryUnder = (prefix: string): string => join(prefix, "node_modules", `devin-${platform()}-${arch()}`, "bin", "devin");

const devinDescriptor: EngineDescriptor = {
    id: "devin",
    label: "Devin",
    source: { kind: "npm", package: DEVIN_PACKAGE },
    command: "devin",
    paths: async (prefix) => ({ binPath: devinBinaryUnder(prefix) }),
    // The pack's pin, which only an owner's own overlay bakes; never a published image (image-packs/devin.Dockerfile).
    baked: () => packPin("devin", / devin@(\S+) /g),
    verify: async (prefix) => {
        const { binPath } = await devinDescriptor.paths(prefix);
        return binPath === undefined || !(await pathExists(binPath))
            ? "the downloaded package has no Devin binary for this machine"
            : answersVersion(binPath);
    },
};

// Meta's download host and release channel for Muse Code, as its own installer (dev.meta.ai/install.sh and the launcher
// it fetches) reads them: the channel names the newest version, a manifest per version names each platform's binary.
const MUSE_DOWNLOAD = "https://lookaside.facebook.com/lookaside/muse/download/";
export const MUSE_CHANNEL_URL = "https://api.meta.ai/muse-code/channels/muse-stable";
export const museManifestUrl = (version: string): string =>
    `${MUSE_DOWNLOAD}?channel=muse&version=${encodeURIComponent(version)}&file=manifest.json`;

// The manifest's own key for a platform (`x86_linux`, `aarch64_macos`, …), in Meta's vocabulary rather than Node's.
export const musePlatform = (os: string = platform(), cpu: string = arch()): string => {
    const machine = cpu === "x64" ? "x86" : cpu === "arm64" ? "aarch64" : cpu;
    const system = os === "darwin" ? "macos" : os === "win32" ? "windows" : os;
    return `${machine}_${system}`;
};

const museDescriptor: EngineDescriptor = {
    id: "muse",
    label: "Muse Code",
    source: { kind: "meta-release", channelUrl: MUSE_CHANNEL_URL, manifestUrl: museManifestUrl, platform: musePlatform(), binary: "muse" },
    command: "muse",
    paths: async (prefix) => ({ binPath: join(prefix, "muse") }),
    // The pack's pin, which only an owner's own overlay bakes; never a published image (image-packs/muse.Dockerfile).
    baked: () => packPin("muse", /\bversion=([0-9][^;\s]*);/g),
    verify: async (prefix) => {
        const { binPath } = await museDescriptor.paths(prefix);
        return binPath === undefined || !(await pathExists(binPath)) ? "the download has no Muse Code binary for this machine" : answersVersion(binPath);
    },
};

const OPENCODE_PACKAGE = "@opencode/cli";
// The OpenCode major the runtime in runtimes/opencode speaks. V2 changed the server API, its events, its config and its
// credential store; a 1.x copy left on the volume by an older daemon is ignored rather than spawned under a V2 client.
const OPENCODE_MAJOR = 2;

// @opencode/cli lists every platform build as an optional dependency, and npm fetches all four for the OS and CPU (glibc and
// musl, regular and baseline) at about 200 MB each. Its postinstall links the one this machine runs into
// @opencode/cli/bin, so the packages themselves are dead weight once it has run; only a prefix whose binary is in place
// is trimmed, so a failed postinstall still fails verify() rather than losing the copy it could have fallen back to.
export const pruneOpencodeBuilds = async (scope: string): Promise<void> => {
    if (!(await pathExists(join(scope, "cli", "bin", "opencode.exe")))) {
        return;
    }
    // Hoisted beside the CLI by a local install, nested under it by a global one.
    for (const dir of [scope, join(scope, "cli", "node_modules", "@opencode")]) {
        const builds = ((await readdir(dir).catch(undefinedIfMissing)) ?? []).filter((name) => name.startsWith("cli-"));
        await Promise.all(builds.map((name) => rm(join(dir, name), { recursive: true, force: true })));
    }
};

const opencodeDescriptor: EngineDescriptor = {
    id: "opencode",
    label: "OpenCode",
    source: { kind: "npm", package: OPENCODE_PACKAGE },
    command: "opencode",
    listKey: "opencode-v2",
    incompatible: (version) =>
        Number(majorOf(version)) >= OPENCODE_MAJOR ? undefined : `OpenCode ${version} predates OpenCode ${OPENCODE_MAJOR}, the version this sandbox drives`,
    paths: async (prefix) => ({ binPath: join(prefix, "node_modules", ".bin", "opencode") }),
    baked: () => packPin("opencode", /@opencode\/cli@(\S+)/g),
    afterInstall: (prefix) => pruneOpencodeBuilds(join(prefix, "node_modules", "@opencode")),
    verify: async (prefix) => {
        const { binPath } = await opencodeDescriptor.paths(prefix);
        return binPath === undefined || !(await pathExists(binPath)) ? "the downloaded package has no opencode binary" : answersVersion(binPath);
    },
};

// CLIProxyAPI's own vocabulary, not Node's or Debian's: arm is `aarch64`, x86 is `amd64`; the wrong pair 404s. Mirrors
// the mapping in image-packs/translator.Dockerfile's `case`.
export const releaseArch = (nodeArch: string = arch()): string => (nodeArch === "arm64" ? "aarch64" : nodeArch === "x64" ? "amd64" : nodeArch);

const translatorDescriptor: EngineDescriptor = {
    id: "translator",
    label: "Subscription translator",
    source: {
        kind: "github-release",
        repo: "router-for-me/CLIProxyAPI",
        arch: () => releaseArch(),
        asset: (version, build) => `CLIProxyAPI_${version}_linux_${build}.tar.gz`,
        binary: "cli-proxy-api",
    },
    command: "cli-proxy-api",
    paths: async (prefix) => ({ binPath: join(prefix, "cli-proxy-api") }),
    baked: () => packPin("translator", /version=(\S+)/g),
    verify: async (prefix) => {
        const { binPath } = await translatorDescriptor.paths(prefix);
        return binPath === undefined || !(await pathExists(binPath)) ? "the downloaded archive has no cli-proxy-api binary" : answersVersion(binPath);
    },
};

const KIMI_PACKAGE = "@moonshot-ai/kimi-code";

const kimiDescriptor: EngineDescriptor = {
    id: "kimi",
    label: "Kimi Code CLI",
    source: { kind: "npm", package: KIMI_PACKAGE },
    command: "kimi",
    // npm's link to the package's own bin, a Node script this machine's Node runs (it asks for 22.19 or newer).
    paths: async (prefix) => ({ binPath: join(prefix, "node_modules", ".bin", "kimi") }),
    // The pack's pin, which only an owner's own overlay bakes (image-packs/kimi.Dockerfile).
    baked: () => packPin("kimi", /@moonshot-ai\/kimi-code@(\S+)/g),
    verify: async (prefix) => {
        const { binPath } = await kimiDescriptor.paths(prefix);
        return binPath === undefined || !(await pathExists(binPath)) ? "the downloaded package has no kimi command" : answersVersion(binPath);
    },
};

// xAI's own words for the two architectures it builds, which are the kernel's (`uname -m`), not Node's.
export const grokArch = (nodeArch: string = arch()): string => (nodeArch === "arm64" ? "aarch64" : nodeArch === "x64" ? "x86_64" : nodeArch);

// Where xAI's installer (https://x.ai/cli/install.sh) reads the stable channel's version and each build; the same two
// addresses, so this daemon fetches exactly what the installer would.
const GROK_CDN = "https://x.ai/cli";

const grokBuildDescriptor: EngineDescriptor = {
    id: "grok-build",
    label: "Grok Build",
    source: {
        kind: "download",
        channel: `${GROK_CDN}/stable`,
        arch: () => grokArch(),
        artifact: (version, build) => `${GROK_CDN}/grok-${version}-linux-${build}.gz`,
        binary: "grok",
    },
    command: "grok",
    paths: async (prefix) => ({ binPath: join(prefix, "grok") }),
    baked: () => packPin("grok-build", /version=(\S+)/g),
    verify: async (prefix) => {
        const { binPath } = await grokBuildDescriptor.paths(prefix);
        return binPath === undefined || !(await pathExists(binPath)) ? "the download has no grok binary" : answersVersion(binPath);
    },
};

export const ENGINE_DESCRIPTORS: readonly EngineDescriptor[] = [
    claudeDescriptor,
    codexDescriptor,
    cursorDescriptor,
    devinDescriptor,
    grokBuildDescriptor,
    kimiDescriptor,
    museDescriptor,
    opencodeDescriptor,
    translatorDescriptor,
];

export const engineDescriptor = (id: EngineId): EngineDescriptor => {
    const descriptor = ENGINE_DESCRIPTORS.find((candidate) => candidate.id === id);
    if (descriptor === undefined) {
        // Unreachable while EngineId and this table agree; engine-descriptors.test.ts checks that by discovery.
        throw new Error(`no descriptor for engine ${id}`);
    }
    return descriptor;
};
