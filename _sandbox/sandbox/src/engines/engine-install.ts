import { execFile } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createGunzip } from "node:zlib";
import { promisify } from "node:util";
import { SingleFlight } from "@intentic/base/async";
import { download, DownloadMismatch, type ExpectedFile } from "@intentic/base/download";
import { errorMessage } from "@intentic/base/errors";
import type { EngineId } from "@intentic/sandbox-contract/schemas/engines";
import { recordedSha256 } from "./engine-channel.js";
import { engineDescriptor, type EngineDescriptor, type EngineSource } from "./engine-descriptors.js";
import { activateVersion, collectGarbage, engineDir, engineVersionDir, installedVersions, quarantineVersion } from "./engine-store.js";
import { engineBinary, forgetEngineResolution } from "./engine-resolve.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { z } from "zod";

// Gets a version onto the volume and refuses to serve it until verified; downloading is npm's job (or a release's, or a
// vendor CDN's), this file only asks whether the version still works with this daemon. Installs to a temp prefix and renames into `versions/<version>`
// only when complete and verified: nothing is upgraded in place.

const execFileAsync = promisify(execFile);

// Long enough for a large download plus npm's own retries; too short looks broken on the first try.
const INSTALL_TIMEOUT_MS = 15 * 60_000;
const MAX_BUFFER = 8 * 1024 * 1024;
const MANIFEST_TIMEOUT_MS = 30_000;

export type EngineInstallOutcome =
    | { readonly ok: true; readonly version: string; readonly reused: boolean }
    // `quarantined` separates a bad version (standing refusal) from a failed download (worth retrying).
    | { readonly ok: false; readonly version: string; readonly reason: string; readonly quarantined: boolean };

const npmInstall = async (packageName: string, version: string, prefix: string): Promise<void> => {
    await execFileAsync(
        "npm",
        [
            "install",
            "--prefix",
            prefix,
            "--no-save",
            "--no-package-lock",
            // Neither matters for a single pinned install; both cost a network round trip on the fast path.
            "--no-audit",
            "--no-fund",
            `${packageName}@${version}`,
        ],
        { timeout: INSTALL_TIMEOUT_MS, maxBuffer: MAX_BUFFER },
    );
};

type SourceOf<Kind extends EngineSource["kind"]> = Extract<EngineSource, { kind: Kind }>;

// The one file an engine not on npm is published as.
interface EngineBuild {
    readonly url: string;
    readonly expect: ExpectedFile;
    // Why bytes that are not the ones expected are refused, as the card says it.
    readonly refusal: (arrived: DownloadMismatch) => string;
    // The engine out of the downloaded file, into the prefix.
    readonly unpack: (file: string, prefix: string) => Promise<void>;
}

// A build the hash of which this repository recorded beside its version (engine-channel.ts `recordedSha256`): the
// download is refused unless it matches, before anything reads a byte of it. GitHub's own per-asset digest would not
// do: an asset uploaded again gets a new one, so only a hash recorded here when the version was blessed says the bytes
// are the ones blessed. No recorded hash means a version nobody blessed with one: a `latest` or `pinned` channel naming
// its own, which is installed unchecked. The engines check holds every blessed version to a hash for each build.
const recordedBuild = async (descriptor: EngineDescriptor, version: string, url: string, unpack: EngineBuild["unpack"]): Promise<EngineBuild> => {
    const sha256 = await recordedSha256(descriptor.id, version);
    return {
        url,
        expect: { sha256 },
        refusal: ({ digest }) =>
            `${url.split("/").at(-1)} does not match the sha256 recorded for ${descriptor.id} ${version} in engines.json ` +
            `(expected ${sha256}, downloaded ${digest}); refused, and the current copy keeps serving`,
        unpack,
    };
};

// Translator only, a release archive: unpacked, and reduced to just the named binary; the archive's configs and docs
// would otherwise sit in the store forever.
const releaseBuild = (descriptor: EngineDescriptor, { repo, arch, asset, binary }: SourceOf<"github-release">, version: string): Promise<EngineBuild> => {
    const name = asset(version, arch());
    return recordedBuild(descriptor, version, `https://github.com/${repo}/releases/download/v${version}/${name}`, async (archive, prefix) => {
        const unpacked = join(prefix, ".unpack");
        await mkdir(unpacked, { recursive: true });
        // Never as the archive's recorded owners: the daemon runs as root, and a release tarball's uid means nothing here.
        await execFileAsync("tar", ["-xzf", archive, "--no-same-owner", "-C", unpacked], { timeout: INSTALL_TIMEOUT_MS, maxBuffer: MAX_BUFFER });
        const found = await findFile(unpacked, binary);
        if (found === undefined) {
            throw new Error(`${name} contains no ${binary}`);
        }
        await rename(found, join(prefix, binary));
        await chmod(join(prefix, binary), 0o755);
        await rm(unpacked, { recursive: true, force: true });
    });
};

// An engine published as one gzipped binary (Grok Build).
const gzippedBuild = (descriptor: EngineDescriptor, { arch, artifact, binary }: SourceOf<"download">, version: string): Promise<EngineBuild> =>
    recordedBuild(descriptor, version, artifact(version, arch()), async (packed, prefix) => {
        await pipeline(createReadStream(packed), createGunzip(), createWriteStream(join(prefix, binary)));
        await chmod(join(prefix, binary), 0o755);
    });

// One platform's binary as Meta's per-version manifest lists it; anything else in the document is ignored.
const MetaArtifactSchema = z.object({ url: z.url(), checksum: z.string().regex(/^[0-9a-f]{64}$/), size: z.number().int().positive() });
const MetaManifestSchema = z.object({
    version: z.string(),
    checksum_algorithm: z.literal("sha256"),
    artifacts: z.record(z.string(), z.unknown()),
});

// Muse Code's binary, the way Meta's own launcher fetches it: the version's manifest names this platform's file with its
// sha256 and size.
const metaBuild = async (descriptor: EngineDescriptor, { manifestUrl, platform, binary }: SourceOf<"meta-release">, version: string): Promise<EngineBuild> => {
    const manifestAt = manifestUrl(version);
    const answer = await fetch(manifestAt, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(MANIFEST_TIMEOUT_MS) });
    if (!answer.ok) {
        throw new Error(`${manifestAt} answered ${answer.status}`);
    }
    const manifest = MetaManifestSchema.safeParse(await answer.json());
    if (!manifest.success || manifest.data.version !== version) {
        throw new Error(`Meta's manifest for ${descriptor.id} ${version} is not one this daemon can read`);
    }
    const artifact = MetaArtifactSchema.safeParse(manifest.data.artifacts[platform]);
    if (!artifact.success) {
        throw new Error(`${descriptor.id} ${version} has no build for ${platform}`);
    }
    return {
        url: artifact.data.url,
        expect: { size: artifact.data.size, sha256: artifact.data.checksum },
        refusal: () => `${descriptor.id} ${version} download does not match the checksum Meta published for it`,
        unpack: async (file, prefix) => {
            await rename(file, join(prefix, binary));
            await chmod(join(prefix, binary), 0o755);
        },
    };
};

// The build downloaded to `part` and unpacked into the prefix. A download that breaks off leaves its part, which this
// version's next install goes on from; one that arrived is gone after this, whatever unpacking made of it.
const installBuild = async (build: EngineBuild, part: string, prefix: string): Promise<void> => {
    try {
        await download(build.url, part, { resume: true, expect: build.expect });
    } catch (error) {
        // Thrown like a failed download (stage() removes the prefix and quarantines nothing): the bytes upstream serves
        // are what is wrong, and a re-recorded hash or a newer blessing reaches the fleet within the hour, where a
        // standing refusal would outlive both.
        throw error instanceof DownloadMismatch ? new Error(build.refusal(error), { cause: error }) : error;
    }
    try {
        await build.unpack(part, prefix);
    } finally {
        await rm(part, { force: true });
    }
};

const findFile = async (dir: string, name: string): Promise<string | undefined> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
        const path = join(dir, entry.name);
        if (entry.isFile() && entry.name === name) {
            return path;
        }
        if (entry.isDirectory()) {
            const nested = await findFile(path, name);
            if (nested !== undefined) {
                return nested;
            }
        }
    }
    return undefined;
};

// One install per engine at a time; concurrent callers share the answer, and failures clear so Retry retries.
const installing = new SingleFlight<EngineId, EngineInstallOutcome>();

export const isEngineInstalling = (id: EngineId): boolean => installing.joined(id) !== undefined;

// Puts a version on the volume and makes it the one turns use, or says why not. Order is download, verify, move the
// pointer; every failure path leaves the previous version (usually the image's copy) serving turns.
export const installEngine = (id: EngineId, version: string): Promise<EngineInstallOutcome> => {
    const inFlight = installing.joined(id);
    if (inFlight !== undefined) {
        return inFlight;
    }
    const run = installing.run(id, () => installOnce(id, version));
    publishRuntimeChange("engines");
    // Published once the run has left `installing`, so a reader of the change sees the install over.
    return run.finally(() => publishRuntimeChange("engines"));
};

const installOnce = async (id: EngineId, version: string): Promise<EngineInstallOutcome> => {
    const descriptor = engineDescriptor(id);
    // Not quarantined: the version is fine, this daemon is the wrong one for it, and a later build may drive it.
    const refusal = descriptor.incompatible?.(version);
    if (refusal !== undefined) {
        return { ok: false, version, reason: refusal, quarantined: false };
    }
    const target = engineVersionDir(id, version);
    const reused = (await installedVersions(id)).includes(version);
    if (!reused) {
        const staged = await stage(descriptor, version);
        if (!staged.ok) {
            return staged;
        }
        await mkdir(join(engineDir(id), "versions"), { recursive: true });
        await rename(staged.prefix, target).catch(async (error: unknown) => {
            await rm(staged.prefix, { recursive: true, force: true });
            throw error;
        });
    }
    // Verified even when already installed: "on disk" and "works" differ after an arch or libc change.
    const problem = await descriptor.verify(target);
    if (problem !== undefined) {
        await quarantineVersion(id, version, problem, new Date().toISOString());
        await rm(target, { recursive: true, force: true });
        forgetEngineResolution(id);
        return { ok: false, version, reason: problem, quarantined: true };
    }
    await activateVersion(id, version);
    forgetEngineResolution(id);
    // After the pointer moves, never before: a GC that ran first would be deleting the copy still serving turns.
    await collectGarbage(id);
    return { ok: true, version, reused };
};

/** The version into `prefix`, by way of `part` for an engine published as one file. */
const fetchInto = async (descriptor: EngineDescriptor, version: string, prefix: string, part: string): Promise<void> => {
    const { source } = descriptor;
    switch (source.kind) {
        case "npm":
            return npmInstall(source.package, version, prefix);
        case "github-release":
            return installBuild(await releaseBuild(descriptor, source, version), part, prefix);
        case "download":
            return installBuild(await gzippedBuild(descriptor, source, version), part, prefix);
        case "meta-release":
            return installBuild(await metaBuild(descriptor, source, version), part, prefix);
    }
};

// Downloads into a temp prefix on the store's own filesystem, so the later rename cannot cross a device. Returns the
// staged prefix; the caller owns moving or removing it.
const stage = async (
    descriptor: EngineDescriptor,
    version: string,
): Promise<{ ok: true; prefix: string } | { ok: false; version: string; reason: string; quarantined: false }> => {
    const staging = join(engineDir(descriptor.id), ".staging");
    const partName = `${descriptor.id}-${version}.part`;
    // Emptied first, but for the part of this version's own download, which this install goes on from: this engine has no
    // other install under way (`installing`), so what is here is what a daemon that stopped mid-install left, or a
    // download of a version nobody asks for any more, and nothing else removes it from the volume.
    // allow(silent-catch): no staging folder yet is nothing left over, and any other failure to read it is the same to an install.
    const left = await readdir(staging).catch(() => []);
    // allow(silent-catch): a leftover that cannot be removed costs its space, and must not cost the install.
    await Promise.all(left.filter((name) => name !== partName).map((name) => rm(join(staging, name), { recursive: true, force: true }).catch(() => undefined)));
    await mkdir(staging, { recursive: true }).catch(() => undefined);
    const prefix = await mkdtemp(join(staging, `${version}-`)).catch(() => mkdtemp(join(tmpdir(), `engine-${descriptor.id}-`)));
    try {
        await fetchInto(descriptor, version, prefix, join(dirname(prefix), partName));
        await descriptor.afterInstall?.(prefix);
        return { ok: true, prefix };
    } catch (error) {
        await rm(prefix, { recursive: true, force: true });
        // Not quarantined: a 404, timeout or full disk says nothing about the version, and a download unlike its recorded
        // hash is cured by the list (the hash recorded again, a newer version blessed), which a standing refusal would
        // outlive; retry freely next time.
        return { ok: false, version, reason: errorMessage(error), quarantined: false };
    }
};

// A runtime's program, its blessed version installed first where neither the store nor the image has one. `name` is what
// a refusal calls it. A second caller joins the install under way, and a failed one is tried again by the next.
export const ensureEngineBinary = async (id: EngineId, name: string): Promise<string> => {
    const present = await engineBinary(id);
    if (present !== undefined) {
        return present;
    }
    const version = await engineDescriptor(id).baked();
    if (version === undefined) {
        throw new Error(`The feature pack of ${name} does not name exactly one version.`);
    }
    const outcome = await installEngine(id, version);
    if (!outcome.ok) {
        throw new Error(`${name} could not be installed: ${outcome.reason}`);
    }
    const installed = await engineBinary(id);
    if (installed === undefined) {
        throw new Error(`${name} installed, but its binary could not be found.`);
    }
    return installed;
};
