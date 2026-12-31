import type { EmbedEndpoint } from "@intentic/sandbox-contract/embed";
import { el, glyph, glyphButton } from "../dom.js";
import { CLOSE, DOWNLOAD, FILE, PLAY } from "../glyphs.js";
import { fileUrl, type Thread } from "../transport.js";
import type { ShownFile } from "./model.js";
import type { Upload } from "./uploads.js";
import type { Words } from "./words.js";

/* A MESSAGE'S FILES, drawn: a picture as itself, a film or a recording to be played here, anything else by its name. The
   sandbox's are read by the browser's own loader, near the screen and kept, with the page named on the request (`crossorigin`),
   which is what the door lets them out for. */

const UNITS = ["B", "KB", "MB"] as const;
export const sizeOf = (bytes: number): string => {
    const step = bytes < 1_000 ? 0 : bytes < 1_000_000 ? 1 : 2;
    const value = bytes / 1_024 ** step;
    return `${value < 10 && step > 1 ? value.toFixed(1) : Math.round(value)} ${UNITS[step]}`;
};

export type Kind = "picture" | "film" | "sound" | "file";
export const kindOf = ({ type }: Pick<ShownFile, "type">): Kind =>
    /^image\/(?:png|jpeg|gif|webp|avif|bmp)$/.test(type) ? "picture" : type.startsWith("video/") ? "film" : type.startsWith("audio/") ? "sound" : "file";

export interface FilesHost {
    readonly words: Words;
    readonly endpoint: EmbedEndpoint;
    readonly thread: () => Thread;
    readonly view: (file: ShownFile, from: HTMLElement) => void;
}

/** Where a file is shown from: this browser's own copy while it has one. */
export const sourceOf = ({ upload, id }: ShownFile, { endpoint, thread }: Pick<FilesHost, "endpoint" | "thread">): string | undefined =>
    upload?.url ?? (id === undefined ? undefined : fileUrl(endpoint, thread(), id));

/** A file saved to the visitor's own computer: read here first, since a plain link names no page and is turned away. */
export const download = async (file: ShownFile, host: Pick<FilesHost, "endpoint" | "thread">): Promise<void> => {
    const source = sourceOf(file, host);
    if (source === undefined) {
        return;
    }
    const response = await fetch(source);
    if (!response.ok) {
        throw new Error(`${file.name}: ${response.status}`);
    }
    const url = URL.createObjectURL(await response.blob());
    el("a", { href: url, download: file.name }).click();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

// A ring that fills as a file goes, over the file itself.
const RING = 2 * Math.PI * 15;
const ring = (): SVGSVGElement => {
    const svg = glyph("M12 4a8 8 0 1 1 0 16a8 8 0 1 1 0-16", "ring");
    svg.setAttribute("viewBox", "0 0 36 36");
    svg.replaceChildren(
        ...["track", "done"].map((part) => {
            const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
            for (const [name, value] of Object.entries({ cx: 18, cy: 18, r: 15, class: part })) {
                circle.setAttribute(name, String(value));
            }
            return circle;
        }),
    );
    return svg;
};
const fill = (node: HTMLElement, upload: Upload | undefined): void => {
    const isGoing = upload !== undefined && upload.id === undefined && upload.problem === undefined;
    node.classList.toggle("going", isGoing);
    node.classList.toggle("wrong", upload?.problem !== undefined);
    // A little of it from the start: a ring at nothing reads as one that is stuck.
    node.style.setProperty("--left", String(RING * (1 - Math.max(0.04, upload?.progress ?? 1))));
};

const nameTile = (file: ShownFile, about: string, glyphPath = FILE): HTMLElement[] => [
    el("span", { class: "file-mark" }, glyph(glyphPath), ring()),
    el("span", { class: "file-words" }, el("span", { class: "file-name" }, file.name), el("span", { class: "file-size" }, about)),
];

const pictureTile = (file: ShownFile, host: FilesHost, isAlone: boolean): HTMLElement => {
    const { width = 4, height = 3 } = file;
    const image = el("img", { alt: file.name, src: sourceOf(file, host), crossorigin: file.upload?.url === undefined ? "anonymous" : undefined, loading: "lazy", decoding: "async", draggable: "false" });
    const tile = el("button", { type: "button", class: "picture", "aria-label": file.name, onclick: () => host.view(file, tile) }, image, ring());
    if (isAlone) {
        // Its place is held before it is there, no taller than half the panel and no smaller than a thumb.
        const ratio = Math.min(2.4, Math.max(0.6, width / height));
        tile.style.aspectRatio = String(ratio);
        tile.style.width = `min(100%,${Math.round(Math.min(280, Math.max(96, width), 260 * ratio))}px)`;
    }
    image.addEventListener("load", () => tile.classList.add("there"));
    image.addEventListener("error", () => tile.replaceWith(plainTile(file, host)));
    return tile;
};

const plainTile = (file: ShownFile, host: FilesHost): HTMLElement => {
    const isGone = file.gone === true;
    const tile = el("button", { type: "button", class: "file", disabled: isGone, title: file.name }, ...nameTile(file, isGone ? host.words.fileGone : sizeOf(file.size)));
    if (!isGone) {
        tile.append(glyph(DOWNLOAD, "file-save"));
        tile.addEventListener("click", () => {
            tile.classList.add("saving");
            // what went wrong is the file's own to say: it is not kept any more, or nobody is there
            void download(file, host)
                .catch(() => tile.classList.add("wrong"))
                .finally(() => tile.classList.remove("saving"));
        });
    }
    return tile;
};

// Played in place once it is asked for; until then it is a name, and none of its bytes are read.
const playedTile = (file: ShownFile, kind: "film" | "sound", host: FilesHost): HTMLElement => {
    const tile = el("button", { type: "button", class: "file", title: file.name }, ...nameTile(file, sizeOf(file.size), PLAY));
    tile.addEventListener("click", () => {
        const player = el(kind === "film" ? "video" : "audio", {
            class: "player",
            controls: true,
            autoplay: true,
            playsinline: true,
            src: sourceOf(file, host),
            crossorigin: file.upload?.url === undefined ? "anonymous" : undefined,
        });
        player.addEventListener("error", () => player.replaceWith(plainTile(file, host)));
        tile.replaceWith(player);
    });
    return tile;
};

const signature = (file: ShownFile): string => `${file.upload?.key ?? file.id}${file.gone === true ? "-" : ""}`;

/** The files of one message, drawn into `into` and kept in step: a picture that is there is not loaded again as it is sent. */
export const drawFiles = (into: HTMLElement, host: FilesHost) => {
    let drawn = "";
    return (files: readonly ShownFile[]): void => {
        const next = files.map(signature).join(",");
        if (next !== drawn) {
            drawn = next;
            const pictures = files.filter((file) => kindOf(file) === "picture" && file.gone !== true);
            into.classList.toggle("many", pictures.length > 1);
            into.replaceChildren(
                ...files.map((file) => {
                    const kind = file.gone === true ? "file" : kindOf(file);
                    return kind === "picture" ? pictureTile(file, host, pictures.length === 1) : kind === "file" ? plainTile(file, host) : playedTile(file, kind, host);
                }),
            );
        }
        for (const [index, file] of files.entries()) {
            const tile = into.children[index];
            if (tile instanceof HTMLElement) {
                fill(tile, file.upload);
            }
        }
    };
};

/** A file on the message being written: what it is, how far it is, and the way to leave it out. */
export const trayTile = (upload: Upload, words: Words, remove: () => void) => {
    const isPicture = upload.type.startsWith("image/") && upload.url !== undefined;
    const about = el("span", { class: "file-size" });
    const tile = el(
        "div",
        { class: isPicture ? "tray-picture" : "tray-file", title: upload.name },
        ...(isPicture ? [el("img", { src: upload.url, alt: upload.name }), ring()] : [el("span", { class: "file-mark" }, glyph(FILE), ring()), el("span", { class: "file-words" }, el("span", { class: "file-name" }, upload.name), about)]),
        glyphButton(CLOSE, `${words.remove}: ${upload.name}`, "tray-remove", remove),
    );
    return {
        node: tile as HTMLElement,
        update: (problem: string | undefined): void => {
            fill(tile, upload);
            about.textContent = problem ?? sizeOf(upload.size);
            tile.title = problem ?? upload.name;
        },
    };
};
