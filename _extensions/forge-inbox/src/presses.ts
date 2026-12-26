import { type Disposable, type OperationRun, operationKey } from "@intentic/extension-api";
import type { NoticeModel } from "@intentic/extension-ui";
import { host } from "./host";
import { t } from "./i18n.js";
import { type FixRequest, type Item, type ItemAction, refOf, routes, type ScannersRequest, type ScannersVerb, type WriteRequest } from "./wire";

// A WRITE ON THE FORGE (merge, close, comment, reopen) IS A RUN OF THE WINDOW'S LEDGER (`api.operations`), not the page's.
// Held in the page, pressing Merge and leaving the inbox, or cancelling its dialog while it loaded, lost GitHub's answer:
// a refusal (the head moved, a check failed) landed in a notice nobody would draw again, and since the backend reads the
// forges only every few minutes, the row came back offering Merge as if nothing had been tried. As a run, keyed by item
// and verb, a row reads whether its write is under way, a refusal waits on the inbox until it has been seen there, and
// one that ends with no inbox open is said as a receipt.

export type WriteVerb = Exclude<ItemAction, `fix`>;

const PRESSES = `forge`;
// A write's value is the sentence it went with ("Merged #12."), said on the inbox, or as the receipt when none is open.
const PRESS = operationKey<string>()((item: string, verb: WriteVerb) => `${PRESSES}/${encodeURIComponent(item)}/${verb}`);
const SCANNERS = operationKey<string>()((verb: ScannersVerb) => `${PRESSES}/scanners/${verb}`);

/** A POST to the extension's own backend, as every press makes it. */
export const post = <T>(path: string, body: FixRequest | WriteRequest | ScannersRequest | undefined): Promise<T> =>
    host().backend.json<T>(path, { method: `POST`, headers: { "content-type": `application/json` }, body: JSON.stringify(body ?? {}) });

// What a write carries: a merge is held to the head the reader saw; a comment, or a close, its words where it has any.
const requestOf = (item: Item, verb: WriteVerb, body: string): WriteRequest => {
    if (verb === `merge` && item.pull !== undefined) {
        return { sha: item.pull.headSha };
    }
    const words = body.trim();
    return words === `` ? {} : { body: words };
};

/**
 * Writes `verb` on `item` with `body`'s words, then runs `settle` (the inbox's re-read of the snapshot and its badge),
 * whether it went or not. A second press of the same write on the same item while it runs, here or in another window,
 * sends nothing.
 */
export const pressWrite = async (item: Item, verb: WriteVerb, body: string, settle: () => Promise<void>): Promise<void> => {
    const ref = refOf(item);
    await host().operations.start(PRESS(item.id, verb), {
        what: t(`press.${verb}.what`, { ref }),
        tag: item.id,
        failed: t(`press.${verb}.failed`, { ref }),
        done: (said) => said,
        task: async () => {
            try {
                await post<{ readonly ok: true }>(routes.item(item.id, verb), requestOf(item, verb, body));
            } finally {
                void settle();
            }
            return t(`press.${verb}.done`, { ref });
        },
    });
};

/** Switches GitHub's dependency alerts on for `repos`, or leaves them off and never asks again (scanners.ts). */
export const pressScanners = async (verb: ScannersVerb, repos: readonly string[], settle: () => Promise<void>): Promise<void> => {
    await host().operations.start(SCANNERS(verb), {
        what: t(`scanners.${verb}.what`),
        tag: PRESSES,
        failed: t(`scanners.${verb}.failed`),
        done: (said) => said,
        task: async () => {
            try {
                await post<{ readonly ok: true }>(routes.scanners(verb), { repos: [...repos] });
            } finally {
                void settle();
            }
            return t(`scanners.${verb}.done`, { count: repos.length }, repos.length);
        },
    });
};

/** The item a write is under way on, if any; reactive. */
export const pressingItem = (): string | undefined => host().operations.under(PRESSES).find((run) => run.state === `running`)?.tag;

const noticeOf = (run: OperationRun<string>): NoticeModel =>
    run.state === `failed`
        ? { tone: `danger`, title: run.failure?.title ?? ``, detail: run.failure?.detail, key: run.key }
        : { tone: `success`, title: run.value ?? ``, key: run.key };

/** What the writes came to, for the inbox to say: every refusal not yet seen through, and the newest that went. */
export const pressNotices = (): readonly NoticeModel[] => {
    const ended = host()
        .operations.under<string>(PRESSES)
        .filter((run) => run.state !== `running`)
        .toSorted((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
    const went = ended.find((run) => run.state === `done`);
    return [...ended.filter((run) => run.state === `failed`), ...(went === undefined ? [] : [went])].map(noticeOf);
};

/** The inbox's watch over every write, for as long as it is open: what ends meanwhile is seen there, not as a receipt. */
export const watchPresses = (): Disposable => host().operations.watch(PRESSES);
