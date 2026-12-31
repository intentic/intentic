import { type EmbedEndpoint, EmbedError } from "@intentic/sandbox-contract/embed";
import type { WidgetConfig } from "../widget-wire.js";
import { el, glyph, glyphButton, wear } from "./dom.js";
import { CLOSE, COMMENTS } from "./glyphs.js";
import type { CreatePanel, News, Panel } from "./host.js";
import { storedSpoke } from "./identity.js";
import { launcherStyles } from "./launcher-styles.js";
import { matchPage } from "./theme.js";
import { fetchConfig, isUnreachable } from "./transport.js";

/* <intentic-visitor-chat>: THE BUTTON, and all a page view costs (2026-12-31). The panel behind it was in the same script
   until then, so every visitor of every page parsed a chat almost none of them opened. It comes on the first sign that this
   one will: the pointer on the button, the focus, the press. Somebody with a conversation here gets it once the page is idle,
   since an answer may be waiting; what they see of that before opening it is the count on the button and one line over it.

   Rendered into a shadow root, so the page's styles and the widget's cannot cross. */

const WORDS = {
    en: { open: (title: string) => `Open ${title}`, news: (title: string, count: number) => `${title}: ${count} new`, dismiss: "Dismiss" },
    pl: { open: (title: string) => `Otwórz: ${title}`, news: (title: string, count: number) => `${title}: nowe: ${count}`, dismiss: "Zamknij" },
    de: { open: (title: string) => `${title} öffnen`, news: (title: string, count: number) => `${title}: ${count} neu`, dismiss: "Schließen" },
    fr: { open: (title: string) => `Ouvrir ${title}`, news: (title: string, count: number) => `${title} : ${count} non lu(s)`, dismiss: "Fermer" },
    es: { open: (title: string) => `Abrir ${title}`, news: (title: string, count: number) => `${title}: ${count} sin leer`, dismiss: "Cerrar" },
};
const wordsFor = (language: string): (typeof WORDS)["en"] => Object.entries(WORDS).find(([key]) => key === language.toLowerCase().split("-")[0])?.[1] ?? WORDS.en;

// How soon a button that went away with its sandbox asks whether it is back: doubling, to ten minutes.
const BACK_FIRST_MS = 90_000;
const BACK_MOST_MS = 10 * 60_000;

const idle = (run: () => void): void => {
    if (typeof window.requestIdleCallback === "function") {
        window.requestIdleCallback(run, { timeout: 2_000 });
    } else {
        window.setTimeout(run, 200);
    }
};

export class VisitorChatElement extends HTMLElement {
    // Set by `configure`, which the page's boot calls before the element is put in.
    private config!: WidgetConfig;
    private endpoint!: EmbedEndpoint;
    private load!: () => Promise<CreatePanel>;

    private button!: HTMLButtonElement;
    private count!: HTMLElement;
    private peek!: HTMLElement;
    private panel: Panel | undefined;
    private coming: Promise<Panel | undefined> | undefined;
    // Whether the visitor means the panel to stand open: what a panel still on its way does once it is here.
    private open = false;
    private offline = false;
    private back: { timer: number | undefined; wait: number } = { timer: undefined, wait: BACK_FIRST_MS };

    configure(config: WidgetConfig, endpoint: EmbedEndpoint, load: () => Promise<CreatePanel>): void {
        this.config = config;
        this.endpoint = endpoint;
        this.load = load;
    }

    connectedCallback(): void {
        // A page that moves its body's children around puts the same element back, and a shadow root attaches once.
        if (this.shadowRoot === null) {
            this.build();
        } else {
            this.panel?.attach();
        }
        document.addEventListener("visibilitychange", this.onSeen);
        window.addEventListener("online", this.onSeen);
    }

    disconnectedCallback(): void {
        window.clearTimeout(this.back.timer);
        document.removeEventListener("visibilitychange", this.onSeen);
        window.removeEventListener("online", this.onSeen);
        this.panel?.detach();
    }

    private build(): void {
        const root = this.attachShadow({ mode: "open" });
        wear(root, launcherStyles(this.config));
        matchPage(this);
        const words = wordsFor(navigator.language);
        this.count = el("span", { class: "count", part: "unread", hidden: true });
        this.button = el(
            "button",
            { type: "button", class: "launcher", part: "launcher", "aria-haspopup": "dialog", "aria-expanded": "false", "aria-label": words.open(this.config.title), onclick: () => this.toggle(true) },
            glyph(COMMENTS),
            this.count,
        );
        for (const sign of ["pointerenter", "focus", "touchstart"]) {
            this.button.addEventListener(sign, () => void this.bring(), { passive: true, once: true });
        }
        this.peek = el("div", { class: "peek", hidden: true });
        root.append(this.peek, this.button);
        if (storedSpoke(this.config.automationId)) {
            idle(() => void this.bring());
        }
    }

    private toggle(open: boolean): void {
        this.open = open;
        if (this.panel !== undefined) {
            this.panel.toggle(open);
            return;
        }
        this.button.classList.toggle("coming", open);
        void this.bring();
    }

    // The panel, fetched and made once. One that would not come leaves the button as it was, to be pressed again.
    private bring(): Promise<Panel | undefined> {
        this.coming ??= this.load().then(
            (create) => {
                this.panel = create({
                    element: this,
                    root: this.shadowRoot!,
                    launcher: this.button,
                    config: this.config,
                    endpoint: this.endpoint,
                    news: (news) => this.tell(news),
                    reach: (offline) => this.reach(offline),
                    shown: (open) => this.onShown(open),
                });
                if (this.open) {
                    this.panel.toggle(true);
                }
                return this.panel;
            },
            (error: unknown) => {
                console.error("[intentic] Visitor chat could not be opened:", error);
                this.coming = undefined;
                this.open = false;
                this.button.classList.remove("coming");
                void this.ask();
                return undefined;
            },
        );
        return this.coming;
    }

    private onShown(open: boolean): void {
        this.open = open;
        this.button.classList.remove("coming");
        this.button.setAttribute("aria-expanded", String(open));
        this.reach(this.offline);
        if (open) {
            this.peek.hidden = true;
        }
    }

    private tell({ count, latest }: News): void {
        const words = wordsFor(navigator.language);
        const { title } = this.config;
        this.count.hidden = count === 0;
        this.count.textContent = count > 9 ? "9+" : String(count);
        this.button.setAttribute("aria-label", count === 0 ? words.open(title) : words.news(title, count));
        if (count === 0) {
            this.peek.hidden = true;
        } else if (latest !== undefined && !this.open) {
            this.peek.hidden = false;
            this.peek.replaceChildren(
                el("button", { type: "button", class: "peek-open", onclick: () => this.toggle(true) }, el("span", { class: "peek-who" }, latest.who), el("span", { class: "peek-text" }, latest.text)),
                glyphButton(CLOSE, words.dismiss, "peek-close", () => (this.peek.hidden = true)),
            );
        }
    }

    // While the sandbox is off the page offers no chat; a panel already open stays, and says so itself.
    private reach(offline: boolean): void {
        this.offline = offline;
        this.button.hidden = offline && !this.open;
        if (offline) {
            this.peek.hidden = true;
        }
    }

    private readonly onSeen = (): void => {
        if (this.panel !== undefined) {
            this.panel.seen();
            return;
        }
        window.clearTimeout(this.back.timer);
        if (document.visibilityState !== "hidden") {
            this.back.wait = BACK_FIRST_MS;
            void this.ask();
        }
    };

    // Whether the sandbox is there, before any panel is: the chat's settings, the lightest answer it has. Asked when the page
    // is seen again, and while it is not, until it is.
    private async ask(): Promise<void> {
        const off = await fetchConfig(this.endpoint).then(
            () => false,
            (error: unknown) => isUnreachable(error instanceof EmbedError ? error : undefined),
        );
        if (this.panel !== undefined || !this.isConnected) {
            return;
        }
        this.reach(off);
        window.clearTimeout(this.back.timer);
        if (off && document.visibilityState !== "hidden") {
            this.back.timer = window.setTimeout(() => void this.ask(), this.back.wait);
            this.back.wait = Math.min(this.back.wait * 2, BACK_MOST_MS);
        }
    }
}
