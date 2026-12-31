import { el } from "../dom.js";

/* WHAT THE PANEL OPENS ON: an evening over hills, in the owner's accent, or the page's own picture where its stylesheet names
   one (`--visitor-chat-scene`). Drawn, not fetched: three ridges and the light behind them. It sinks as the conversation
   starts, and what is left of it is the light over the head. */

const RIDGES = [
    "M0 92 38 74 71 84 118 52 163 79 201 60 247 86 296 58 338 77 400 48V260H0Z",
    "M0 138 44 118 96 134 141 104 192 131 243 112 301 141 352 119 400 136V260H0Z",
    "M0 186 57 163 109 181 170 156 231 184 289 165 347 187 400 171V260H0Z",
];

export const sky = (): HTMLElement => {
    const hills = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    hills.setAttribute("viewBox", "0 0 400 260");
    hills.setAttribute("preserveAspectRatio", "none");
    for (const [index, d] of RIDGES.entries()) {
        const ridge = document.createElementNS("http://www.w3.org/2000/svg", "path");
        ridge.setAttribute("d", d);
        ridge.setAttribute("class", `ridge-${index + 1}`);
        hills.append(ridge);
    }
    return el("div", { class: "sky", "aria-hidden": "true" }, el("div", { class: "sky-art" }, hills), el("div", { class: "dusk" }));
};
