/** The alert card's two columns: every mark on one axis (a face, the thread, a choice's dot, the clock), every word on the next. */
export const ALERT_GRID = `grid grid-cols-[2.25rem_minmax(0,1fr)] gap-x-3`;
// What a mark on the thread wears so the line passes behind it: the panel's own colour, not `bg-card`, which the Silver look
// paints its wallpaper under and which then shows through a mark's rim.
export const ALERT_FILL = `bg-(--ui-anchored-fill,var(--color-card))`;
