import { emit } from "@tauri-apps/api/event";
import type { LocalBrowserDownload } from "@intentic/web/local-host";

/* THE DOWNLOADS STOOD IN FOR (src-tauri/src/browser/downloads.rs): one of each kind, the newest on its way and getting there,
   and each that is whole can be sent. `?downloads` has them begun since the app was, so the button shows,
   `?downloads=none` has none, and `?downloads=offer` or `on` has the sandbox of an Intentic OS file them, or offer to. */

const query = new URLSearchParams(window.location.search);
const MB = 1024 * 1024;
const kept = (id: number, name: string, from: string, minutes: number, size: number, change: Partial<LocalBrowserDownload> = {}): LocalBrowserDownload => ({
    id,
    name,
    from,
    at: Date.now() - minutes * 60_000,
    received: size * MB,
    total: size * MB,
    state: `done`,
    gone: false,
    installs: size > 0 && /\.(?:exe|msi|deb|AppImage)$/u.test(name) && change.state === undefined,
    isNew: query.has(`downloads`),
    ...change,
});
const filing = [`offer`, `on`, `off`].find((is) => is === query.get(`downloads`));
let downloads: readonly LocalBrowserDownload[] =
    query.get(`downloads`) === `none`
        ? []
        : filing === `on`
          ? [
                kept(4, `FV_2026_10_0231.pdf`, `moj.orange.example`, 1, 0.2, { filed: `money/invoices/FV_2026_10_0231.pdf` }),
                kept(3, `blood-results.pdf`, `lab.example`, 12, 0.4, { suggested: `health` }),
                kept(2, `harbour-map.png`, `media.example`, 60, 3.1),
                kept(1, `Rent statement October.pdf`, `lettings.example`, 200, 0.1, { filed: `money/rent/Rent statement October.pdf` }),
            ]
          : [
              kept(6, `harbour-survey-2026-raw-footage-part-1.mp4`, `media.example`, 0, 212, { state: `going`, total: 840 * MB }),
              kept(7, `DiscordSetup.exe`, `discord.example`, 2, 112),
              kept(5, `Quarterly plan.pdf`, `docs.example`, 3, 2.4),
              kept(4, `invoice-0231.xlsx`, `shop.example`, 48, 0.1, { sent: { name: `Bright Harbor`, sent: 0.1 * MB, state: `done`, path: `downloads/invoice-0231.xlsx` } }),
              kept(3, `photos.zip`, `social.example`, 190, 61, { sent: { name: `Bright Harbor`, sent: 8 * MB, state: `failed`, why: `Bright Harbor cannot be reached now.` } }),
              kept(2, `installer.AppImage`, `tools.example`, 1500, 12, { state: `failed` }),
              kept(1, `notes.txt`, `docs.example`, 3000, 0.01, { gone: true }),
          ];
const tellDownloads = (id: number, change: Partial<LocalBrowserDownload>): void => {
    downloads = downloads.map((one) => (one.id === id ? { ...one, ...change } : one));
    void emit(`browser://downloads`, downloads);
};
let going: ReturnType<typeof setTimeout> | undefined;
const fetchOn = (): void => {
    const one = downloads.find(({ state }) => state === `going`);
    if (one !== undefined) {
        const received = Math.min(one.total ?? 0, one.received + 6 * MB);
        tellDownloads(one.id, { received, state: received === one.total ? `done` : `going` });
        going = setTimeout(fetchOn, 500);
    }
};
const sendDownload = (id: number, name: string, sent = 0): void => {
    const { received, name: file } = downloads.find((one) => one.id === id) ?? { received: 0, name: `` };
    const isThere = sent >= received;
    tellDownloads(id, { sent: { name, sent: Math.min(sent, received), state: isThere ? `done` : `going`, ...(isThere ? { path: `downloads/${file}` } : {}) } });
    if (!isThere) {
        setTimeout(() => sendDownload(id, name, sent + 4 * MB), 400);
    }
};
const forgetDownloads = (is: (one: LocalBrowserDownload) => boolean): void => {
    downloads = downloads.filter((one) => one.state === `going` || !is(one));
    void emit(`browser://downloads`, downloads);
};
/** The commands of the list. `open` shows an address in a tab, and `called` says a sandbox's name by its id or its address. */
export const downloadVerbs = (
    given: { readonly id: string; readonly does: string; readonly sandbox: string; readonly folder: string },
    open: (url: string) => void,
    called: (sandbox: string) => string | undefined,
): Readonly<Record<string, () => unknown>> => ({
    browser_downloads: () => {
        going ??= setTimeout(fetchOn, 500);
        return downloads;
    },
    browser_download_act: () => {
        const id = Number(given.id);
        if (given.does === `stop`) {
            tellDownloads(id, { state: `stopped` });
        } else if (given.does === `forget`) {
            forgetDownloads((one) => one.id === id);
        } else {
            const name = downloads.find((one) => one.id === id)?.name ?? ``;
            open(`file:///home/me/Downloads/${given.does === `open` ? encodeURIComponent(name) : ``}`);
        }
    },
    browser_filing: () => filing ?? null,
    browser_filing_open: () => open(`https://app.example/s/this-pc/workspace?show=downloads`),
    browser_download_file: () => {
        const id = Number(given.id);
        const name = downloads.find((one) => one.id === id)?.name ?? ``;
        downloads = downloads.map(({ filed, suggested, ...one }) => ({ ...one, ...(one.id === id ? {} : { filed, suggested }) }));
        tellDownloads(id, given.folder === `downloads` ? {} : { filed: `${given.folder}/${name}` });
    },
    browser_downloads_clear: () => forgetDownloads(() => true),
    browser_download_send: () => sendDownload(Number(given.id), called(given.sandbox) ?? given.sandbox),
});
