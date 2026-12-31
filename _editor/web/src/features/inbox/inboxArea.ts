import type { ViewBadge } from "@intentic/extension-api";
import type { IconName } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef } from "vue";
import { here, page } from "../../lib/routes/links";
import { useCapabilities } from "../../models/capabilities/useCapabilities";
import { usePanels } from "../../models/extensions/usePanels";
import type { AreaPlace, AreaPlaces } from "../../workbench/area/areaPlaces";
import { type ActiveExtension, detectActivations, extensionPath, INBOX_VIEW_ID } from "../../workbench/views/registry";
import { type InboxBadgeWords, type InboxRow, inboxBadgeOf, inboxClaims, inboxRowsOf, inboxSources } from "./inboxSources";

/* THE INBOX AS AN AREA (2026-12-20): Everything, then each source's own board, in the column beside the rail on the Inbox
   and on every one of those boards (workbench/area/). Until then the column filtered the one list by facet (Issues & PRs,
   CI, PostHog) while the boards it duplicated (Issues & PRs, Pipelines, PostHog's findings) were glyphs in the page's corner,
   and a board, once open, lit no tile on the rail and listed none of the others. Each place wears what the reader owes in
   it, by the rule the Inbox's tile counts by. A source whose view keeps its own tile (`ownTile`) is no place: its rows are
   in Everything alone. */

/** A source's board, as the registry detected it. */
interface InboxBoard {
    readonly owner: string;
    readonly view: string;
    readonly key: string;
    readonly label: string;
    readonly icon: IconName;
    readonly to: string;
}

// The boards in the order the Inbox reads its facets (inboxSources.ts INBOX_FACETS): what the owner's own users hit, the
// forges, CI, then what is wrong in the product and in what runs. A board not named here follows, by name. Fixed rather than by what each holds now, so a place never
// moves under the reader's hand as findings come and go.
const BOARD_ORDER: readonly string[] = [`issues`, `forge-inbox`, `pipelines`, `problems`];
const rankOf = (board: InboxBoard): number => {
    const at = BOARD_ORDER.indexOf(board.view);
    return at === -1 ? BOARD_ORDER.length : at;
};

const slugOf = (board: Pick<InboxBoard, `owner` | `view` | `key`>): string => `${board.owner}\n${board.view}\n${board.key}`;

/** Whether the page a view draws is one of the Inbox's: the Inbox itself, or a source's board. Reactive. */
export const inInbox = (view: string): boolean => view === INBOX_VIEW_ID || inboxSources().some((entry) => entry.source.view === view && entry.source.ownTile !== true);

/** The boards the Inbox's sources name, among the views detected now. */
const inboxBoardsOf = (active: readonly ActiveExtension[]): InboxBoard[] =>
    active
        .filter(({ owner, extension }) => inboxClaims(owner, extension.id))
        .map((each) => ({
            owner: each.owner,
            view: each.extension.id,
            key: each.activation.key,
            label: each.activation.title,
            // SAFETY: Activation.icon is an open string in the extension API, trusted to name an app icon, as the rail's tiles read it (sectionTiles.ts).
            icon: (each.activation.icon ?? `inbox`) as IconName,
            to: extensionPath(each.extension, each.activation),
        }));

// What a place wears: the reader's move, counted and toned as the Inbox's tile counts it. Not the agents at work: that
// mark spins for as long as an agent works, hours on end, and a column of them would never sit still. The tile keeps it.
const owedBadge = (rows: readonly InboxRow[], words: InboxBadgeWords): ViewBadge | undefined => {
    const badge = inboxBadgeOf(rows, words);
    return badge?.count === undefined ? undefined : { count: badge.count, tone: badge.tone, tooltip: badge.tooltip };
};

/**
 * The Inbox's places: Everything (the Inbox's own page, at `home`), then each board with what its source owes the reader.
 * `open` names the page on screen by its view and key.
 */
export const inboxPlacesOf = (
    rows: readonly InboxRow[],
    boards: readonly InboxBoard[],
    open: { readonly view: string; readonly key: string },
    words: InboxBadgeWords & { readonly title: string; readonly all: string; readonly home: string },
): AreaPlaces => {
    const home: AreaPlace = { slug: INBOX_VIEW_ID, label: words.all, icon: `inbox`, badge: owedBadge(rows, words), to: words.home };
    const places = boards
        .toSorted((left, right) => rankOf(left) - rankOf(right) || left.label.localeCompare(right.label))
        .map(
            (board): AreaPlace => ({
                slug: slugOf(board),
                label: board.label,
                icon: board.icon,
                badge: owedBadge(
                    rows.filter((row) => row.owner === board.owner && row.source.view === board.view),
                    words,
                ),
                to: board.to,
            }),
        );
    const opened = boards.find((board) => board.view === open.view && board.key === open.key);
    return {
        title: words.title,
        home,
        groups: places.length === 0 ? [] : [{ key: `boards`, items: places }],
        open: opened === undefined ? INBOX_VIEW_ID : slugOf(opened),
    };
};

/** The Inbox's places while the page on screen is one of its own; undefined on any other page. */
export const useInboxPlaces = (view: () => { readonly view: string; readonly key: string }): ComputedRef<AreaPlaces | undefined> => {
    const { panels } = usePanels();
    const { capabilities } = useCapabilities();
    return computed(() => {
        const open = view();
        if (!inInbox(open.view)) {
            return undefined;
        }
        return inboxPlacesOf(inboxRowsOf(inboxSources()), inboxBoardsOf(detectActivations(panels.value, capabilities.value)), open, {
            title: t(`inbox.title`),
            all: t(`inbox.all`),
            home: here(page.extension(INBOX_VIEW_ID)),
            owed: (count) => t(`inbox.badge.owed`, { count }, count),
            working: (count) => t(`inbox.badge.working`, { count }, count),
        });
    });
};
