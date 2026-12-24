import type { PageAppearance } from "@intentic/sandbox-contract/text/pages";
import { scopeQuery, type ViewScope } from "../../../app/workspaceScope";
import { lazyByPath } from "../../../client/sandbox/lazyByPath";
import { sandboxBlob } from "../../../client/sandbox/sandboxClient";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { changeEpochOf } from "../changes/useWorkspaceLive";
import { readFileWindow } from "../files/fileWindow";
import { scopeAt, urlsOnScreen } from "../home/thumbnails";
import { pageHeadingOf } from "./pageHeading";

// What a tile shows of a web page file without opening it: a picture of its first screen, drawn by the daemon
// (GET /pages/picture), and what the page calls itself. Both are asked for once per version of the file, by the change
// count the workspace keeps of it, so a page written again is drawn again and one scrolled past twice is not.

export type PagePictureSize = "strip" | "large";

/** `url` undefined is the daemon's last word that there is nothing to draw; the whole tile picture undefined is still on its way. */
export interface PagePicture {
    readonly url: string | undefined;
}

// Nothing to draw: refused, gone or blank, or a daemon from before there was such a route (404), which draws none.
const NOTHING_THERE = new Set([400, 403, 404, 412, 413, 415]);

interface Held {
    readonly picture: PagePicture;
    readonly bytes: number;
}

// Object URLs keep their bytes until revoked. A picture is a few tens of kilobytes, so this holds a long chat's.
const BUDGET_BYTES = 24 * 1024 * 1024;

type Ask = readonly [path: string, scope: ViewScope, epoch: number, appearance: PageAppearance, size: PagePictureSize];

const pictures = lazyByPath(
    async (key: string): Promise<Held> => {
        // SAFETY: pagePicture below is the only writer of these keys.
        const [path, scope, , appearance, size] = JSON.parse(key) as Ask;
        try {
            // allow(route-literal): the daemon's own picture route, which sandboxBlob asks the sandbox for, not a page of the app
            const blob = await sandboxBlob(`/pages/picture?${scopeQuery(new URLSearchParams({ path, appearance, size }), scope).toString()}`);
            return { picture: { url: URL.createObjectURL(blob) }, bytes: blob.size };
        } catch (error) {
            if (error instanceof SandboxHttpError && NOTHING_THERE.has(error.status)) {
                return { picture: { url: undefined }, bytes: 0 };
            }
            throw error;
        }
    },
    {
        budget: BUDGET_BYTES,
        weigh: ({ bytes }) => bytes,
        shown: () => {
            const urls = urlsOnScreen();
            return ({ picture: { url } }) => url !== undefined && urls.has(url);
        },
        release: ({ picture: { url } }) => {
            if (url !== undefined) {
                URL.revokeObjectURL(url);
            }
        },
    },
);

const versioned = (scope: ViewScope, path: string): readonly [string, ViewScope, number] => [path, scopeAt(scope, path), changeEpochOf(path, scope)];

/** The page's picture as it is now, starting its fetch on first ask. */
export const pagePicture = (scope: ViewScope, path: string, appearance: PageAppearance, size: PagePictureSize): PagePicture | undefined =>
    pictures.get(JSON.stringify([...versioned(scope, path), appearance, size] satisfies Ask))?.picture;

// A page's title and first heading sit in its first kilobytes, but a page carrying its own stylesheet has that ahead of
// its body.
const HEADING_WINDOW_BYTES = 192 * 1024;

const headings = lazyByPath(async (key: string): Promise<{ readonly heading: string | undefined }> => {
    // SAFETY: pageHeading below is the only writer of these keys.
    const [path, scope] = JSON.parse(key) as readonly [string, ViewScope, number];
    const file = await readFileWindow(path, { limit: HEADING_WINDOW_BYTES, scope });
    return { heading: file.present ? pageHeadingOf(file.content) : undefined };
});

/** What the page calls itself, or undefined for one that does not say, and until its first lines are read. */
export const pageHeading = (scope: ViewScope, path: string): string | undefined => headings.get(JSON.stringify(versioned(scope, path)))?.heading;

/** Forgets what was held of a page, for one whose own files may have moved without its path being told of it. */
export const forgetPageTile = (scope: ViewScope, path: string): void => {
    const at = versioned(scope, path);
    headings.drop(JSON.stringify(at));
    for (const appearance of [`dark`, `light`] satisfies PageAppearance[]) {
        for (const size of [`strip`, `large`] satisfies PagePictureSize[]) {
            pictures.drop(JSON.stringify([...at, appearance, size] satisfies Ask));
        }
    }
};
