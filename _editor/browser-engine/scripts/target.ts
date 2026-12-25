// WHICH ENGINE INTENTIC BROWSER SHOULD BE ON. Chrome's extended channel stays on one major version for eight weeks at a
// time and gets every security fix, so it is what we follow (engine.json). CEF keeps a branch per Chromium build number;
// its newest commit is what we build, on the Chromium that Chrome serves rather than the one CEF last tested.
//
// Node's builtins and no imports from the workspace: the build's machine runs this file with nothing installed.
import { createHash } from "node:crypto";
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const PACKAGE = join(import.meta.dirname, "..");
const VERSION = /^\d+\.\d+\.(\d+)\.\d+$/;
// CEF writes the Chromium it was tested with into a Python dictionary.
const CEF_CHROMIUM = /'chromium_checkout':\s*'refs\/tags\/([\d.]+)'/;

// What a build of the engine carries for H.264 and AAC, which are licensed. "none": no decoder of ours, so a video plays
// where the computer's hardware or an FFmpeg library the user has can decode it. "built-in": Chrome's own decoders.
export type Decoders = "none" | "built-in";

export interface Policy {
    readonly channel: string;
    readonly decoders: Decoders;
}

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

export const cefBranchOf = (chromium: string): string => {
    const branch = VERSION.exec(chromium)?.[1];
    if (branch === undefined) {
        throw new Error(`not a Chromium version: ${chromium}`);
    }
    return branch;
};

export const cefChromiumOf = (compatibility: string): string => {
    const version = CEF_CHROMIUM.exec(compatibility)?.[1];
    if (version === undefined) {
        throw new Error("CEF's CHROMIUM_BUILD_COMPATIBILITY.txt names no Chromium version");
    }
    return version;
};

export const gnDefines = (decoders: Decoders): string =>
    [
        "is_official_build=true",
        "proprietary_codecs=true",
        `ffmpeg_branding=${decoders === "none" ? "Chromium" : "Chrome"}`,
        // The media library as a file of its own, which a computer's own build of it can stand in for.
        "is_component_ffmpeg=true",
        "use_sysroot=true",
        "is_cfi=false",
        "use_siso=false",
        "symbol_level=0",
    ].join(" ");

export const resolveTarget = (chromium: string, cefCommit: string, compatibility: string, policy: Policy, recipe: readonly string[]): Target => {
    const defines = gnDefines(policy.decoders);
    const hash = createHash("sha256");
    for (const part of [cefCommit, defines, ...recipe]) {
        hash.update(part).update("\0");
    }
    return {
        chromium,
        cefBranch: cefBranchOf(chromium),
        cefCommit,
        cefChromium: cefChromiumOf(compatibility),
        gnDefines: defines,
        // Whoever takes one tells by its name whether it plays the licensed formats (newest.sh).
        name: `browser-engine-${chromium}-${hash.digest("hex").slice(0, 8)}${policy.decoders === "none" ? "" : "-h264"}-linux64`,
    };
};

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

const readPolicy = (): Policy => {
    const policy = JSON.parse(readFileSync(join(PACKAGE, "engine.json"), "utf8")) as Policy;
    if (policy.decoders !== "none" && policy.decoders !== "built-in") {
        throw new Error(`engine.json: decoders is "none" or "built-in", not ${JSON.stringify(policy.decoders)}`);
    }
    return policy;
};

// The files a change to which is a different build.
const readRecipe = (): string[] => {
    const patches = readdirSync(join(PACKAGE, "patches")).toSorted();
    return [join(import.meta.dirname, "build.sh"), ...patches.map((name) => join(PACKAGE, "patches", name))].map((file) =>
        readFileSync(file, "utf8"),
    );
};

const main = async (): Promise<void> => {
    const policy = readPolicy();
    // Windows, because Chrome for Linux has no extended channel. The version is the same source for both.
    const history = `https://versionhistory.googleapis.com/v1/chrome/platforms/win64/channels/${policy.channel}/versions/all/releases?filter=endtime=none`;
    const { releases } = (await (await read(history)).json()) as { releases: Release[] };
    const chromium = servedVersion(releases);
    const { sha } = (await (await read(`https://api.github.com/repos/chromiumembedded/cef/commits/${cefBranchOf(chromium)}`)).json()) as {
        sha: string;
    };
    const compatibility = await (await read(`https://raw.githubusercontent.com/chromiumembedded/cef/${sha}/CHROMIUM_BUILD_COMPATIBILITY.txt`)).text();
    const target = resolveTarget(chromium, sha, compatibility, policy, readRecipe());

    const lines = Object.entries(target).map(([key, value]) => `${key}=${value}`);
    console.log(lines.join("\n"));
    const output = process.env["GITHUB_OUTPUT"];
    if (output !== undefined) {
        appendFileSync(output, `${lines.join("\n")}\n`);
    }
};

if (import.meta.main) {
    await main();
}
