import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, readlink, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { download, DownloadMismatch, DownloadRefused } from "@intentic/base/download";
import { networkCodeOf } from "@intentic/base/errors";
import type { ArchiveProblem, ArchiveQuery } from "@intentic/sandbox-contract/schemas/native-apps";
import { AppRefusal } from "../../source.js";
import { linuxCatalog } from "../linux-catalog.js";
import {
    catalogAppOf,
    curatedRefs,
    hitOf,
    type ArchiveHit,
    type ArchiveIndex,
    type ArchiveLookup,
    parseDep11,
    searchArchive,
} from "./archive.js";

/* THE DEBIAN LIST, FETCHED (2027-01-01). It is the AppStream Components file of the Debian release this image is built
   on, for this machine's processor, from the same mirror apt uses. The signed InRelease file apt already verified is
   checked again, and the gzip is kept only when its SHA256 is the one that file names. The parsed list is cached under
   /var/cache, not in the image, and loaded on the first search or install. The Apps view's poll never calls this. */

const CACHE = "/var/cache/intentic/appstream";
const LISTS = "/var/lib/apt/lists";
const SOURCES = "/etc/apt/sources.list.d";
const ARCH: Readonly<Record<string, string>> = { x64: "amd64", arm64: "arm64" };

export interface DebianMirror {
    readonly uri: string;
    readonly suite: string;
    readonly signedBy: string;
}

/** `main/dep11/Components-amd64.yml.gz` for this processor. Pure. */
export const componentsPath = (arch: string): string => `main/dep11/Components-${arch}.yml.gz`;

/** The apt lists file name of a mirror's InRelease. Pure. */
export const inReleaseName = (uri: string, suite: string): string => {
    const bare = uri.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/\/+$/, "").replaceAll("/", "_");
    return `${bare}_dists_${suite}_InRelease`;
};

/** The Debian mirror apt installs from: suite equal to this release, component main, a debian.org host. Wine and Docker are not it. Pure. */
export const debianMirror = (sources: string, codename: string): DebianMirror | undefined => {
    for (const stanza of sources.split(/\n\s*\n/)) {
        const field = (name: string): string[] =>
            stanza
                .split("\n")
                .filter((line) => line.startsWith(`${name}:`))
                .flatMap((line) => line.slice(name.length + 1).trim().split(/\s+/u))
                .filter((token) => token !== "");
        const uri = field("URIs")[0];
        const signedBy = field("Signed-By")[0];
        let host = "";
        try {
            host = uri === undefined ? "" : new URL(uri).host;
        } catch {
            host = "";
        }
        if (uri === undefined || signedBy === undefined || !field("Types").includes("deb") || !field("Suites").includes(codename) || !field("Components").includes("main")) {
            continue;
        }
        if (host !== "deb.debian.org" && host !== "ftp.debian.org" && !host.endsWith(".debian.org")) {
            continue;
        }
        return { uri: uri.replace(/\/+$/, ""), suite: codename, signedBy };
    }
    return undefined;
};

/** The SHA256 and size InRelease gives one file, from its SHA256 section only. Pure. */
export const releaseSha256 = (release: string, path: string): { readonly sha256: string; readonly size: number } | undefined => {
    const section = release.split(/^SHA256:\s*$/m)[1]?.split(/^[A-Z][A-Za-z0-9-]+:/m)[0] ?? "";
    for (const line of section.split("\n")) {
        const match = /^\s*([0-9a-f]{64})\s+(\d+)\s+(\S+)\s*$/.exec(line);
        if (match?.[3] === path && match[1] !== undefined && match[2] !== undefined) {
            return { sha256: match[1], size: Number(match[2]) };
        }
    }
    return undefined;
};

const run = (command: string, args: readonly string[]): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> =>
    new Promise((resolve) => {
        const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk: Buffer) => {
            stdout = `${stdout}${chunk.toString()}`.slice(-256_000);
        });
        child.stderr.on("data", (chunk: Buffer) => {
            stderr = `${stderr}${chunk.toString()}`.slice(-16_000);
        });
        const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
        timer.unref?.();
        child.once("error", () => {
            clearTimeout(timer);
            resolve({ code: 127, stdout, stderr });
        });
        child.once("close", (code) => {
            clearTimeout(timer);
            resolve({ code: code ?? 1, stdout, stderr });
        });
    });

/** Why a read of Debian's list stopped, so the Apps view can say which and what to do. */
export class ListProblem extends Error {
    constructor(readonly problem: ArchiveProblem) {
        super(problem);
        this.name = "ListProblem";
    }
}

const OFFLINE_CODE = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENETUNREACH", "EHOSTUNREACH", "ECONNABORTED"]);
const OFFLINE_TEXT = /fetch failed|getaddrinfo|network is unreachable|timed out/i;

const saysOffline = (error: Error): boolean => {
    const code = networkCodeOf(error);
    if (code !== undefined && OFFLINE_CODE.has(code)) {
        return true;
    }
    let at: Error | undefined = error;
    for (let depth = 0; depth < 4 && at !== undefined; depth += 1) {
        if (OFFLINE_TEXT.test(at.message)) {
            return true;
        }
        at = at.cause instanceof Error ? at.cause : undefined;
    }
    return false;
};

const asError = (cause: unknown): Error => (cause instanceof Error ? cause : new Error(String(cause)));

/** Which failure a thrown read is: the network, a signature that did not check out, or a list that could not be read. Pure. */
export const archiveProblemOf = (cause: unknown): ArchiveProblem => {
    const error = asError(cause);
    if (error instanceof ListProblem) {
        return error.problem;
    }
    if (error instanceof DownloadMismatch) {
        return "signature";
    }
    if (error instanceof DownloadRefused && (error.status === 408 || error.status >= 500)) {
        return "offline";
    }
    return saysOffline(error) ? "offline" : "unread";
};

const FAILURE = {
    offline: "Debian's list didn't answer. Check this sandbox can reach the network, then try again.",
    signature: "Debian's list failed its signature check, so it was not used. Try again later.",
    unread: "Debian's list could not be read. Try again.",
} satisfies Record<ArchiveProblem, string>;

/** The sentence an install shows when the list could not be used. Pure. */
export const archiveFailure = (problem: ArchiveProblem): string => FAILURE[problem];

const verifyRelease = async (file: string, keyring: string): Promise<void> => {
    const home = await mkdtemp(join(tmpdir(), "intentic-dep11-"));
    await chmod(home, 0o700);
    try {
        const verified = await run("gpg", ["--batch", "--homedir", home, "--no-default-keyring", "--keyring", keyring, "--trust-model", "always", "--verify", file]);
        if (verified.code !== 0) {
            throw new ListProblem("signature");
        }
    } finally {
        await rm(home, { recursive: true, force: true });
    }
};

const versionsOf = async (packages: readonly string[]): Promise<Map<string, string>> => {
    const found = new Map<string, string>();
    if (packages.length === 0) {
        return found;
    }
    const shown = await run("apt-cache", ["show", "--no-all-versions", ...packages]);
    let pkg: string | undefined;
    for (const line of shown.stdout.split("\n")) {
        if (line.startsWith("Package: ")) {
            pkg = line.slice("Package: ".length).trim();
        } else if (pkg !== undefined && line.startsWith("Version: ") && !found.has(pkg)) {
            found.set(pkg, line.slice("Version: ".length).trim());
        }
    }
    return found;
};

const readCodename = async (): Promise<string> => {
    const text = await readFile("/etc/os-release", "utf8");
    return /^VERSION_CODENAME=(.*)$/m.exec(text)?.[1]?.replaceAll('"', "") ?? "";
};

const readSources = async (): Promise<string> => {
    const names = (await readdir(SOURCES).catch(() => [])).filter((name) => name.endsWith(".sources"));
    const texts = await Promise.all(names.map(async (name) => readFile(join(SOURCES, name), "utf8").catch(() => "")));
    return texts.join("\n\n");
};

const keyringOf = async (signedBy: string): Promise<string> => {
    const linked = await readlink(signedBy).catch(() => undefined);
    if (linked === undefined) {
        return signedBy;
    }
    return isAbsolute(linked) ? linked : join(dirname(signedBy), linked);
};

interface CacheFile {
    readonly v: 1;
    readonly sha256: string;
    readonly apps: ArchiveIndex["apps"];
}

const indexOf = (apps: ArchiveIndex["apps"]): ArchiveIndex => ({
    apps,
    byId: new Map(apps.map((app) => [app.id, app])),
    catalog: apps.flatMap((app) => {
        const row = catalogAppOf(app, undefined);
        return row === undefined ? [] : [row];
    }),
});

const readCache = async (sha256: string): Promise<ArchiveIndex | undefined> => {
    const text = await readFile(join(CACHE, `${sha256}.json`), "utf8").catch(() => undefined);
    if (text === undefined) {
        return undefined;
    }
    try {
        const parsed: unknown = JSON.parse(text);
        const file = parsed as Partial<CacheFile>;
        const apps = file.apps;
        const sound = Array.isArray(apps) && apps.every((app) => typeof app?.id === "string" && typeof app.pkg === "string" && typeof app.name?.C === "string" && typeof app.summary?.C === "string" && typeof app.desktop === "string");
        if (file.v !== 1 || file.sha256 !== sha256 || !sound || apps === undefined) {
            return undefined;
        }
        return indexOf(apps);
    } catch {
        return undefined;
    }
};

const writeCache = async (sha256: string, apps: ArchiveIndex["apps"]): Promise<void> => {
    await mkdir(CACHE, { recursive: true });
    const dest = join(CACHE, `${sha256}.json`);
    const temp = `${dest}.part`;
    const body: CacheFile = { v: 1, sha256, apps };
    await writeFile(temp, JSON.stringify(body));
    await rename(temp, dest);
};

let memory: { readonly sha256: string; readonly index: ArchiveIndex } | undefined;
let pending: Promise<ArchiveIndex> | undefined;

const buildIndex = async (): Promise<ArchiveIndex> => {
    const codename = await readCodename();
    const mirror = debianMirror(await readSources(), codename);
    if (mirror === undefined || codename === "") {
        throw new ListProblem("unread");
    }
    const arch = ARCH[process.arch] ?? process.arch;
    const path = componentsPath(arch);
    const releaseFile = join(LISTS, inReleaseName(mirror.uri, mirror.suite));
    await verifyRelease(releaseFile, await keyringOf(mirror.signedBy));
    const expected = releaseSha256(await readFile(releaseFile, "utf8"), path);
    if (expected === undefined) {
        throw new ListProblem("unread");
    }
    if (memory?.sha256 === expected.sha256) {
        return memory.index;
    }
    const cached = await readCache(expected.sha256);
    if (cached !== undefined) {
        memory = { sha256: expected.sha256, index: cached };
        return cached;
    }
    const gzip = join(CACHE, `${expected.sha256}.yml.gz`);
    await mkdir(CACHE, { recursive: true });
    await download(`${mirror.uri}/dists/${mirror.suite}/${path}`, gzip, { expect: { sha256: expected.sha256, size: expected.size } });
    const bytes = await readFile(gzip);
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== expected.sha256 || bytes.length !== expected.size) {
        await rm(gzip, { force: true });
        throw new ListProblem("signature");
    }
    const { index } = parseDep11(gunzipSync(bytes).toString("utf8"), curatedRefs(linuxCatalog()));
    await rm(gzip, { force: true });
    await writeCache(expected.sha256, index.apps);
    memory = { sha256: expected.sha256, index };
    return index;
};

const loadIndex = (): Promise<ArchiveIndex> => {
    if (memory !== undefined) {
        return Promise.resolve(memory.index);
    }
    pending ??= buildIndex().finally(() => {
        pending = undefined;
    });
    return pending;
};

const hitsOf = async (apps: readonly ArchiveIndex["apps"][number][], lang: string | undefined): Promise<ArchiveHit[]> => {
    const versions = await versionsOf(apps.map((app) => app.pkg)).catch(() => new Map<string, string>());
    return apps.flatMap((app) => {
        const hit = hitOf(app, versions.get(app.pkg), lang);
        return hit === undefined ? [] : [hit];
    });
};

/** The Debian list this sandbox searches. One for the daemon. */
export const liveArchive = (): ArchiveLookup => ({
    resident: () => memory?.index.catalog ?? [],
    search: async (input: ArchiveQuery) => {
        try {
            const index = await loadIndex();
            if (input.id !== undefined) {
                const app = index.byId.get(input.id);
                return { hits: app === undefined ? [] : await hitsOf([app], input.lang) };
            }
            return { hits: await hitsOf(searchArchive(index, input.q ?? "", input.lang), input.lang) };
        } catch (error) {
            if (error instanceof AppRefusal) {
                throw error;
            }
            return { hits: [], problem: archiveProblemOf(error) };
        }
    },
    resolve: async (id) => {
        try {
            const app = (await loadIndex()).byId.get(id);
            return app === undefined ? undefined : catalogAppOf(app, undefined);
        } catch (error) {
            if (error instanceof AppRefusal) {
                throw error;
            }
            throw new AppRefusal("failed", archiveFailure(archiveProblemOf(error)));
        }
    },
});
