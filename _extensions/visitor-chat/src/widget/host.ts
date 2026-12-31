import type { EmbedEndpoint } from "@intentic/sandbox-contract/embed";
import type { WidgetConfig } from "../widget-wire.js";

/* WHAT THE LAUNCHER AND THE PANEL KNOW OF EACH OTHER. The launcher (launcher.ts) is what every page view pays for, so it is a
   button and nothing else; the panel (panel/) is fetched when somebody goes for the button, or when a conversation they had
   may have an answer waiting. */

/** What came while the chat was shut: how many, and the newest as a line. */
export interface News {
    readonly count: number;
    readonly latest?: { readonly who: string; readonly text: string } | undefined;
}

export interface PanelHost {
    /** The element on the page: what stands in it is the page's own document, where a third party's frame has to be. */
    readonly element: HTMLElement;
    readonly root: ShadowRoot;
    readonly launcher: HTMLElement;
    readonly config: WidgetConfig;
    readonly endpoint: EmbedEndpoint;
    readonly news: (news: News) => void;
    /** The sandbox stopped answering, or answers again. */
    readonly reach: (offline: boolean) => void;
    /** Whether the panel stands open, or is on its way there. */
    readonly shown: (open: boolean) => void;
}

export interface Panel {
    readonly toggle: (open: boolean) => void;
    /** The visitor looks at the page again, or its network came back. */
    readonly seen: () => void;
    /** The page put the element in, or took it out. */
    readonly attach: () => void;
    readonly detach: () => void;
}
export type CreatePanel = (host: PanelHost) => Panel;

/** A script tag that brought the panel wears it, so nothing of the widget's stands in the page's own names. */
export interface PanelScript extends HTMLScriptElement {
    intenticPanel?: CreatePanel;
}
