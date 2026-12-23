import { cappedBody, type Fetched, fetchFrom, keptAs, type PageForFiles } from "@intentic/browser/files";
import { type SavedMedia, saveToSandbox, WEBEXT_MEDIA_MAX_BYTES } from "@intentic/sandbox-contract/webext";
import { originPattern, RefusedError } from "../policy.js";
import { type SandboxKey, store } from "../store.js";
import { inject } from "./page.js";
import { targetTab } from "./tab-access.js";

// A picture, video or file from a page in the person's browser, put into the sandbox: `save_media` (media-tools.ts), a
// download the agent's own click started (media-downloads.ts) and the ChatGPT kit (kits/) all come through here. How the
// bytes come out of the page, and what may be kept, is @intentic/browser's files.ts, which Intentic Browser runs too; how
// they reach the sandbox is the contract's webext-files.ts, on the extension's own token and never inside a tool answer.
// The cap is the contract's WEBEXT_MEDIA_MAX_BYTES (50 MB), held here and again by the sandbox.

// The worker's own fetch, for a file the page could not fetch (another site that refuses pages from elsewhere). Only
// from a site the agent is allowed on, where the browser's permission lets this extension send the person's cookies:
// any other site is the person's to allow first.
const fromWorker = async (url: string, why: string): Promise<Fetched> => {
    const pattern = originPattern(url);
    const host = new URL(url).host;
    const allowed = pattern !== undefined && pattern in (await store.modes()) && (await chrome.permissions.contains({ origins: [pattern] }));
    if (!allowed) {
        throw new RefusedError(
            `The page could not fetch that file (${why}): it is served from ${host}, another site, which turns away requests from this page. This browser can fetch it itself only from a site you are allowed on, so ask_access for ${host}, then save it again.`,
        );
    }
    // allow(silent-catch): the refusal below says the fetch failed; the network's own words name nothing to do
    const response = await fetch(url, { credentials: "include" }).catch(() => undefined);
    if (response === undefined || !response.ok) {
        throw new RefusedError(`Neither the page nor this browser could fetch that file from ${host}${response === undefined ? "" : ` (it answered ${response.status})`}.`);
    }
    return {
        data: await cappedBody(response, WEBEXT_MEDIA_MAX_BYTES),
        claimed: response.headers.get("content-type") ?? "",
        attachment: /^\s*attachment/iu.test(response.headers.get("content-disposition") ?? ""),
    };
};

// A tab as the page files come out of and go into: one executeScript per slice, 4 MB of it (5.3 MB of base64), well inside
// what one call's answer carries.
export const filesPage = (tabId: number): PageForFiles => ({
    // SAFETY: what an injection answers with is what `func` answered, waited for.
    run: async <Args extends unknown[], Result>(func: (...args: Args) => Result | Promise<Result>, args: Args): Promise<Result> =>
        (await inject(tabId, func, args)) as Result,
    elsewhere: fromWorker,
    slice: 4 * 1024 * 1024,
});

// Bytes the extension already holds, straight into the sandbox: a fetched file below, or words a kit read off a page
// (a ChatGPT answer too long to hand back in a tool answer).
export const saveBytes = async (from: SandboxKey, data: Uint8Array<ArrayBuffer>, mimeType: string, name: string, source: string): Promise<SavedMedia> => {
    const sandbox = await store.sandbox(from);
    if (sandbox === undefined) {
        throw new RefusedError(`This browser is not paired with a sandbox any more.`);
    }
    const saved = await saveToSandbox(sandbox, { data, mimeType, name, source });
    if (!saved.ok) {
        throw new RefusedError(saved.message);
    }
    return { path: saved.path, bytes: saved.bytes, mimeType: saved.mimeType };
};

export interface SaveOptions {
    // The page itself pointed at this file: a ref the agent aimed at, or a download the page started. Then any file but
    // a web page is kept. Left out, `url` is treated as an address from elsewhere and files.ts keptFromAddress decides.
    readonly pointedAt?: boolean;
}

// Fetches `url` (http(s), blob: or data:) in the context of tab `tabId`, so the page's own cookies and its blob URLs
// work, and stores the bytes in sandbox `from`. `name` is a suggested file-name stem the sandbox sanitizes. Verifies
// itself that the tab is permitted for read (so no caller can skip policy) and throws RefusedError with an agent-facing
// message on refusal or failure. Unless `options.pointedAt`, only what keptFromAddress allows is stored.
export const saveMediaFromTab = async (from: SandboxKey, tabId: number, url: string, name: string, options: SaveOptions = {}): Promise<SavedMedia> => {
    const tab = await targetTab(from, "read", tabId);
    const fetched = await fetchFrom(filesPage(tab.id), url, WEBEXT_MEDIA_MAX_BYTES);
    return await saveBytes(from, fetched.data, keptAs(fetched, options.pointedAt === true), name, new URL(tab.url).host);
};
