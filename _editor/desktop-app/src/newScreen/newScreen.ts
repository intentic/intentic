import type { IntenticOsDisplay, IntenticOsDisplayMode } from "@intentic/sandbox-contract/schemas/intentic-os";
import { t } from "@intentic/ui/i18n";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { rateLabelOf, screenNameOf } from "../device/intenticOs/displayCard";

// WHETHER A SCREEN JUST PLUGGED IN HAS A PICTURE (src-tauri/src/shell/new_screen.rs asks it and steps the screen down,
// NewScreen.vue draws it): on another screen that is on, and on the new one itself where there is none.

/** The card's three states: is there a picture, there is none in any mode, and there is one at less than the screen's own. */
export type NewScreenStage = `asks` | `nothing` | `kept`;

/** What the card draws (new_screen.rs `Told`). `leftMs`: until a simpler picture, where one comes by itself. */
export interface NewScreenTold {
    readonly screen: IntenticOsDisplay;
    readonly stage: NewScreenStage;
    readonly own: IntenticOsDisplayMode;
    /** It stands on the screen it asks about, where whoever reads it has a picture. */
    readonly there: boolean;
    readonly leftMs: number | null;
}

export type NewScreenAnswer = `yes` | `no` | `again` | `done`;

declare global {
    interface Window {
        /** This window is that card. */
        __INTENTIC_NEW_SCREEN__?: boolean;
    }
}

export const asksAboutNewScreen = (): boolean => window.__INTENTIC_NEW_SCREEN__ === true;

export const newScreenNow = (): Promise<NewScreenTold | null> => invoke(`new_screen_now`);
export const answerNewScreen = (answer: NewScreenAnswer): Promise<void> => invoke(`new_screen_answer`, { answer });
export const onNewScreen = (handler: (told: NewScreenTold) => void): Promise<UnlistenFn> =>
    listen<NewScreenTold>(`desktop://new-screen`, (event) => handler(event.payload));

export interface NewScreenButton {
    readonly answer: NewScreenAnswer;
    readonly label: string;
}

export interface NewScreenView {
    readonly title: string;
    /** What to look at where nothing helped. */
    readonly hint?: string;
    readonly buttons: readonly NewScreenButton[];
}

const sizeWords = (mode: IntenticOsDisplayMode): { width: number; height: number; rate: string } => ({
    width: mode.width,
    height: mode.height,
    rate: rateLabelOf(mode.refresh),
});

/** The card's words. The last button is what most would press. */
export const newScreenView = (told: NewScreenTold): NewScreenView => {
    const named = screenNameOf(told.screen);
    const name = named.kind === `named` ? named.name : t(`desktop.newScreen.unnamed`);
    switch (told.stage) {
        case `asks`:
            return told.there
                ? { title: t(`desktop.newScreen.seesThis`), buttons: [{ answer: `yes`, label: t(`desktop.newScreen.yes`) }] }
                : {
                      title: t(`desktop.newScreen.seesOn`, { name }),
                      buttons: [
                          { answer: `no`, label: t(`ui.action.no`) },
                          { answer: `yes`, label: t(`desktop.newScreen.yes`) },
                      ],
                  };
        case `nothing`:
            return {
                title: t(`desktop.newScreen.nothing`, { name }),
                hint: t(`desktop.newScreen.check`),
                buttons: [
                    { answer: `done`, label: t(`ui.action.close`) },
                    { answer: `again`, label: t(`ui.action.tryAgain`) },
                ],
            };
        case `kept`:
            return {
                title: t(`desktop.newScreen.kept`, sizeWords(told.screen.current ?? told.own)),
                buttons: [
                    { answer: `again`, label: t(`desktop.newScreen.own`, sizeWords(told.own)) },
                    { answer: `done`, label: t(`ui.action.done`) },
                ],
            };
    }
};
