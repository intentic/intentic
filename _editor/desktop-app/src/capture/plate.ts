// What stands over the screen stands on the plate every menu of the app stands on (primeng.css, `.p-popover`).
const ON = `border border-(--ui-edge-line) bg-card text-content [background-image:var(--ui-face)]`;
export const PLATE = `${ON} shadow-[var(--ui-lip),var(--ui-drop-lg)]`;
/** The same in a window of its own, whose clear room is 24 pixels wide (close.rs `card_gutter`): a longer shadow was cut off there. */
export const SMALL_PLATE = `${ON} shadow-[var(--ui-lip),var(--ui-drop)]`;
