import { createHash, type Hash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { basename, dirname, join } from "node:path";
import { SingleFlight } from "@intentic/base/async";
import { undefinedIfMissing, errorMessage } from "@intentic/base/errors";
import { localWeights } from "@intentic/sandbox-contract/models/endpoints/local-decision-models";
import { type Capability, LOCAL_MODEL_INSTANT, LOCAL_MODEL_WINDOW_DEFAULT, LocalModelConfigSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import type { LocalModelPrefetch } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import { opt } from "../opt.js";
import { type LocalModelSource, localModelSource, localModelWeightsPath } from "./local-model.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";

// The weights cache: fetching a GGUF into it, resuming an interrupted fetch, and reporting what is in flight. Lives
// with the endpoint rather than with the capability handler that started this, because a download is about a file in a
// shared cache, not about one card's lifecycle — and because the connect view's prefetch writes here before any card
// exists. One direction of dependency falls out of that: capabilities reach into endpoints, never the reverse.

export const weightsGb = (bytes: number): string => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

// Deterministic, not a fresh name per attempt: this file is the resume point the next attempt looks for.
const stagedPath = (destination: string): string => `${destination}.part`;

export const fileSize = async (path: string): Promise<number> =>
    stat(path).then(
        (info) => info.size,
        () => 0,
    );

export const weightsReady = async (path: string): Promise<boolean> =>
    stat(path).then(
        () => true,
        () => false,
    );

// A pinned file's verified digest, recorded beside the cache rather than in it so the weights list shows only weights.
// Bound to the file's size and mtime as well as its name: a same-named file from a custom URL, or a curated file
// deleted and fetched again, must not inherit a verdict about other bytes.
const digestRecordPath = (destination: string): string => join(dirname(dirname(destination)), "model-digests", `${basename(destination)}.sha256`);

const digestRecord = (sha256: string, info: { readonly size: number; readonly mtimeMs: number }): string =>
    `${sha256} ${info.size} ${Math.round(info.mtimeMs)}\n`;

const recordVerified = async (destination: string, sha256: string): Promise<void> => {
    const info = await stat(destination);
    await mkdir(dirname(digestRecordPath(destination)), { recursive: true });
    await writeFile(digestRecordPath(destination), digestRecord(sha256, info));
};

/** Whether these weights are known to be the pinned bytes without reading them: always when nothing is pinned. */
export const weightsTrusted = async (source: LocalModelSource, destination: string): Promise<boolean> => {
    if (source.sha256 === undefined) {
        return true;
    }
    const [record, info] = await Promise.all([
        readFile(digestRecordPath(destination), "utf8").catch(undefinedIfMissing),
        stat(destination).catch(undefinedIfMissing),
    ]);
    return info !== undefined && record === digestRecord(source.sha256, info);
};

const hashOf = async (path: string): Promise<Hash> => {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) {
        hash.update(chunk as Buffer);
    }
    return hash;
};

// Bytes that do not hash to the pinned digest are not these weights, whatever the name says: the file goes and is
// never served.
const mismatch = async (path: string, source: LocalModelSource): Promise<Error> => {
    await rm(path, { force: true });
    return new Error(
        `${source.file} did not match the checksum published for it, so it was deleted rather than served; press Update to download it again.`,
    );
};

// Keyed by destination like the fetches: two cards starting on one file read it once.
const verifications = new SingleFlight<string, void>();

/**
 * Holds weights already on disk to the pinned digest before a start: free for a file this cache verified, one full read
 * for a file fetched before pinning. A mismatch deletes the file and throws.
 */
export const verifyWeights = (source: LocalModelSource, destination: string): Promise<void> =>
    verifications.run(destination, async () => {
        const expected = source.sha256;
        if (expected === undefined || (await weightsTrusted(source, destination))) {
            return;
        }
        if ((await hashOf(destination)).digest("hex") !== expected) {
            throw await mismatch(destination, source);
        }
        await recordVerified(destination, expected);
    });

// The one door into the cache: a pinned file is renamed into place only once what arrived hashes to its digest.
const settle = async (staged: string, destination: string, source: LocalModelSource, hash: Hash | undefined): Promise<void> => {
    if (source.sha256 !== undefined && hash?.digest("hex") !== source.sha256) {
        throw await mismatch(staged, source);
    }
    await rename(staged, destination);
    if (source.sha256 !== undefined) {
        await recordVerified(destination, source.sha256);
    }
};

// Both keyed by destination path, not by whoever asked: two cards naming the same model, and the prefetch that ran
// before either existed, are one transfer.
const downloads = new Map<string, { received: number; total: number }>();
const fetches = new Map<string, { readonly promise: Promise<void>; readonly abort: AbortController }>();

/** Bytes moved so far for this destination, or nothing when no transfer is open on it. */
export const weightsProgress = (destination: string): { received: number; total: number } | undefined => downloads.get(destination);

/** Whether a transfer is open on this destination, progress or not: between the call and the first chunk there is one. */
export const weightsFetching = (destination: string): boolean => fetches.has(destination);

/** Stops the transfer on this destination, leaving the part file so the next attempt resumes from it. */
export const abortWeights = (destination: string): void => {
    fetches.get(destination)?.abort.abort();
};

interface OpenedStream {
    readonly body: ReadableStream<Uint8Array>;
    readonly total: number;
    readonly appending: boolean;
}

// A Hugging Face file through hub's downloadFile, which slices its own blob for a resume. Imported here, on the first
// download, never at boot: hub's Xet code allocates a 5 MB block buffer as it loads, which a daemon that never fetches
// weights held for its life (2026-11-18, a heap snapshot of the daemon).
const openHubStream = async (repo: string, path: string, source: LocalModelSource, from: number, signal: AbortSignal): Promise<OpenedStream> => {
    const { downloadFile } = await import("@huggingface/hub");
    const blob = await downloadFile({
        repo,
        path,
        // A curated pick's commit, never the moving `main`; a path typed by hand has none and takes the default branch.
        ...opt("revision", source.revision),
        // bun-types' `fetch` carries `preconnect`, which a request wrapper has no use for.
        fetch: ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => fetch(input, { ...init, signal })) as typeof fetch,
    });
    if (blob === null) {
        const at = source.revision === undefined ? "" : ` at ${source.revision.slice(0, 12)}`;
        throw new Error(`${repo} has no ${path}${at}, check the model path on the card.`);
    }
    const resuming = from > 0 && from < blob.size;
    return {
        // SAFETY: hub's Blob streams bytes; the DOM and Node typings name the same web ReadableStream differently.
        body: (resuming ? blob.slice(from) : blob).stream() as unknown as ReadableStream<Uint8Array>,
        total: blob.size,
        appending: resuming,
    };
};

// Both sources answer a range (hub's blob slices itself; a custom URL sends a Range header); a server that ignores it
// answers 200 with the whole file, and `appending: false` says truncate rather than double-write.
const openStream = async (source: LocalModelSource, from: number, signal: AbortSignal): Promise<OpenedStream> => {
    if (source.repo !== undefined && source.path !== undefined) {
        return openHubStream(source.repo, source.path, source, from, signal);
    }
    const response = await fetch(source.url ?? "", { signal, ...(from > 0 ? { headers: { range: `bytes=${from}-` } } : {}) });
    if (!response.ok || response.body === null) {
        throw new Error(`the model URL answered ${response.status}, check it serves a GGUF file.`);
    }
    // A 206 with no length leaves total 0, never `from`: equal-to-disk would wrongly mark a half file complete.
    const length = Number(response.headers.get("content-length") ?? 0);
    const appending = response.status === 206;
    return { body: response.body, total: length > 0 ? (appending ? from + length : length) : 0, appending };
};

// Streamed to disk, renamed into place whole, so readiness is a stat. A full-size part finished but didn't rename; a
// larger one isn't this file and is discarded; anything else resumes. A pinned file is hashed as it streams, so the
// check costs no second read of gigabytes; a resumed one feeds the part already on disk through the hash first.
const downloadWeights = async (source: LocalModelSource, destination: string, signal: AbortSignal): Promise<void> => {
    await mkdir(dirname(destination), { recursive: true });
    const staged = stagedPath(destination);
    // Read once, shared by the range request and the arithmetic below; one download per destination stays safe.
    const have = await fileSize(staged);
    const stream = await openStream(source, have, signal);
    if (stream.total > 0 && have > stream.total) {
        await rm(staged, { force: true });
        throw new Error(`the part file for ${source.file} is larger than the model, discarded it; press Update to download again.`);
    }
    if (stream.total > 0 && have === stream.total) {
        // allow(silent-catch): The staged file is already complete; closing the redundant response cannot invalidate its bytes.
        await stream.body.cancel().catch(() => undefined);
        await settle(staged, destination, source, source.sha256 === undefined ? undefined : await hashOf(staged));
        return;
    }
    const hash = source.sha256 === undefined ? undefined : stream.appending ? await hashOf(staged) : createHash("sha256");
    const file = createWriteStream(staged, stream.appending ? { flags: "a" } : {});
    const reader = stream.body.getReader();
    let received = stream.appending ? have : 0;
    downloads.set(destination, { received, total: stream.total });
    try {
        for (;;) {
            const chunk = await reader.read();
            if (chunk.done) {
                break;
            }
            received += chunk.value.byteLength;
            downloads.set(destination, { received, total: stream.total });
            // Folded to one frame a second by the feed: what moves the lane's bar, which used to ask every 1.5 s.
            publishRuntimeChange("local-models");
            hash?.update(chunk.value);
            if (!file.write(chunk.value)) {
                await once(file, "drain");
            }
        }
        file.end();
        await once(file, "close");
        await settle(staged, destination, source, hash);
    } catch (error) {
        file.destroy();
        throw error;
    } finally {
        downloads.delete(destination);
        publishRuntimeChange("local-models");
    }
};

/** One download per destination, however many cards — or a prefetch nobody asked for — are waiting on it. */
export const ensureWeights = (source: LocalModelSource, destination: string): Promise<void> => {
    const running = fetches.get(destination);
    if (running !== undefined) {
        return running.promise;
    }
    const abort = new AbortController();
    const promise = downloadWeights(source, destination, abort.signal).finally(() => {
        fetches.delete(destination);
    });
    fetches.set(destination, { promise, abort });
    return promise;
};

// Weights fetched before anybody has asked for them, so the connect view's local lane can be taken up without a
// download in front of it. Same destination path and same `.part` resume point the handler uses, so adding the card
// afterwards finds the file or joins the transfer rather than starting a second one.
const INSTANT_SOURCE = localModelSource({ model: LOCAL_MODEL_INSTANT.id, context: LOCAL_MODEL_WINDOW_DEFAULT });
// A prefetch nobody is streaming has no error frame to throw; this is where its failure waits to be read.
let prefetchFailure: string | undefined;

// Whether a card already names these weights: the stop must not cancel a download that card is waiting on.
const instantInUse = (capabilities: readonly Capability[]): boolean =>
    capabilities.some((capability) => capability.kind === "localmodel" && capability.config.model === LOCAL_MODEL_INSTANT.id);

export const localModelPrefetchStatus = async (root: string): Promise<LocalModelPrefetch> => {
    if (INSTANT_SOURCE === undefined) {
        // Unreachable for a curated row, and a loud answer rather than a silent idle if one is ever mistyped.
        return { model: LOCAL_MODEL_INSTANT.id, state: "failed", receivedBytes: 0, totalBytes: 0, detail: "not a Hugging Face path" };
    }
    const destination = localModelWeightsPath(root, INSTANT_SOURCE);
    const inFlight = weightsProgress(destination);
    if (inFlight !== undefined) {
        return { model: LOCAL_MODEL_INSTANT.id, state: "downloading", receivedBytes: inFlight.received, totalBytes: inFlight.total };
    }
    if (await weightsReady(destination)) {
        const size = await fileSize(destination);
        return { model: LOCAL_MODEL_INSTANT.id, state: "held", receivedBytes: size, totalBytes: size };
    }
    // Between the call and the first chunk there is a transfer with no progress yet; idle would read as "never started".
    if (weightsFetching(destination)) {
        return { model: LOCAL_MODEL_INSTANT.id, state: "downloading", receivedBytes: 0, totalBytes: 0 };
    }
    if (prefetchFailure !== undefined) {
        return { model: LOCAL_MODEL_INSTANT.id, state: "failed", receivedBytes: 0, totalBytes: 0, detail: prefetchFailure };
    }
    return { model: LOCAL_MODEL_INSTANT.id, state: "idle", receivedBytes: 0, totalBytes: 0 };
};

export const localModelPrefetch = async (
    root: string,
    action: "start" | "stop",
    capabilities: readonly Capability[],
): Promise<LocalModelPrefetch> => {
    if (INSTANT_SOURCE === undefined) {
        return localModelPrefetchStatus(root);
    }
    const destination = localModelWeightsPath(root, INSTANT_SOURCE);
    if (action === "stop") {
        // The part file stays either way: a later start resumes from where this one stopped.
        if (!instantInUse(capabilities)) {
            abortWeights(destination);
        }
        return localModelPrefetchStatus(root);
    }
    if (!(await weightsReady(destination))) {
        prefetchFailure = undefined;
        // Not awaited: the whole point is that the reader carries on while it runs. ensureWeights dedupes by
        // destination, so pressing start twice joins one transfer.
        void ensureWeights(INSTANT_SOURCE, destination).catch((error: unknown) => {
            prefetchFailure = errorMessage(error);
        });
    }
    return localModelPrefetchStatus(root);
};

/** Why a delete was refused: a model the cache has no file for, or weights a connection still runs on. */
export type WeightsDeleteRefusal = "unknown-model" | "in-use";

// Takes one curated model's weights out of the cache: the file, the part a stopped transfer left, and the digest record
// beside them. A transfer still running on them is stopped first and waited out, so its last chunk cannot write the part
// file back after it was deleted. Refused while an entry runs on those weights, keyed on the resolved file as removing
// an entry is: the server would lose its file from under it.
export const deleteLocalModelWeights = async (
    root: string,
    model: string,
    capabilities: readonly Capability[],
): Promise<WeightsDeleteRefusal | undefined> => {
    // Curated picks only: their file names are this codebase's, never a path somebody typed.
    const source = localWeights(model) === undefined ? undefined : localModelSource({ model, context: LOCAL_MODEL_WINDOW_DEFAULT });
    if (source === undefined) {
        return "unknown-model";
    }
    const destination = localModelWeightsPath(root, source);
    const inUse = capabilities.some((capability) => {
        if (capability.kind !== "localmodel") {
            return false;
        }
        const config = LocalModelConfigSchema.safeParse(capability.config);
        const used = config.success ? localModelSource(config.data) : undefined;
        return used !== undefined && localModelWeightsPath(root, used) === destination;
    });
    if (inUse) {
        return "in-use";
    }
    const running = fetches.get(destination);
    if (running !== undefined) {
        running.abort.abort();
        // allow(silent-catch): An aborted transfer rejects by design; what matters is that it has stopped writing.
        await running.promise.catch(() => undefined);
    }
    await Promise.all([destination, stagedPath(destination), digestRecordPath(destination)].map((path) => rm(path, { force: true })));
    if (model === LOCAL_MODEL_INSTANT.id) {
        prefetchFailure = undefined;
    }
    return undefined;
};
