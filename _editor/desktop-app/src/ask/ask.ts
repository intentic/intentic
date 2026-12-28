import { invoke } from "@tauri-apps/api/core";
import type { IconName } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";

// THE APP'S OWN QUESTION, IN THE READER'S WORDS (src-tauri/src/windows/ask_card.rs asks it, AskCard.vue draws it): what the
// browser of Intentic OS would be given of this computer, asked outside of the browser.

/** What is asked (ask_card.rs `Asks`), on `window.__INTENTIC_ASK__` before the page runs. */
export type Asks =
    | { readonly about: `open`; readonly path: string; readonly isFolder: boolean }
    | { readonly about: `setUp`; readonly name: string | null; readonly syncDir: string | null }
    | { readonly about: `control`; readonly host: string };

declare global {
    interface Window {
        __INTENTIC_ASK__?: Asks | null;
    }
}

/** The question this window was opened for; none in a window that is not the card. */
export const readAsk = (): Asks | undefined => window.__INTENTIC_ASK__ ?? undefined;

export interface AskView {
    readonly icon: IconName;
    readonly title: string;
    /** What it is about, as it is called: a path, a sandbox, an address. */
    readonly names: readonly string[];
    /** What a yes does, where the title does not say it. */
    readonly outcome?: string;
    readonly yes: string;
}

export const askView = (asks: Asks): AskView => {
    switch (asks.about) {
        case `open`:
            return {
                icon: asks.isFolder ? `folder` : `file`,
                title: t(asks.isFolder ? `desktop.ask.open.folder` : `desktop.ask.open.file`),
                names: [asks.path],
                yes: t(`desktop.ask.open.yes`),
            };
        case `setUp`:
            return {
                icon: `server`,
                title: t(`desktop.ask.setUp.title`),
                names: [asks.name, asks.syncDir].filter((name) => name !== null),
                yes: t(`desktop.ask.setUp.yes`),
            };
        case `control`:
            return {
                icon: `desktop`,
                title: t(`desktop.ask.control.title`),
                names: [asks.host],
                outcome: t(`desktop.ask.control.outcome`),
                yes: t(`desktop.ask.control.yes`),
            };
    }
};

export const askYes = (): Promise<void> => invoke(`ask_yes`);
