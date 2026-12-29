// WHICH ENGINE INTENTIC BROWSER SHOULD BE ON, and a sandbox's browser with it. Chrome's extended channel stays on one major
// version for eight weeks at a time and gets every security fix, so it is what we follow (engine.json). CEF keeps a branch
// per Chromium build number; its newest commit is what we build, on the Chromium that Chrome serves rather than the one CEF
// last tested.
//
// Node's builtins and no imports from the workspace: the build's machine runs this file with nothing installed.
import { createHash } from "node:crypto";
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const PACKAGE = join(import.meta.dirname, "..");
const VERSION = /^\d+\.\d+\.(\d+)\.\d+$/;
// CEF writes the Chromium it was tested with into a Python dictionary.
const CEF_CHROMIUM = /'chromium_checkout':\s*'refs\/tags\/([\d.]+)'/;

export interface Release {
    readonly version: string;
    readonly fraction: number;
}

export interface Target {
    readonly chromium: string;
    readonly cefBranch: string;
    readonly cefCommit: string;
    // The Chromium CEF's branch is on. Behind `chromium` while CEF has not taken Chrome's newest fixes yet.
    readonly cefChromium: string;
    readonly gnDefines: string;
    // Chromium's version and a hash of everything else that decides what the build is.
    readonly name: string;
}

const versionOrder = (a: string, b: string): number => a.localeCompare(b, "en", { numeric: true });

// The version most people on the channel are served. A release on its way out is listed at a small fraction first, and
// the next major version sits at 0 for weeks.
export const servedVersion = (releases: readonly Release[]): string => {
    const [first] = releases.filter(({ fraction }) => fraction > 0).toSorted((a, b) => b.fraction - a.fraction || versionOrder(b.version, a.version));
    if (first === undefined) {
        throw new Error("Chrome's version list names no version it serves");
    }
    return first.version;
};

const cefBranchOf = (chromium: string): string => {
    const branch = VERSION.exec(chromium)?.[1];
    if (branch === undefined) {
        throw new Error(`not a Chromium version: ${chromium}`);
    }
    return branch;
};

const cefChromiumOf = (compatibility: string): string => {
    const version = CEF_CHROMIUM.exec(compatibility)?.[1];
    if (version === undefined) {
        throw new Error("CEF's CHROMIUM_BUILD_COMPATIBILITY.txt names no Chromium version");
    }
    return version;
};

const GN_DEFINES = [
    "is_official_build=true",
    // VP9, AV1 and Opus, which nobody is paid for, and AAC-LC, the part of AAC that Fedora ships after its lawyers looked. A
    // decoder of H.264 takes a licence for each copy that goes out, so it is Cisco's, which each computer fetches
    // (openh264.json). What makes both so is patches/0003: these two alone would build Chrome's own decoders in.
    "proprietary_codecs=true",
    "ffmpeg_branding=Chrome",
    // What makes H.264, for calls and recordings, and H.265 by the graphics chip.
    "media_use_openh264=false",
    "enable_hevc_parser_and_hw_decoder=false",
    // The media library as a file of its own, which its licence (LGPL) wants replaceable.
    "is_component_ffmpeg=true",
    "use_sysroot=true",
    "is_cfi=false",
    "use_siso=false",
    "symbol_level=0",
    // How it is compiled and not what: through ccache, which is told every header a file read (ccache.conf).
    "cc_wrapper=ccache",
    "system_headers_in_deps=true",
].join(" ");

export const resolveTarget = (chromium: string, cefCommit: string, compatibility: string, recipe: readonly string[]): Target => {
    const hash = createHash("sha256");
    for (const part of [cefCommit, GN_DEFINES, ...recipe]) {
        hash.update(part).update("\0");
    }
    return {
        chromium,
        cefBranch: cefBranchOf(chromium),
        cefCommit,
        cefChromium: cefChromiumOf(compatibility),
        gnDefines: GN_DEFINES,
        name: `browser-engine-${chromium}-${hash.digest("hex").slice(0, 8)}-linux64`,
    };
};

// The browser a sandbox has is the same Chromium without CEF, and all else that decides what it is stands in chrome.sh. An
// archive for each kind of computer goes by this name.
export const chromeName = (chromium: string, recipe: string): string =>
    `chrome-${chromium}-${createHash("sha256").update(recipe).digest("hex").slice(0, 8)}`;

const read = async (url: string): Promise<Response> => {
    const token = process.env["GH_TOKEN"];
    const authorization: Record<string, string> =
        token !== undefined && url.startsWith("https://api.github.com/") ? { authorization: `Bearer ${token}` } : {};
    const response = await fetch(url, { headers: authorization, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) {
        throw new Error(`${url} answered ${response.status}`);
    }
    return response;
};

// The files a change to which is a different build.
const readRecipe = (): string[] => {
    const patches = readdirSync(join(PACKAGE, "patches")).toSorted();
    const files = ["scripts/build.sh", "scripts/engine.sh", "openh264.json", "openh264.txt", ...patches.map((name) => join("patches", name))];
    return files.map((file) => readFileSync(join(PACKAGE, file), "utf8"));
};

// What to build today, as Chrome's version list and CEF's repository have it.
export const findTarget = async (): Promise<Target> => {
    const { channel } = JSON.parse(readFileSync(join(PACKAGE, "engine.json"), "utf8")) as { channel: string };
    // Windows, because Chrome for Linux has no extended channel. The version is the same source for both.
    const history = `https://versionhistory.googleapis.com/v1/chrome/platforms/win64/channels/${channel}/versions/all/releases?filter=endtime=none`;
    const { releases } = (await (await read(history)).json()) as { releases: Release[] };
    const chromium = servedVersion(releases);
    const { sha } = (await (await read(`https://api.github.com/repos/chromiumembedded/cef/commits/${cefBranchOf(chromium)}`)).json()) as {
        sha: string;
    };
    const compatibility = await (await read(`https://raw.githubusercontent.com/chromiumembedded/cef/${sha}/CHROMIUM_BUILD_COMPATIBILITY.txt`)).text();
    return resolveTarget(chromium, sha, compatibility, readRecipe());
};

const main = async (): Promise<void> => {
    const target = await findTarget();
    const chrome = chromeName(target.chromium, readFileSync(join(import.meta.dirname, "chrome.sh"), "utf8"));

    const lines = Object.entries({ ...target, chrome }).map(([key, value]) => `${key}=${value}`);
    console.log(lines.join("\n"));
    const output = process.env["GITHUB_OUTPUT"];
    if (output !== undefined) {
        appendFileSync(output, `${lines.join("\n")}\n`);
    }
};

if (import.meta.main) {
    await main();
}
