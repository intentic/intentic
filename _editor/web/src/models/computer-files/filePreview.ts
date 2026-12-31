import { useLatest } from "@intentic/ui/async";
import { extensionOf, formatOf } from "@intentic/ui/file-format";
import { type MaybeRefOrGetter, onScopeDispose, shallowRef, toValue, watch } from "vue";
import { readFailure } from "../../client/sandbox/useDaemonRoutes";
import { type RegisteredViewer, renderViewerForExtension } from "../../workbench/views/viewerRegistry";
import { setOut, wordsIn } from "../contacts/rich/messageFiles";
import { resolveFile } from "../workspace/tree/fileType";
import type { PickedComputerFile } from "./computerFiles";
import { computerFileAddress, readComputerFile, readComputerFileStart } from "./computerFileBytes";

// A COMPUTER'S FILE LOOKED AT WHERE IT WAS FOUND: drawn by the viewer Files draws it with, or read as words. Every byte
// crosses the owner's own line first, so what is read whole is bounded and a text is read only as far as anyone looks.

/** A viewer that reads the whole file is handed one no larger than this. */
export const PREVIEW_WHOLE_BYTES = 64 * 1024 * 1024;
/** How far into a text the preview reads. */
const PREVIEW_TEXT_BYTES = 512 * 1024;

export type PreviewPlan =
    | { readonly kind: `viewer`; readonly viewer: RegisteredViewer }
    /** Read as words: a table's cells, markdown as prose, anything else as its lines. */
    | { readonly kind: `table` | `prose` | `text` }
    /** Nothing in it, too much to bring here for a look, or nothing here that draws it. */
    | { readonly kind: `empty` | `large` | `bytes` };

export const previewPlan = ({ name, size }: Pick<PickedComputerFile, `name` | `size`>): PreviewPlan => {
    if (size === 0) {
        return { kind: `empty` };
    }
    const viewer = renderViewerForExtension(extensionOf(name));
    if (viewer !== undefined) {
        return viewer.fetch !== `url` && size > PREVIEW_WHOLE_BYTES ? { kind: `large` } : { kind: `viewer`, viewer };
    }
    if (formatOf(name).reads === `table`) {
        return { kind: `table` };
    }
    const { mode } = resolveFile(name, size);
    return { kind: mode === `markdown` ? `prose` : mode === `code` ? `text` : `bytes` };
};

/** What a viewer is handed: its one content prop. */
export type ViewerContent = { readonly blob: Blob } | { readonly text: string } | { readonly src: string };

export type PreviewState =
    | { readonly state: `reading`; readonly loaded: number }
    | { readonly state: `drawn`; readonly content: ViewerContent }
    | { readonly state: `words`; readonly text: string; readonly cut: boolean }
    /** Bytes after all, by a name that promised words. */
    | { readonly state: `bytes` }
    | { readonly state: `failed`; readonly words: string };

// A text cut at a byte count ends mid-line, so the piece of a line at its end is left out.
const atLine = (text: string): string => text.slice(0, text.lastIndexOf(`\n`) + 1) || text;

const read = async (
    file: PickedComputerFile,
    plan: PreviewPlan,
    onProgress: (loaded: number) => void,
    signal: AbortSignal,
): Promise<PreviewState> => {
    if (plan.kind === `viewer`) {
        if (plan.viewer.fetch === `url`) {
            return { state: `drawn`, content: { src: await computerFileAddress(file) } };
        }
        const blob = await readComputerFile(file, onProgress, signal);
        return { state: `drawn`, content: plan.viewer.fetch === `text` ? { text: await blob.text() } : { blob } };
    }
    const text = await wordsIn(await readComputerFileStart(file, PREVIEW_TEXT_BYTES, signal));
    if (text === undefined) {
        return { state: `bytes` };
    }
    const cut = file.size > PREVIEW_TEXT_BYTES;
    return { state: `words`, text: cut ? atLine(text) : setOut(file.name, text), cut };
};

/** The file on screen, read as its plan says; the read before it let go as the next one opens. */
export const useFilePreview = (file: MaybeRefOrGetter<PickedComputerFile | undefined>, plan: MaybeRefOrGetter<PreviewPlan | undefined>) => {
    const shown = shallowRef<PreviewState>({ state: `reading`, loaded: 0 });
    const latest = useLatest();
    let reading: AbortController | undefined;
    const open = async (): Promise<void> => {
        reading?.abort();
        const isLatest = latest();
        const now = toValue(file);
        const planned = toValue(plan);
        shown.value = { state: `reading`, loaded: 0 };
        if (now === undefined || planned === undefined || planned.kind === `empty` || planned.kind === `large` || planned.kind === `bytes`) {
            return;
        }
        reading = new AbortController();
        const show = (state: PreviewState): void => {
            if (isLatest()) {
                shown.value = state;
            }
        };
        try {
            show(await read(now, planned, (loaded) => show({ state: `reading`, loaded }), reading.signal));
        } catch (error) {
            show({ state: `failed`, words: readFailure(error) });
        }
    };
    watch([() => toValue(file)?.computer, () => toValue(file)?.path, () => toValue(plan)?.kind], () => void open(), { immediate: true });
    onScopeDispose(() => reading?.abort());
    return { shown, again: () => void open() };
};
