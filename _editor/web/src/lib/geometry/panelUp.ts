import { lessMotion } from "@intentic/ui/motion";

const PANEL_FOLD_SHARE = 0.6;

/**
 * A press on a tile or a card whose panel opens below the fold (a phone, where the tiles alone fill the screen) brings the
 * panel up to meet it: otherwise the press changed only the tile's own highlight, and what it opened sat a screen further
 * down. Called once the panel is drawn.
 */
export const bringPanelUp = (panel: HTMLElement | null | undefined): void => {
    if (panel != null && panel.getBoundingClientRect().top > window.innerHeight * PANEL_FOLD_SHARE) {
        panel.scrollIntoView({ block: `start`, behavior: lessMotion() ? `auto` : `smooth` });
    }
};
