import { errorMessage } from "@intentic/base/errors";
import type { SendJob, SendTarget } from "@intentic/sandbox-contract/schemas/sends";
import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef, shallowReactive } from "vue";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { SandboxHttpError } from "../../client/sandbox/sandboxHttpError";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { page, type PageLink } from "../../lib/routes/links";
import { uuid } from "../../lib/uuid";
import { useNotifications } from "../../workbench/notifications/notifications";
import { followSend, sentPercent, stopJob } from "./sendJobs";
import { samePlace, type SendPlace } from "./sendPlaces";
import { type SendToItem, sendToAsk } from "./sendToAsk";

// THE SENDS THIS WINDOW STARTED (2026-12-28). The sandbox the files are in carries them (`sends` in the contract), so a
// send here is its place, what it was asked with and the job as last heard: the panel draws it in its row while it is
// open, and one that ends with the panel away says so on a receipt, with the way to the file.

export interface Sending {
    readonly items: readonly SendToItem[];
    readonly place: SendPlace;
    readonly text: string;
    /** The sandbox that carries it. */
    readonly at: string;
    readonly state: `sending` | `sent` | `failed`;
    /** 0 to 100, once the sandbox knows how much there is. */
    readonly percent: number | undefined;
    readonly job: string | undefined;
    readonly error: string | undefined;
    /** Where it is now, once it is there. */
    readonly there: { readonly sandbox: string; readonly page: PageLink } | undefined;
}

type Go = (there: NonNullable<Sending[`there`]>) => void;

/** Whether the sandbox on screen can carry files anywhere: one from before 2026-12-28 cannot. */
export const canSendTo: ComputedRef<boolean> = computed(() => supportsRoute(`sends.start`));

const DOWNLOADS = `downloads`;

let count = 0;
// every send of this window that is under way, or whose end the panel still shows
const sendings = shallowReactive(new Map<number, Sending>());

const same = (left: readonly SendToItem[], right: readonly SendToItem[]): boolean =>
    left === right || JSON.stringify(left.map(({ source }) => source)) === JSON.stringify(right.map(({ source }) => source));

/** The last send of these files to that place, going or ended while its panel was open. */
export const sendingTo = (items: readonly SendToItem[], place: SendPlace): Sending | undefined =>
    [...sendings.values()].findLast((sending) => samePlace(sending.place, place) && same(sending.items, items));

/** Drops the ended ones, whose rows offer the place anew. */
export const forgetEnded = (): void => {
    for (const [key, { state }] of sendings) {
        if (state !== `sending`) {
            sendings.delete(key);
        }
    }
};

export const whatIsSent = (items: readonly SendToItem[]): string =>
    items.length === 1 ? (items[0]?.name ?? ``) : t(`sendTo.files`, { count: items.length }, items.length);

const placeName = (place: SendPlace): string => (place.kind === `here` ? t(`sendTo.downloads`) : place.name);

const thereOf = (place: SendPlace, at: string, job: SendJob): Sending[`there`] => {
    if (place.kind === `contact`) {
        return { sandbox: at, page: page.messages(place.id) };
    }
    const [only, ...more] = job.paths ?? [];
    return { sandbox: place.kind === `sandbox` ? place.id : at, page: page.workspace(more.length === 0 && only !== undefined ? only : DOWNLOADS) };
};

const change = (key: number, to: Partial<Sending>): void => {
    const was = sendings.get(key);
    if (was !== undefined) {
        sendings.set(key, { ...was, ...to });
    }
};

const receipt = (key: number, go: Go): void => {
    const sending = sendings.get(key);
    // Its own panel is still up, and its row says it.
    if (sending === undefined || sendToAsk.value?.items === sending.items) {
        return;
    }
    sendings.delete(key);
    const { items, place, text, there, error } = sending;
    const says = { what: whatIsSent(items), name: placeName(place) };
    const { queue } = useNotifications();
    if (sending.state === `failed`) {
        queue({
            tone: `problem`,
            title: t(`sendTo.failed`, says, items.length),
            ...(error === undefined ? {} : { detail: error }),
            actions: [{ label: t(`ui.action.tryAgain`), run: () => void startSend(items, place, { text, go }) }],
        });
        return;
    }
    queue({
        tone: `done`,
        title: place.kind === `contact` ? t(`sendTo.onItsWay`, says, items.length) : t(`sendTo.arrived`, says, items.length),
        ...(there === undefined ? {} : { actions: [{ label: t(`sendTo.openThere`), run: () => go(there) }] }),
    });
};

const follow = async (key: number, at: string, id: string, go: Go): Promise<void> => {
    const job = await followSend(at, id, (now) => change(key, { percent: sentPercent(now) }));
    const sending = sendings.get(key);
    if (sending === undefined) {
        return;
    }
    if (job?.state === `stopped`) {
        sendings.delete(key);
        return;
    }
    if (job?.state === `sent`) {
        change(key, { state: `sent`, percent: 100, there: thereOf(sending.place, at, job) });
    } else {
        change(key, { state: `failed`, error: job === undefined ? t(`sendTo.restarted`) : job.error });
    }
    receipt(key, go);
};

const NO_SUCH_ROUTE = new Set([404, 405]);

// The other sandbox's own pass for each file, asked as the person there: it lets this sandbox put exactly those files in
// its Downloads, and nothing else.
const toSandbox = async (place: Extract<SendPlace, { readonly kind: `sandbox` }>, files: number): Promise<SendTarget> => {
    const url = useSandbox().sandboxes.value.find(({ id }) => id === place.id)?.daemonUrl;
    if (url === undefined || url === null || url === ``) {
        throw new Error(t(`sendTo.unreachable`, { name: place.name }));
    }
    const passes = await Promise.all(
        Array.from({ length: files }, async () => {
            const upload = uuid();
            try {
                const { pass } = await sandboxRpc.peers.passDownload({ upload }, { context: { at: place.id } });
                return { upload, pass };
            } catch (error) {
                if (error instanceof SandboxHttpError) {
                    throw NO_SUCH_ROUTE.has(error.status) ? new Error(t(`sendTo.tooOld`, { name: place.name })) : error;
                }
                throw new Error(t(`sendTo.unreachable`, { name: place.name }), { cause: error });
            }
        }),
    );
    return { kind: `sandbox`, url, passes };
};

const targetOf = async (items: readonly SendToItem[], place: SendPlace, text: string): Promise<SendTarget> => {
    switch (place.kind) {
        case `here`:
            return { kind: `here` };
        case `contact`:
            return { kind: `contact`, contact: place.id, text };
        default:
            return toSandbox(place, items.length);
    }
};

interface StartOptions {
    /** What a contact reads with the files. */
    readonly text?: string;
    /** Takes the reader to where the files went, from a receipt. */
    readonly go: Go;
}

/** Sends `items` to `place`; one already on its way there is left to it. Never throws: how it went is on the `Sending`. */
export const startSend = async (items: readonly SendToItem[], place: SendPlace, { text = ``, go }: StartOptions): Promise<void> => {
    const at = activeSandboxId.value;
    if (at === undefined || sendingTo(items, place)?.state === `sending`) {
        return;
    }
    for (const [key, sending] of sendings) {
        if (samePlace(sending.place, place) && same(sending.items, items)) {
            sendings.delete(key);
        }
    }
    count += 1;
    const key = count;
    sendings.set(key, { items, place, text, at, state: `sending`, percent: undefined, job: undefined, error: undefined, there: undefined });
    try {
        const { id } = await sandboxRpc.sends.start(
            { sources: items.map(({ source }) => source), to: await targetOf(items, place, text) },
            { context: { at } },
        );
        change(key, { job: id });
        void follow(key, at, id, go);
    } catch (error) {
        change(key, { state: `failed`, error: errorMessage(error) });
        receipt(key, go);
    }
};

/** Stops one under way; what has not landed is dropped. */
export const stopSend = async ({ job, at }: Sending): Promise<void> => {
    if (job !== undefined) {
        await stopJob(at, job);
    }
};
