import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DownloadFetch } from "@intentic/base/download";
import { forkedExec } from "@intentic/base/git";
import { fetchPinned, type ModelStore, partOf, pinnedModelStore, sizeOf } from "../model-store.js";
import { type LocalVoiceModel, voiceModelUrl } from "./voice-models.js";

// Where a voice model is, and getting it there when it is not: an image's baked copy first, else the workspace cache,
// fetched once as its release archive with its progress counted, resumed after an interruption, checked against its
// pinned sha256, and unpacked. A model directory only ever takes its final name after its archive matched and unpacked
// whole, with a `.complete` mark written last, so finding the mark is finding the model.

export interface VoiceModelStoreDeps {
    // Baked models, one directory per model id; read-only, and absent on every image today.
    readonly bakedDir?: string;
    // The workspace cache the rest are fetched into, one directory per model id.
    readonly cacheDir: string;
    readonly fetch?: DownloadFetch;
    // Unpacks a verified archive into an empty directory; `tar -xjf` unless a test hands it another.
    readonly unpack?: (archive: string, into: string) => Promise<void>;
    readonly log: (message: string) => void;
    // Told whenever a model's state moves; download progress now and then (model-store.ts).
    readonly onChange?: (model: string) => void;
}

export type VoiceModelStore = ModelStore<LocalVoiceModel>;

const COMPLETE = ".complete";

// The base image carries bzip2 (Dockerfile's toolbox line), which is all tar needs for the release's archives.
const tarUnpack = async (archive: string, into: string): Promise<void> => {
    // Kokoro's 350 MB unpacks in well under a minute even on a busy box; past ten, tar is stuck rather than slow.
    await forkedExec("tar", ["-xjf", archive, "-C", into], { maxBuffer: 4 * 1024 * 1024, timeout: 10 * 60_000 });
};

export const createVoiceModelStore = ({ bakedDir, cacheDir, fetch: fetchFile, unpack = tarUnpack, log, onChange }: VoiceModelStoreDeps): VoiceModelStore => {
    const archiveOf = (model: LocalVoiceModel): string => join(cacheDir, `${model.id}.tar.bz2`);
    const stagingOf = (model: LocalVoiceModel): string => join(cacheDir, `.${model.id}.unpacking`);
    const isWhole = async (dir: string): Promise<boolean> => (await sizeOf(join(dir, COMPLETE))) !== undefined;

    // Unpacked beside its final place and renamed in whole, so a half-unpacked model is never found.
    const install = async (model: LocalVoiceModel, archive: string): Promise<string> => {
        const staging = stagingOf(model);
        const dir = join(cacheDir, model.id);
        await rm(staging, { recursive: true, force: true });
        await mkdir(staging, { recursive: true });
        try {
            await unpack(archive, staging);
            // The release's archives hold one directory named after themselves; take whatever single one is there.
            const entries = await readdir(staging, { withFileTypes: true });
            const top = entries.length === 1 && entries[0]!.isDirectory() ? join(staging, entries[0]!.name) : staging;
            await writeFile(join(top, "NOTICE"), `${model.attribution}\n${voiceModelUrl(model)}\n`);
            await writeFile(join(top, COMPLETE), `${model.sha256}\n`);
            await rm(dir, { recursive: true, force: true });
            await rename(top, dir);
        } finally {
            await rm(staging, { recursive: true, force: true });
            await rm(archive, { force: true });
        }
        return dir;
    };

    return pinnedModelStore(
        {
            named: (model) => `the voice model ${model.id}`,
            bytes: (model) => model.bytes,
            locate: async (model) => {
                const baked = bakedDir === undefined ? undefined : join(bakedDir, model.id);
                if (baked !== undefined && (await isWhole(baked))) {
                    return { dir: baked, baked: true };
                }
                const dir = join(cacheDir, model.id);
                return (await isWhole(dir)) ? { dir } : undefined;
            },
            cached: (model) => [join(cacheDir, model.id), archiveOf(model), partOf(archiveOf(model)), stagingOf(model)],
            fetch: async (model, received, signal) => {
                const archive = archiveOf(model);
                const pinned = { name: model.id, host: "the release", url: voiceModelUrl(model), size: model.bytes, sha256: model.sha256 };
                await fetchPinned(pinned, archive, { fetch: fetchFile, onProgress: received, signal });
                signal.throwIfAborted();
                return await install(model, archive);
            },
        },
        { log, onChange },
    );
};
