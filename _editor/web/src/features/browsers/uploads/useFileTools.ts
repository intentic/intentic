import type { BrowserFileChooser } from "@intentic/sandbox-contract/schemas/browser-tools";
import { errorMessage } from "@intentic/base/errors";
import { type NoticeModel, noticeOf } from "@intentic/ui/async";
import { computed, type Ref } from "vue";
import { type OperationReport, useOperations } from "../../../workbench/operations/operations";
import type { WindowToolsSeams } from "../windowTools";

// The person's own files for a page: picked for the page's file chooser (FileChooserCard.vue), or dropped on it from
// the desktop (useDropFiles.ts). Either way each goes up to the daemon first, under an id of its own, and the page is
// then handed the ids.

// One file on its way up, as the card lists it.
export interface Sending {
    readonly name: string;
    readonly size: number;
    readonly sent: number;
}

export const filesOf = (list: Iterable<File> | null | undefined): File[] => (list === null || list === undefined ? [] : [...list]);

// Each hand-over is a run in the operations ledger, under the window it goes to, rather than refs of the view that
// started it. LiveBrowser is drawn again whenever the Browsers panel moves (popped into its own window, docked back, a
// phone leaving the browsers route and coming back), and an upload of a large file outlives that: a view drawn again
// must find its progress, and its file card must find the page's ask already being answered, or it opens the person's
// picker a second time and a second set of files goes up for the same ask. A chooser's run is keyed by its id, so the
// ledger also refuses a second answer while the first is still going. Keyed by window, so switching from one window to
// another never draws the first one's progress, or its failure, over the second one's ask. The ledger is this tab's: a
// view popped into a window of its own is another page, with a ledger of its own.
const scopeOf = (window: string | undefined): string => `browsers/files/${window ?? ``}`;
const chooserSub = (chooser: BrowserFileChooser): string => `chooser/${chooser.id}`;

export const useFileTools = (seams: WindowToolsSeams, window: Ref<string | undefined>, asked: Ref<BrowserFileChooser | undefined>) => {
    const runs = useOperations<void, NoticeModel, readonly Sending[]>(() => scopeOf(window.value));
    // What is going up to this window now, from whichever view started it.
    const sending = computed(() => runs.all.value.flatMap((run) => (run.state === `running` ? (run.progress ?? []) : [])));
    // The newest hand-over's failure, until another one starts or the window's views all close.
    const error = computed(() => runs.all.value.at(-1)?.failure?.title);

    // Sends each file up, saying its progress through the run as it goes; answers their ids, in order.
    const send = async (files: readonly File[], report: OperationReport<readonly Sending[]>): Promise<string[]> => {
        report.progress(files.map((file): Sending => ({ name: file.name, size: file.size, sent: 0 })));
        const ids: string[] = [];
        for (const [index, file] of files.entries()) {
            const id = seams.uploadId();
            await seams.upload(file, id, (sent) => report.progress((rows = []) => rows.map((row, at) => (at === index ? { ...row, sent } : row))));
            ids.push(id);
        }
        return ids;
    };

    // Runs one hand-over to the window on screen as its run under `sub`: the files go up, then `deliver` hands the page
    // their ids. Its failure is said on the card. Nothing happens where a run under `sub` is already going. Quiet: the
    // page taking the files is the answer, and a failure waits on the card for the next view of the window. `what` is
    // never on screen (quiet, and no hub row lists a window's files), so it is the files' own names.
    const handing = async (sub: string, files: readonly File[], deliver: (uploads: string[]) => Promise<void>): Promise<void> => {
        await runs.run(sub, {
            what: files.map((file) => file.name).join(`, `),
            failed: (caught) => noticeOf(errorMessage(caught)),
            quiet: true,
            task: async (report) => deliver(await send(files, report)),
        });
    };

    // Several files only where the page takes several; none is the picker closed, which the page hears as a cancel.
    const answer = async (chooser: BrowserFileChooser, files: readonly File[]): Promise<void> => {
        const name = window.value;
        if (name === undefined) {
            return;
        }
        await handing(chooserSub(chooser), chooser.multiple ? files : files.slice(0, 1), async (uploads) => {
            await seams.browser.answerFileChooser({ name, chooser: chooser.id, uploads });
        });
    };

    return {
        chooser: computed(() => asked.value),
        sending,
        error,
        handing,
        // Whether this window's ask has been answered, or is being, from any view of it in this tab: the card opens the
        // picker by itself only for an ask nobody has touched yet.
        begun: (chooser: BrowserFileChooser): boolean => runs.at(chooserSub(chooser)) !== undefined,
        pick: (chooser: BrowserFileChooser, list: Iterable<File> | null) => answer(chooser, filesOf(list)),
        cancel: (chooser: BrowserFileChooser) => answer(chooser, []),
    };
};

export type FileTools = ReturnType<typeof useFileTools>;
