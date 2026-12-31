import { el, glyphButton } from "../dom.js";
import { CHEVRON_LEFT, CHEVRON_RIGHT, CLOSE, DOWNLOAD } from "../glyphs.js";
import { download, type FilesHost, sourceOf } from "./files.js";
import type { ShownFile } from "./model.js";
import { EASE, isStill } from "./motion.js";

/* A PICTURE SEEN WHOLE, over the page: it grows out of its place in the conversation and goes back into it. */

export interface Viewer {
    readonly node: HTMLElement;
    readonly show: (file: ShownFile, pictures: readonly ShownFile[], from: HTMLElement) => void;
}

const GROW_MS = 340;

export const createViewer = (host: Pick<FilesHost, "words" | "endpoint" | "thread">): Viewer => {
    const { words } = host;
    const image = el("img", { class: "viewer-picture", alt: "", crossorigin: "anonymous" });
    const name = el("span", { class: "viewer-name" });
    const previous = glyphButton(CHEVRON_LEFT, words.previous, "viewer-step before", () => turn(-1));
    const next = glyphButton(CHEVRON_RIGHT, words.next, "viewer-step after", () => turn(1));
    const node = el(
        "div",
        { class: "viewer", role: "dialog", "aria-modal": "true", hidden: true, tabindex: -1 },
        el("div", { class: "viewer-ground" }),
        image,
        el(
            "div",
            { class: "viewer-bar" },
            name,
            // it is on screen already; one that cannot be saved stays there
            glyphButton(DOWNLOAD, words.download, "head-button", () => void (shown === undefined ? undefined : download(shown, host).catch(() => undefined))),
            glyphButton(CLOSE, words.close, "head-button", () => close()),
        ),
        previous,
        next,
    );

    let shown: ShownFile | undefined;
    let all: readonly ShownFile[] = [];
    let origin: HTMLElement | undefined;

    const put = (file: ShownFile): void => {
        shown = file;
        name.textContent = file.name;
        const source = sourceOf(file, host) ?? "";
        // One of this browser's own names no page, and is not asked to.
        image.crossOrigin = file.upload?.url === undefined ? "anonymous" : null;
        image.src = source;
        image.alt = file.name;
        image.width = file.width ?? 0;
        image.height = file.height ?? 0;
        if (file.width === undefined) {
            image.removeAttribute("width");
            image.removeAttribute("height");
        }
        const at = all.indexOf(file);
        previous.hidden = at <= 0;
        next.hidden = at === -1 || at >= all.length - 1;
    };
    const turn = (by: 1 | -1): void => {
        const file = shown === undefined ? undefined : all[all.indexOf(shown) + by];
        if (file !== undefined) {
            put(file);
            // It goes back to where the first one came from only if it is that one.
            origin = undefined;
        }
    };

    // From its thumb's own cut of it to the whole, or back.
    const grow = (from: HTMLElement, back: boolean): Promise<unknown> => {
        const [small, large] = [from.getBoundingClientRect(), image.getBoundingClientRect()];
        if (isStill() || typeof image.animate !== "function" || large.width === 0 || small.width === 0) {
            return Promise.resolve();
        }
        const scale = Math.max(small.width / large.width, small.height / large.height);
        const [x, y] = [small.left + small.width / 2 - (large.left + large.width / 2), small.top + small.height / 2 - (large.top + large.height / 2)];
        const [cutX, cutY] = [(large.width - small.width / scale) / 2, (large.height - small.height / scale) / 2];
        const timing = { duration: GROW_MS, easing: EASE, direction: back ? "reverse" : "normal", fill: "backwards" } as const;
        node.querySelector(".viewer-ground")?.animate({ opacity: [0, 1] }, timing);
        node.querySelector(".viewer-bar")?.animate({ opacity: [0, 0, 1] }, timing);
        return image.animate({ transform: [`translate(${x}px,${y}px) scale(${scale})`, "none"], clipPath: [`inset(${cutY}px ${cutX}px round ${12 / scale}px)`, "inset(0 round 0)"] }, timing).finished;
    };

    const close = (): void => {
        const from = origin?.isConnected === true ? origin : undefined;
        const ends = (): void => {
            node.hidden = true;
            image.removeAttribute("src");
            from?.classList.remove("lifted");
            from?.focus({ preventScroll: true });
        };
        // a page that stops it halfway has it closed all the same
        void (from === undefined ? Promise.resolve() : grow(from, true)).then(ends, ends);
    };

    node.addEventListener("click", (event) => {
        if (event.target === node || (event.target instanceof Element && event.target.matches(".viewer-ground,.viewer-picture"))) {
            close();
        }
    });
    node.addEventListener("keydown", (event) => {
        event.stopPropagation();
        if (event.key === "Escape") {
            close();
        } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            turn(event.key === "ArrowLeft" ? -1 : 1);
        } else if (event.key === "Tab") {
            // The page under it is not to be reached from it.
            const stops = [...node.querySelectorAll<HTMLElement>("button:not([hidden])")];
            const at = stops.indexOf(node.getRootNode() instanceof ShadowRoot ? ((node.getRootNode() as ShadowRoot).activeElement as HTMLElement) : stops[0]!);
            event.preventDefault();
            stops[(at + (event.shiftKey ? stops.length - 1 : 1)) % stops.length]?.focus();
        }
    });

    return {
        node,
        show: (file, pictures, from) => {
            all = pictures;
            origin = from;
            put(file);
            node.hidden = false;
            node.focus({ preventScroll: true });
            from.classList.add("lifted");
            const start = (): void => {
                // it stands whole where the browser would not move it
                void grow(from, false).catch(() => undefined);
            };
            if (file.width !== undefined || image.complete) {
                start();
            } else {
                image.addEventListener("load", start, { once: true });
            }
        },
    };
};
