import type { ShareManifestFile } from "@intentic/sandbox-contract/schemas/share-link";
import { onBeforeUnmount, ref, type Ref } from "vue";
import type { ShareSession } from "./session";

// Opening a set of files for one view (a file, a site, a conversation and its pictures), as one progress the seal can
// trace. A view that is replaced before its files are in drops what arrives late.

export type Opening =
    | { readonly phase: `opening`; readonly done: number; readonly total: number }
    | { readonly phase: `ready`; readonly bytes: ReadonlyMap<string, Uint8Array> }
    | { readonly phase: `failed` };

// Files opened at once; the session itself fetches a large one by ranges, a few in flight.
const PARALLEL = 3;

const openAll = async (
    session: ShareSession,
    files: readonly ShareManifestFile[],
    onProgress: (done: number, total: number) => void,
): Promise<ReadonlyMap<string, Uint8Array>> => {
    const total = files.reduce((sum, file) => sum + file.size, 0);
    const doneOf = new Map<string, number>();
    const report = (): void => onProgress([...doneOf.values()].reduce((sum, n) => sum + n, 0), total);
    const out = new Map<string, Uint8Array>();
    let next = 0;
    const worker = async (): Promise<void> => {
        while (next < files.length) {
            const file = files[next]!;
            next += 1;
            const bytes = await session.file(file, (done) => {
                doneOf.set(file.path, done);
                report();
            });
            doneOf.set(file.path, file.size);
            report();
            out.set(file.path, bytes);
        }
    };
    report();
    await Promise.all(Array.from({ length: Math.min(PARALLEL, files.length) }, worker));
    return out;
};

// Which files a view needs. One that reads a file to learn it (a Markdown file's pictures) can fail at that too.
type Needed = () => readonly ShareManifestFile[] | Promise<readonly ShareManifestFile[]>;

// A view's opening state, restarted by `open` and abandoned when the view goes.
export interface ViewOpening {
    readonly state: Ref<Opening>;
    readonly open: (needed: Needed) => Promise<void>;
}

export const useOpening = (session: ShareSession): ViewOpening => {
    const state = ref<Opening>({ phase: `opening`, done: 0, total: 0 });
    let generation = 0;
    onBeforeUnmount(() => {
        generation += 1;
    });
    const open = async (needed: Needed): Promise<void> => {
        generation += 1;
        const mine = generation;
        state.value = { phase: `opening`, done: 0, total: 0 };
        try {
            const bytes = await openAll(session, await needed(), (done, total) => {
                if (mine === generation) {
                    state.value = { phase: `opening`, done, total };
                }
            });
            if (mine === generation) {
                state.value = { phase: `ready`, bytes };
            }
        } catch (error) {
            if (mine === generation) {
                state.value = { phase: `failed` };
            }
            // A fault that is not a refusal or a broken seal still reaches the console for whoever debugs it.
            console.warn(`share-viewer: a file did not open`, error);
        }
    };
    return { state, open };
};
