import { mkdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { download, type DownloadFetch, DownloadMismatch, DownloadRefused } from "@intentic/base/download";
import { errorMessage } from "@intentic/base/errors";
import { modelBytes, modelFileUrl, type PinnedModel } from "./speech-models.js";

// Where a pinned model's files are (a recognizer, the voice activity detector, the speaker model), and getting them there
// when they are not: the image's baked copy first, else the
// workspace cache, fetched once with its progress counted, resumed after an interruption, and checked against its pinned
// sha256 before it is used. A file only ever takes its final name after its digest matched, so finding all of them at
// their sizes is finding the model.

export type ModelState =
    | { readonly state: "absent" }
    | { readonly state: "downloading"; readonly received: number; readonly total: number }
    // `baked`: it came with the image, so there is nothing here to remove.
    | { readonly state: "ready"; readonly dir: string; readonly baked?: true }
    | { readonly state: "failed"; readonly error: string };

export interface ModelStoreDeps {
    // The image's baked models, one directory per model id; read-only.
    readonly bakedDir: string;
    // The workspace cache the rest are fetched into, one directory per model id.
    readonly cacheDir: string;
    readonly fetch?: DownloadFetch;
    readonly log: (message: string) => void;
    // Told whenever a model's state moves; download progress at most every PROGRESS_EVERY_MS.
    readonly onChange?: ((id: string) => void) | undefined;
}

export interface ModelStore<Model = PinnedModel> {
    // The model's state as of now, without touching the network: ready when its files are on disk.
    readonly state: (model: Model) => Promise<ModelState>;
    // Its directory, fetching it first when it is not on disk; one fetch however many ask.
    readonly ensure: (model: Model) => Promise<string>;
    // Takes it out of the cache, a fetch still running on it and what one left behind included. A baked copy stays.
    readonly remove: (model: Model) => Promise<void>;
}

const PROGRESS_EVERY_MS = 250;

export const sizeOf = (path: string): Promise<number | undefined> =>
    stat(path).then(
        (found) => (found.isFile() ? found.size : undefined),
        () => undefined,
    );

/** What one kind of model says for itself: what it is called, how big, where it would be, and how it gets there. */
export interface ModelSource<Model> {
    readonly named: (model: Model) => string;
    readonly bytes: (model: Model) => number;
    // Where it is when it is on disk whole.
    readonly locate: (model: Model) => Promise<{ readonly dir: string; readonly baked?: true } | undefined>;
    // Fetches it until `signal` lets go, telling how many of its bytes are here so far, and answers its directory.
    readonly fetch: (model: Model, received: (bytes: number) => void, signal: AbortSignal) => Promise<string>;
    // Every path of the cache it may be on, a fetch's leavings included: what removing it deletes.
    readonly cached: (model: Model) => readonly string[];
}

/** One fetch of a model at a time, its progress and its last failure known to whoever asks for its state. */
export const pinnedModelStore = <Model extends { readonly id: string }>(
    source: ModelSource<Model>,
    { log, onChange }: Pick<ModelStoreDeps, "log" | "onChange">,
): ModelStore<Model> => {
    const downloads = new Map<string, { received: number; readonly total: number; readonly done: Promise<string>; readonly stop: AbortController }>();
    const failures = new Map<string, string>();

    const fetchModel = (model: Model): Promise<string> => {
        const running = downloads.get(model.id);
        if (running !== undefined) {
            return running.done;
        }
        const entry = { received: 0, total: source.bytes(model), done: Promise.resolve(""), stop: new AbortController() };
        let toldAt = 0;
        const received = (bytes: number): void => {
            entry.received = bytes;
            if (Date.now() - toldAt >= PROGRESS_EVERY_MS) {
                toldAt = Date.now();
                onChange?.(model.id);
            }
        };
        entry.done = (async () => {
            failures.delete(model.id);
            log(`fetching ${source.named(model)} (${Math.round(entry.total / 1_048_576)} MB)`);
            const dir = await source.fetch(model, received, entry.stop.signal);
            log(`${source.named(model)} is ready`);
            return dir;
        })()
            .catch((error: Error) => {
                // One removed while it was being fetched did not fail: it was asked to go.
                if (!entry.stop.signal.aborted) {
                    failures.set(model.id, errorMessage(error));
                    log(`fetching ${source.named(model)} failed: ${errorMessage(error)}`);
                }
                throw error;
            })
            .finally(() => {
                downloads.delete(model.id);
                onChange?.(model.id);
            });
        downloads.set(model.id, entry);
        onChange?.(model.id);
        return entry.done;
    };

    return {
        state: async (model) => {
            const running = downloads.get(model.id);
            if (running !== undefined) {
                return { state: "downloading", received: running.received, total: running.total };
            }
            const found = await source.locate(model);
            if (found !== undefined) {
                return { state: "ready", ...found };
            }
            const error = failures.get(model.id);
            return error === undefined ? { state: "absent" } : { state: "failed", error };
        },
        ensure: async (model) => (await source.locate(model))?.dir ?? fetchModel(model),
        remove: async (model) => {
            const running = downloads.get(model.id);
            running?.stop.abort(new Error(`${source.named(model)} was removed`));
            // allow(silent-catch): a stopped fetch rejects by design; what matters is that it has stopped writing.
            await running?.done.catch(() => undefined);
            failures.delete(model.id);
            await Promise.all(source.cached(model).map((path) => rm(path, { recursive: true, force: true })));
            log(`${source.named(model)} was removed`);
            onChange?.(model.id);
        },
    };
};

/** A file a model is made of: what it is called to a person, who serves it, and the bytes it must turn out to be. */
export interface PinnedFile {
    readonly name: string;
    readonly host: string;
    readonly url: string;
    readonly size: number;
    readonly sha256: string;
}

/** The file an unfinished fetch of `target` is kept in, for the next one to go on from. */
export const partOf = (target: string): string => `${target}.part`;

export interface PinnedFetch {
    readonly fetch: DownloadFetch | undefined;
    readonly onProgress: (received: number) => void;
    readonly signal: AbortSignal;
}

/** One pinned file into `target`, which it takes the name of only once it is whole and the one pinned. */
export const fetchPinned = async (file: PinnedFile, target: string, { fetch: fetchFile, onProgress, signal }: PinnedFetch): Promise<void> => {
    const part = partOf(target);
    try {
        await download(file.url, part, { resume: true, expect: { size: file.size, sha256: file.sha256 }, onProgress, signal, fetch: fetchFile });
    } catch (error) {
        if (error instanceof DownloadRefused) {
            throw new Error(`${file.name}: ${file.host} answered ${error.status}`, { cause: error });
        }
        if (error instanceof DownloadMismatch) {
            throw new Error(`${file.name} arrived corrupt (${error.size} of ${file.size} bytes, sha256 ${error.digest?.slice(0, 12)}…)`, { cause: error });
        }
        throw new Error(`${file.name}: ${errorMessage(error)}`, { cause: error });
    }
    await rename(part, target);
};

// Every file present at its pinned size. The size alone is enough: a fetched file is renamed into place only after its
// digest matched, and a baked one was checked when the image was built.
const complete = async (dir: string, model: PinnedModel): Promise<boolean> => {
    const sizes = await Promise.all(model.files.map((file) => sizeOf(join(dir, file.path))));
    return sizes.every((size, index) => size === model.files[index]?.size);
};

export const createModelStore = ({ bakedDir, cacheDir, fetch: fetchFile, log, onChange }: ModelStoreDeps): ModelStore =>
    pinnedModelStore(
        {
            named: (model) => `the ${model.id} speech model`,
            bytes: modelBytes,
            locate: async (model) => {
                const baked = join(bakedDir, model.id);
                if (await complete(baked, model)) {
                    return { dir: baked, baked: true };
                }
                const dir = join(cacheDir, model.id);
                return (await complete(dir, model)) ? { dir } : undefined;
            },
            cached: (model) => [join(cacheDir, model.id)],
            fetch: async (model, received, signal) => {
                const dir = join(cacheDir, model.id);
                await mkdir(dir, { recursive: true });
                let before = 0;
                for (const file of model.files) {
                    const target = join(dir, file.path);
                    if ((await sizeOf(target)) !== file.size) {
                        const pinned = { ...file, name: file.path, host: "Hugging Face", url: modelFileUrl(model, file) };
                        await fetchPinned(pinned, target, { fetch: fetchFile, onProgress: (bytes) => received(before + bytes), signal });
                    }
                    before += file.size;
                    received(before);
                }
                return dir;
            },
        },
        { log, onChange },
    );
