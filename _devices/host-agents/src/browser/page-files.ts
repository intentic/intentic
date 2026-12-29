import { inPage } from "@intentic/browser/actions";
import { type Fetched, fetchFrom, type PageForFiles } from "@intentic/browser/files";
import { WEBEXT_MEDIA_MAX_BYTES } from "@intentic/sandbox-contract/webext";
import { Refused } from "./consent.js";
import { shownSite } from "./site.js";
import { addressOf, type Desk, looking } from "./tools.js";

// A TAB AS THE PAGE FILES COME OUT OF AND GO INTO (@intentic/browser/files), over the app's one way into a page.

// One slice per call. Each crosses this process's line to the app as text, so it is smaller than the extension's.
const SLICE = 1024 * 1024;

const within = (desk: Desk, tab: number, site: string, elsewhere: PageForFiles[`elsewhere`]): PageForFiles => ({
    run: async <Args extends unknown[], Result>(func: (...args: Args) => Result | Promise<Result>, args: Args): Promise<Result> =>
        // SAFETY: what comes back is what one of in-page's own functions answered, as JSON.
        (await desk.browser.run(tab, site, inPage(func, ...args))) as Result,
    elsewhere,
    slice: SLICE,
});

// A file the page could not fetch, being another site's that turns away pages from elsewhere: fetched from a page of that
// site's own, in a tab of the agent's opened for it, so it is the person's sign-in there that is used and only where
// they let agents read. The address of the file itself is never opened: a site that serves it as a download would put it
// in the person's Downloads.
const fromItsOwnSite =
    (desk: Desk) =>
    async (url: string, why: string): Promise<Fetched> => {
        const { origin } = addressOf(desk, url);
        const host = shownSite(origin);
        if (!desk.consent.covers(await looking(desk), origin, `read`)) {
            throw new Refused(
                `The page could not fetch that file (${why}): it is served from ${host}, another site, which turns away requests from this page. This browser can fetch it itself only from a site you are allowed on, so ask_access for ${host}, then save it again.`,
            );
        }
        const tab = await desk.browser.open(desk.folder, `${origin}/robots.txt`);
        try {
            if (tab.site !== origin) {
                throw new Refused(`Neither the page nor this browser could fetch that file from ${host}.`);
            }
            const refused = (_url: string, again: string): Promise<Fetched> =>
                Promise.reject(new Refused(`Neither the page nor this browser could fetch that file from ${host} (${again}).`));
            return await fetchFrom(within(desk, tab.id, origin, refused), url, WEBEXT_MEDIA_MAX_BYTES);
        } finally {
            // a tab the person closed meanwhile is closed
            await desk.browser.close(tab.id).catch(() => undefined);
        }
    };

/** Tab `tab`'s page, standing on `site`, for the files that cross into it and out of it. */
export const filesPage = (desk: Desk, tab: number, site: string): PageForFiles => within(desk, tab, site, fromItsOwnSite(desk));
