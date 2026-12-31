import { FILE_BYTES_MAX, FILES_MAX, VISITOR_TEXT_MAX } from "../../limits.js";
import { el, glyph, glyphButton } from "../dom.js";
import { CLOSE, PAPERCLIP, PENCIL, REPLY, SEND } from "../glyphs.js";
import { sizeOf, trayTile } from "./files.js";
import { lineOf, nameOf } from "./message.js";
import type { Message } from "./model.js";
import type { Upload } from "./uploads.js";
import type { Words } from "./words.js";

/* WHERE A MESSAGE IS WRITTEN: its words, its files, what it answers or puts right, and the visitor's name where the owner asks
   for one. Never shut: what is sent while the sandbox is away goes out when it is back. */

// Pasted text this long is a log or a file somebody copied, and goes as one: whole, and not a wall in the conversation.
const PASTE_CHARACTERS = 3_000;
const PASTE_LINES = 60;

export interface ComposerHost {
    readonly words: Words;
    readonly asksName: boolean;
    readonly draft: string;
    readonly attach: (file: File) => Upload;
    readonly problemOf: (upload: Upload) => string | undefined;
    readonly send: (text: string, uploads: readonly Upload[], answers: number | undefined) => void;
    readonly reword: (message: Message, text: string) => void;
    readonly named: (name: string) => void;
    readonly writes: (draft: string) => void;
    /** The visitor's last message, where its words may still be changed. */
    readonly lastOwn: () => Message | undefined;
}

type About = { readonly kind: "reply" | "edit"; readonly message: Message };

export class Composer {
    readonly node: HTMLElement;
    readonly send: HTMLButtonElement;
    readonly disc = el("span", { class: "disc", "aria-hidden": "true" });
    /** The field's own ground, and everything in it that is read. */
    readonly well: HTMLElement;
    readonly words: readonly HTMLElement[];

    private readonly field: HTMLTextAreaElement;
    private readonly name: HTMLInputElement;
    private readonly nameRow: HTMLElement;
    private readonly tray = el("div", { class: "tray", hidden: true });
    private readonly about = el("div", { class: "about", hidden: true });
    private readonly problem = el("p", { class: "problem", role: "alert", hidden: true });
    private readonly picker: HTMLInputElement;
    private tiles = new Map<string, { readonly upload: Upload; readonly tile: ReturnType<typeof trayTile> }>();
    private subject: About | undefined;

    constructor(private readonly host: ComposerHost) {
        const { words } = host;
        this.field = el("textarea", {
            rows: 1,
            placeholder: words.write,
            "aria-label": words.write,
            enterkeyhint: "send",
            oninput: () => this.onInput(),
            onkeydown: (event: KeyboardEvent) => this.onKey(event),
            onpaste: (event: ClipboardEvent) => this.onPaste(event),
        });
        this.field.value = host.draft;
        this.name = el("input", { type: "text", name: "name", autocomplete: "name", maxlength: 80, placeholder: words.name, "aria-label": words.name, oninput: () => this.refresh(), onkeydown: (event: KeyboardEvent) => this.onNamed(event) });
        this.nameRow = el("div", { class: "name-row", hidden: !host.asksName }, this.name);
        this.picker = el("input", { type: "file", multiple: true, hidden: true, onchange: () => this.onPicked() });
        this.send = el("button", { type: "button", class: "send", "aria-label": words.send, title: words.send, onclick: () => this.submit() }, glyph(SEND));
        const attach = glyphButton(PAPERCLIP, words.attach, "attach", () => this.picker.click());
        const row = el("div", { class: "row" }, attach, this.field, el("span", { class: "send-seat" }, this.send, this.disc));
        this.well = el("div", { class: "well" }, this.nameRow, this.about, this.tray, row, this.picker);
        this.words = [this.nameRow, this.about, this.tray, attach, this.field];
        this.node = el("div", { class: "composer" }, this.problem, this.well);
        this.refresh();
    }

    focus(): void {
        (this.host.asksName && !this.nameRow.hidden && this.name.value === "" ? this.name : this.field).focus({ preventScroll: true });
    }

    /** Once it is on screen: a draft from before has its height. */
    fit(): void {
        this.field.style.height = "auto";
        this.field.style.height = `${this.field.scrollHeight}px`;
    }

    /** Files moved on, or the sandbox said something of one. */
    refresh(): void {
        for (const { upload, tile } of this.tiles.values()) {
            tile.update(this.host.problemOf(upload));
        }
        const uploads = [...this.tiles.values()].map(({ upload }) => upload);
        const isNamed = this.nameRow.hidden || this.name.value.trim() !== "";
        this.send.disabled = !isNamed || (this.field.value.trim() === "" && !uploads.some((upload) => upload.problem === undefined));
    }

    add(files: readonly File[]): void {
        const { words } = this.host;
        this.complain(undefined);
        for (const file of files) {
            if (file.size > FILE_BYTES_MAX) {
                this.complain(words.large(file.name, sizeOf(FILE_BYTES_MAX)));
            } else if (this.tiles.size >= FILES_MAX) {
                this.complain(words.many(FILES_MAX));
                break;
            } else if (file.size > 0) {
                const upload = this.host.attach(file);
                const tile = trayTile(upload, words, () => {
                    upload.cancel();
                    this.drop(upload);
                });
                this.tiles.set(upload.key, { upload, tile });
                this.tray.append(tile.node);
            }
        }
        this.tray.hidden = this.tiles.size === 0;
        this.refresh();
        this.field.focus({ preventScroll: true });
    }

    /** What the next message answers, or the one whose words are changed. */
    take(about: About | undefined): void {
        const { words } = this.host;
        if (this.subject?.kind === "edit" || about?.kind === "edit") {
            this.field.value = about?.kind === "edit" ? about.message.text : "";
            this.fit();
        }
        this.subject = about;
        this.about.hidden = about === undefined;
        if (about !== undefined) {
            const { kind, message } = about;
            this.about.replaceChildren(
                glyph(kind === "reply" ? REPLY : PENCIL),
                el("span", { class: "about-words" }, el("span", { class: "quoted-who" }, kind === "reply" ? words.replyingTo(nameOf(message, words)) : words.edit), el("span", { class: "quoted-line" }, lineOf(message))),
                glyphButton(CLOSE, words.cancel, "about-close", () => this.take(undefined)),
            );
            this.field.focus({ preventScroll: true });
        }
        this.refresh();
    }

    clear(): void {
        for (const { upload } of this.tiles.values()) {
            upload.cancel();
        }
        this.empty();
    }

    private empty(): void {
        this.field.value = "";
        this.tiles = new Map();
        this.tray.replaceChildren();
        this.tray.hidden = true;
        this.subject = undefined;
        this.about.hidden = true;
        this.complain(undefined);
        this.host.writes("");
        this.fit();
        this.refresh();
    }

    private drop(upload: Upload): void {
        this.tiles.get(upload.key)?.tile.node.remove();
        this.tiles.delete(upload.key);
        this.tray.hidden = this.tiles.size === 0;
        this.refresh();
    }
    private complain(problem: string | undefined): void {
        this.problem.hidden = problem === undefined;
        this.problem.textContent = problem ?? "";
    }

    private submit(): void {
        this.refresh();
        if (this.send.disabled) {
            this.focus();
            return;
        }
        const text = this.field.value.trim();
        const { subject } = this;
        if (!this.nameRow.hidden) {
            this.host.named(this.name.value.trim());
            this.nameRow.hidden = true;
            this.field.focus({ preventScroll: true });
        }
        if (subject?.kind === "edit") {
            this.host.reword(subject.message, text.slice(0, VISITOR_TEXT_MAX));
            this.empty();
            return;
        }
        // Longer than a message is kept whole at, what was typed goes as a file beside its first words, never cut inside an emoji.
        const isOver = text.length > VISITOR_TEXT_MAX;
        const opening = text.slice(0, 600).replace(/[\ud800-\udbff]$/u, "");
        const uploads = [...this.tiles.values()].map(({ upload }) => upload).filter((upload) => upload.problem === undefined);
        this.empty();
        this.host.send(isOver ? `${opening}…` : text, isOver ? [...uploads, this.host.attach(this.asFile(text))] : uploads, subject?.message.seq);
    }

    private asFile(text: string): File {
        return new File([text], `${this.host.words.pasted}.txt`, { type: "text/plain" });
    }

    private onInput(): void {
        this.fit();
        this.refresh();
        this.host.writes(this.subject?.kind === "edit" ? "" : this.field.value);
    }

    private onKey(event: KeyboardEvent): void {
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
            // Enter sends; Shift+Enter breaks the line. A phone's Enter has no Shift, and its keyboard says what it does.
            event.preventDefault();
            this.submit();
        } else if (event.key === "ArrowUp" && this.field.value === "" && this.subject === undefined) {
            const message = this.host.lastOwn();
            if (message !== undefined) {
                event.preventDefault();
                this.take({ kind: "edit", message });
            }
        } else if (event.key === "Escape" && this.subject !== undefined) {
            event.preventDefault();
            event.stopPropagation();
            this.take(undefined);
        }
    }

    private onPicked(): void {
        this.add([...(this.picker.files ?? [])]);
        this.picker.value = "";
    }

    private onNamed(event: KeyboardEvent): void {
        if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            if (this.field.value.trim() === "") {
                this.field.focus({ preventScroll: true });
            } else {
                this.submit();
            }
        }
    }

    private onPaste(event: ClipboardEvent): void {
        const files = [...(event.clipboardData?.files ?? [])];
        const text = event.clipboardData?.getData("text/plain") ?? "";
        if (files.length > 0 && text === "") {
            event.preventDefault();
            this.add(files);
        } else if (text.length > PASTE_CHARACTERS || text.split("\n", PASTE_LINES + 1).length > PASTE_LINES) {
            event.preventDefault();
            this.add([this.asFile(text)]);
        }
    }
}
