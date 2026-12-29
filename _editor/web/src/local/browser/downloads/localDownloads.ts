import { formatBytes, timeAgo } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import type { LocalBrowserDownload, LocalBrowserListed, LocalBrowserSandbox } from "../../../app/environments/localHost";
import type { Arriving } from "../../../models/downloads/arriving";

// How this computer's downloads read, in the words the sandbox's browser has for its own.

export const arrivingOf = ({ state, received, total }: LocalBrowserDownload): Arriving => ({
    state: state === `going` ? `progress` : state === `stopped` ? `canceled` : state,
    receivedBytes: received,
    ...(total === undefined ? {} : { totalBytes: total }),
});

/** How much of it is here, in percent; undefined where its site did not say how large it is. */
export const percentOf = ({ received, total }: LocalBrowserDownload): number | undefined =>
    total === undefined || total === 0 ? undefined : Math.min(100, (received / total) * 100);

const stands = ({ state, gone, received, total, at }: LocalBrowserDownload, now: number): string => {
    const sizes = { received: formatBytes(received), total: formatBytes(total ?? 0) };
    switch (state) {
        case `going`:
            return total === undefined ? t(`browsers.tools.receivedSoFar`, sizes) : t(`browsers.tools.receivedOf`, sizes);
        case `done`:
            return gone ? t(`local.browser.downloads.gone`) : `${sizes.received} · ${timeAgo(at, { now })}`;
        case `stopped`:
            return t(`browsers.tools.stopped`);
        case `failed`:
            return t(`browsers.tools.failed`);
    }
};

/** The folder it was filed in, of the workspace of the sandbox this computer came with; its own top is "". */
export const folderOf = ({ filed }: LocalBrowserDownload): string | undefined =>
    filed === undefined ? undefined : filed.includes(`/`) ? filed.slice(0, filed.lastIndexOf(`/`)) : ``;

/** The line under its name: how far it is or how it ended, and the site it is from. Beside a folder, its size gives way. */
export const lineOf = (download: LocalBrowserDownload, now = Date.now()): string =>
    [download.filed === undefined && download.suggested === undefined ? stands(download, now) : timeAgo(download.at, { now }), download.from]
        .filter((part) => part !== undefined)
        .join(` · `);

/** Where a download can be sent. */
export interface SendPlace {
    /** What the app knows it by: its id among the reader's own, or its address. */
    readonly at: string;
    readonly name: string;
    readonly image?: string | undefined;
}

/** Every sandbox of the reader's that is there, in their order, and after them the ones only connected to this browser. One
 *  connected by a pasted code has no id, and is one of theirs by its name. */
export const sendPlaces = (own: readonly LocalBrowserListed[], connected: readonly LocalBrowserSandbox[]): readonly SendPlace[] => [
    ...own.filter(({ making }) => making === undefined).map(({ id, name, image }) => ({ at: id, name, image })),
    ...connected
        .filter(({ id, name, state }) => (state === `open` || state === `connecting`) && !own.some((box) => (id === undefined ? box.name === name : box.id === id)))
        .map(({ url, name }) => ({ at: url, name })),
];

/** The line of its way to a sandbox. */
export const sentLine = ({ sent, received }: LocalBrowserDownload): string | undefined => {
    if (sent === undefined) {
        return undefined;
    }
    switch (sent.state) {
        case `going`:
            return t(`local.browser.downloads.sending`, { name: sent.name, sent: formatBytes(sent.sent), total: formatBytes(received) });
        case `done`:
            return t(`local.browser.downloads.sent`, { name: sent.name, path: sent.path ?? `` });
        case `failed`:
            return sent.why;
    }
};
