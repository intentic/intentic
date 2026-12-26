import { onScopeDispose, watchEffect } from "vue";

// THE BOTTOM OF THE SCREEN IS THE DOCK'S, said on <html> of what stands over it: the wallpaper there is one picture with the
// dock's (skins/wallpapers.css `data-os-dock`).

const ATTRIBUTE = `data-os-dock`;
const ROOM = `--os-dock-room`;

/** `room` is how much of it the dock has, in this page's pixels: none, or not known, and the page has it all. */
export const useDockRoom = (room: () => number | undefined): void => {
    const { documentElement: root } = document;
    const say = (px: number): void => {
        root.toggleAttribute(ATTRIBUTE, px > 0);
        if (px > 0) {
            root.style.setProperty(ROOM, `${px}px`);
        } else {
            root.style.removeProperty(ROOM);
        }
    };
    watchEffect(() => say(room() ?? 0));
    onScopeDispose(() => say(0));
};
