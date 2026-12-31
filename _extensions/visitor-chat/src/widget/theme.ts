import type { WebchatPublicConfig } from "@intentic/sandbox-contract/schemas/automations";
import { DEFAULT_ACCENT, onAccent, parseHex } from "@intentic/sandbox-contract/embed";

/* WHAT THE WIDGET WEARS (2026-12-31). Its own look is the house's: slate after sundown on a dark page, paper on a light one,
   with the owner's accent for what is pressed. A page may dress it as itself: every token is a property of the page's own
   (`--visitor-chat-card`, …), which crosses into the shadow root by inheritance, so a site says it once in its stylesheet
   and a site with looks of its own has the chat change with them. The guide lists them (docs/guide/visitor-chat.md). */

// Per scheme, what stands when the page says nothing.
const LOOKS = {
    dark: {
        card: "#171c29",
        raised: "#242b3c",
        well: "#10141e",
        line: "rgb(196 208 245 / .1)",
        "line-strong": "rgb(196 208 245 / .2)",
        ink: "#ece7dd",
        muted: "#aba698",
        subtle: "#918c80",
        danger: "#dd8f82",
        shadow: "0 1.5rem 4rem -1rem rgb(2 4 10 / .7), 0 .25rem 1rem rgb(2 4 10 / .35)",
    },
    light: {
        card: "#fdfbf8",
        raised: "#f0ebe3",
        well: "#f7f3ed",
        line: "rgb(60 44 24 / .12)",
        "line-strong": "rgb(60 44 24 / .22)",
        ink: "#241f1a",
        muted: "#655d54",
        subtle: "#786f65",
        danger: "#b3382c",
        shadow: "0 1.5rem 4rem -1rem rgb(60 44 24 / .35), 0 .25rem 1rem rgb(60 44 24 / .12)",
    },
} as const;
export type Scheme = keyof typeof LOOKS;

const tokensOf = (scheme: Scheme): string =>
    Object.entries(LOOKS[scheme])
        .map(([name, value]) => `--${name}:var(--visitor-chat-${name},${value});`)
        .join("");

/** The tokens every part of the widget is drawn from, on the element itself. */
export const tokens = (config: Pick<WebchatPublicConfig, "accent">): string => {
    const accent = parseHex(config.accent) === undefined ? DEFAULT_ACCENT : config.accent;
    return `
:host{
all:initial;position:fixed;z-index:2147483000;width:0;height:0;
--accent:var(--visitor-chat-accent,${accent});
--on-accent:var(--visitor-chat-on-accent,${onAccent(accent, "#201c19")});
--action:var(--visitor-chat-action,var(--accent));
--action-shadow:var(--visitor-chat-action-shadow,inset 0 1px 0 rgb(255 255 255/.22),inset 0 -1px 0 rgb(0 0 0/.14));
--mono:var(--visitor-chat-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);
--ease:cubic-bezier(.22,1,.36,1);
${tokensOf("light")}
--accent-ink:color-mix(in oklab,var(--accent) 72%,var(--ink));
--wash:color-mix(in oklab,var(--ink) 7%,transparent);
font:400 14.5px/1.55 var(--font,system-ui,sans-serif);color:var(--ink);-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%;color-scheme:light}
:host([data-scheme=dark]){${tokensOf("dark")}color-scheme:dark}
*,*::before,*::after{box-sizing:border-box;margin:0}
[hidden]{display:none!important}
button{all:unset;box-sizing:border-box;cursor:pointer;-webkit-tap-highlight-color:transparent;touch-action:manipulation}
button:focus-visible,a:focus-visible,[tabindex]:focus-visible{outline:2px solid var(--accent-ink);outline-offset:2px}
button:disabled{cursor:default}
.glyph{display:block;flex:none;width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:square;stroke-linejoin:miter;stroke-miterlimit:2}
.glyph.filled{fill:currentColor;stroke:none}`;
};

// A page's ground as light or dark, from the first thing under its text that is painted at all.
const groundOf = (): Scheme | undefined => {
    for (const node of [document.body, document.documentElement]) {
        const [, r = "", g = "", b = "", a = "1"] = /^rgba?\(([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:[,/ ]+([\d.]+))?/.exec(getComputedStyle(node).backgroundColor) ?? [];
        if (r !== "" && Number(a) > 0.5) {
            return Number(r) * 0.299 + Number(g) * 0.587 + Number(b) * 0.114 < 128 ? "dark" : "light";
        }
    }
    return undefined;
};

/**
 * The scheme the page is drawn in: what its root says (`color-scheme`), else what its ground is, since most dark sites never
 * say so, else the visitor's system. 2026-12-31: on a site dark for everybody, a visitor whose system is light met a white
 * panel.
 */
const pageScheme = (): Scheme => {
    const said = getComputedStyle(document.documentElement).colorScheme.split(" ");
    const [light, dark] = [said.includes("light"), said.includes("dark")];
    if (light !== dark) {
        return dark ? "dark" : "light";
    }
    return groundOf() ?? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
};

// What a browser sets text in when nobody chose: the page made no choice to follow.
const UNCHOSEN = /^(?:"?times(?: new roman)?"?|serif)\b/i;

/** The page's own hand: its scheme, its typeface, and whether it brought a picture for the chat's sky and a mark. */
export const matchPage = (host: HTMLElement): void => {
    host.dataset["scheme"] = pageScheme();
    const own = getComputedStyle(host);
    const face = own.getPropertyValue("--visitor-chat-font").trim() || getComputedStyle(document.body).fontFamily;
    host.style.setProperty("--font", face === "" || UNCHOSEN.test(face) ? "system-ui,sans-serif" : face);
    host.toggleAttribute("data-pictured", !["", "none"].includes(own.getPropertyValue("--visitor-chat-scene").trim()));
    host.toggleAttribute("data-marked", !["", "none"].includes(own.getPropertyValue("--visitor-chat-mark").trim()));
};
