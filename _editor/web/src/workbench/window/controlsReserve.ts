/* WHAT THE WINDOW'S OWN BUTTONS TAKE FROM THE PAGE. They float in the top-right corner, over whatever the layout put
   there; the one bar that meets that corner gives up that much of its width, so none of its own controls ends up
   under them. Which bar that is depends on the layout (the chat column may be gone, popped out or homed on the
   rail; a page's title row starts a padding below the top), so it is measured rather than declared.

   Not every column that reaches the corner has a bar to give up: a wide chat panel stands its tab row on the left as a
   roster, and the transcript, its pinned prompt and the checklist beside it all start on the top edge. Such a surface
   gives up the band's HEIGHT instead — it is handed `--window-band` and keeps that much of its own top clear, however
   its layout spends it (ChatPanel.vue). A bar still comes first: where one meets the corner, it is the surface's top row,
   unless the surface reaches past it to the window's edge (a strip standing there), when both make room (`cornerHolders`). */

/** Every row that can run into the corner, as one selector: a shell column's bar, a page's title row, and a browser's tabs. */
export const BAR = `.view-header, .ui-page-header, [data-window-bar]`;

/** Every surface that has no bar along its top and so clears the buttons' band itself, when it is the one at the corner. */
export const SURFACE = `[data-window-band]`;

/** Whatever can hold the corner, bar or surface: what the document is watched for. */
export const OCCUPANT = `${BAR}, ${SURFACE}`;

/** The attribute the corner's holder wears while it holds it, valued `width` or `band` as it makes room. */
export const CORNER_MARK = `data-window-corner`;

/** As much of a bar's box as any question here needs. */
export interface BarEdges {
    readonly top: number;
    readonly bottom: number;
    readonly right: number;
}

/** The corner the buttons occupy, as the page sees it: from `left` to the right edge, from the top edge down to `bottom`. */
export interface Corner {
    readonly left: number;
    readonly bottom: number;
}

/* The corner bar is the one whose box overlaps the corner; of several, the one reaching furthest right, since its controls are the ones ending there. */
export const cornerBar = <Bar>(bars: readonly Bar[], edgesOf: (bar: Bar) => BarEdges, corner: Corner): Bar | undefined => {
    let found: Bar | undefined;
    let reach = Number.NEGATIVE_INFINITY;
    for (const bar of bars) {
        const edges = edgesOf(bar);
        if (edges.top < corner.bottom && edges.bottom > 0 && edges.right > corner.left && edges.right > reach) {
            found = bar;
            reach = edges.right;
        }
    }
    return found;
};

/** What holds the corner, and how it makes room: a bar by its width, a surface by its top. */
export type CornerHolder<Box> = { readonly box: Box; readonly gives: `width` | `band` };

/* A bar meeting the corner holds it, and a surface that stops at that bar's right end (the one the bar tops) has nothing
   more to clear. A surface reaching PAST the bar is not under it: a strip standing at the window's edge beside the pane
   whose bar meets the corner. The buttons float over both, so the bar gives up width and every such strip keeps the band
   clear at its top. With no bar there, every surface that meets the corner keeps the band. The shell stands no strip
   there today: the tucked chat and the opened tabs tucked with it ride in a bookmark halfway down the edge
   (SideBookmark.vue), and the tabs' strip beside an open chat stops short of the corner (SideTucked.vue). */
export const cornerHolders = <Box>(
    bars: readonly Box[],
    surfaces: readonly Box[],
    edgesOf: (box: Box) => BarEdges,
    corner: Corner,
): readonly CornerHolder<Box>[] => {
    const bar = cornerBar(bars, edgesOf, corner);
    const reach = bar === undefined ? Number.NEGATIVE_INFINITY : edgesOf(bar).right;
    const strips = surfaces
        .filter((surface) => cornerBar([surface], edgesOf, corner) !== undefined && edgesOf(surface).right > reach)
        .map((box): CornerHolder<Box> => ({ box, gives: `band` }));
    return bar === undefined ? strips : [{ box: bar, gives: `width` }, ...strips];
};

/* What is watched for (OCCUPANT, or the notification lane's walls and floors) arriving or leaving is the only DOM change
   that can move a corner; anything else is a resize, which the observers already see. */
const holds = (nodes: NodeList, selector: string): boolean =>
    [...nodes].some((node) => node instanceof Element && (node.matches(selector) || node.querySelector(selector) !== null));

/** Whether a batch of DOM records put something matching `selector` into the document or took one out of it. */
export const cameOrWent = (records: readonly MutationRecord[], selector: string): boolean =>
    records.some((record) => holds(record.addedNodes, selector) || holds(record.removedNodes, selector));
