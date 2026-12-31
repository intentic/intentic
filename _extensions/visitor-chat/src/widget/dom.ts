/* HOW THE WIDGET MAKES ITS ELEMENTS: from parts, never from a string of markup, so what a visitor or an agent wrote is text
   wherever it is put, and a page that forbids `innerHTML` (Trusted Types) still gets its chat. */

export type Child = Node | string | undefined | false;

type Props = Readonly<Record<string, string | number | boolean | undefined | ((event: never) => void)>>;

/** An element: `on…` listens, `class` is its class, `true` a bare attribute, and what is undefined or false is left out. */
export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: readonly Child[]): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(props)) {
        if (typeof value === "function") {
            // SAFETY: the caller names the event beside the listener it wrote for it.
            node.addEventListener(name.slice(2), value as EventListener);
        } else if (value !== undefined && value !== false) {
            node.setAttribute(name, value === true ? "" : String(value));
        }
    }
    node.append(...children.filter((child): child is Node | string => child !== undefined && child !== false));
    return node;
};

const SVG = "http://www.w3.org/2000/svg";

/** One glyph (glyphs.ts) at the size its class gives it. */
export const glyph = (path: string, name = ""): SVGSVGElement => {
    const filled = path.startsWith("*");
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", `glyph${filled ? " filled" : ""}${name === "" ? "" : ` ${name}`}`);
    const line = document.createElementNS(SVG, "path");
    line.setAttribute("d", filled ? path.slice(1) : path);
    if (filled) {
        line.setAttribute("fill-rule", "evenodd");
    }
    svg.append(line);
    return svg;
};

/** A button that is a glyph: its name is for whoever cannot see it, and for the pointer that rests on it. */
export const glyphButton = (path: string, name: string, kind: string, press: (event: MouseEvent) => void): HTMLButtonElement =>
    el("button", { type: "button", class: kind, "aria-label": name, title: name, onclick: press }, glyph(path));

/** A sheet for a shadow root. A constructed one is no inline style, so a page's own policy on those has nothing to refuse. */
export const wear = (root: ShadowRoot, css: string): void => {
    try {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(css);
        root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    } catch {
        // a browser without constructed sheets takes the same one as an element
        root.prepend(el("style", {}, css));
    }
};
