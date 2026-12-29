// THE ONE GRID OF ICONS the Apps view is drawn on: the reader's own apps on their glass (own/OwnApps.vue) and the programs
// installed in each place under it (AppDock.vue) stand in the same columns, four across a phone.
export const ICON_GRID = `grid grid-cols-4 md:grid-cols-[repeat(auto-fill,minmax(5rem,1fr))] gap-x-1 gap-y-2`;

/** An icon's side in it, in pixels at the default text size. Like every picture it keeps that size at the others. */
export const ICON_SIZE = 44;

/** The square an icon stands in, with room round it for the ring of one on its way (IconRing.vue). */
export const ICON_BOX = 56;

/** How far a mark's corners are rounded at `size`, in the same pixels, so that they too stay as they are at every text size. */
export const markCorner = (size: number): number => (size >= 48 ? 20 : size >= 28 ? 16 : 8);
