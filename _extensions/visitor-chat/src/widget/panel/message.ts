import { el, glyph } from "../dom.js";
import { ALERT, CHECK, CHECKS, CLOCK, ROBOT, USER } from "../glyphs.js";
import { drawFiles, type FilesHost } from "./files.js";
import { markdown, soFar, typed } from "./markdown.js";
import { isOwn, type Message, type Placed } from "./model.js";

/* ONE MESSAGE, drawn once and kept in step with what it says. What answers here is prose under its writer's name, wide enough
   for a table; what the visitor wrote is a bubble on their side, with when it went and how far it got. */

export interface MessageHost extends FilesHost {
    readonly find: (seq: number) => Message | undefined;
    readonly goTo: (seq: number) => void;
    /** The last message somebody there has read. */
    readonly readUpTo: () => number;
    readonly react: (message: Message, emoji: string) => void;
    readonly again: (id: string) => void;
    readonly discard: (id: string) => void;
}

// Taller than this, what the visitor wrote is cut to be opened: a pasted log is there, and not all there is to see.
const LONG_LINES = 16;
const LINE_CHARACTERS = 44;
const isLong = (text: string): boolean => text.split("\n").reduce((lines, line) => lines + Math.max(1, Math.ceil(line.length / LINE_CHARACTERS)), 0) > LONG_LINES;

// In the language of the visitor's own browser, which no kit is here to know.
// allow(format-tiers): this bundle stands on a stranger's page and carries no kit
const clock = new Intl.DateTimeFormat(navigator.language, { hour: "numeric", minute: "2-digit" });
// allow(format-tiers): as above
const day = new Intl.DateTimeFormat(navigator.language, { weekday: "long", day: "numeric", month: "long" });
// allow(format-tiers): as above
const exact = new Intl.DateTimeFormat(navigator.language, { dateStyle: "medium", timeStyle: "short" });

const timeOf = (at: number): HTMLElement => el("time", { datetime: new Date(at).toISOString(), title: exact.format(at) }, clock.format(at));

export const faceOf = (from: "agent" | "person"): HTMLElement => el("span", { class: `face ${from}` }, glyph(from === "agent" ? ROBOT : USER));

/** Who a message is from, as the panel names them. */
export const nameOf = ({ from }: Pick<Message, "from">, { byAi, byPerson, you }: MessageHost["words"]): string => (from === "visitor" ? you : from === "agent" ? byAi : byPerson);
/** A message as one line: its words, or what it carries. */
export const lineOf = ({ text, files }: Pick<Message, "text" | "files">): string => text.replaceAll(/[*_`#>]+/g, "").replaceAll(/\s+/g, " ").trim().slice(0, 140) || files.map((file) => file.name).join(", ");

export class MessageView {
    readonly node: HTMLElement;
    /** What moves under the finger, and what the actions stand on. */
    readonly hold: HTMLElement;
    message!: Message;

    private readonly bubble = el("div", { class: "bubble" });
    private readonly quote = el("button", { type: "button", class: "quoted", hidden: true });
    private readonly words = el("div", { class: "words" });
    private readonly whole: HTMLButtonElement;
    private readonly files = el("div", { class: "files" });
    private readonly worn = el("div", { class: "worn" });
    private readonly head = el("header", { class: "who" });
    private readonly heading = el("p", { class: "day", hidden: true });
    private readonly foot = el("footer", { class: "meta" });

    private readonly drawWords: (text: string) => void;
    private readonly drawFiles: (files: Message["files"]) => void;
    private last: Partial<Message> & { readonly foot?: string; readonly head?: string } = {};

    constructor(
        { from }: Message,
        private readonly host: MessageHost,
    ) {
        this.whole = el("button", { type: "button", class: "whole", hidden: true, onclick: () => this.unfold() }, host.words.whole);
        this.quote.addEventListener("click", () => this.message.answers !== undefined && this.host.goTo(this.message.answers));
        this.bubble.append(this.quote, this.words, this.whole);
        this.hold = el("div", { class: "hold" }, this.bubble, this.files, this.worn);
        this.node = el("article", { class: `msg ${from}`, tabindex: -1 }, this.heading, this.head, this.hold, this.foot);
        this.drawWords = from === "visitor" ? (text) => typed(this.words, text, host.words) : markdown(this.words, host.words);
        this.drawFiles = drawFiles(this.files, host);
    }

    update({ message, opens, ends, day: turns }: Placed): void {
        const { last, host } = this;
        this.message = message;
        this.node.classList.toggle("opens", opens);
        this.node.classList.toggle("ends", ends);
        this.node.dataset["standing"] = message.standing;
        if (message.seq !== undefined) {
            this.node.dataset["seq"] = String(message.seq);
        }
        this.heading.hidden = !turns;
        if (turns && this.heading.textContent === "") {
            this.heading.textContent = dayName(message.at, host.words);
        }
        if (last.text !== message.text || last.standing !== message.standing) {
            this.drawWords(message.standing === "live" ? soFar(message.text) : message.text);
            const long = isOwn(message) && isLong(message.text);
            this.words.classList.toggle("long", long);
            this.whole.hidden = !long;
        }
        this.bubble.hidden = message.text === "" && message.answers === undefined;
        if (last.answers !== message.answers) {
            this.drawQuote(message.answers);
        }
        // A file on its way changes where it stands, on the same object.
        if (last.files !== message.files || message.files.some((file) => file.upload !== undefined)) {
            this.drawFiles(message.files);
        }
        if (last.reactions !== message.reactions) {
            this.drawWorn(message);
        }
        const [head, foot] = [opens && !isOwn(message) ? `${message.from}${message.at}` : "", this.footOf(message, ends)];
        if (last.head !== head) {
            this.head.replaceChildren(...(head === "" || message.from === "visitor" ? [] : [faceOf(message.from), el("span", { class: "name" }, nameOf(message, host.words)), timeOf(message.at)]));
        }
        if (last.foot !== foot) {
            this.drawFoot(message, ends);
        }
        this.last = { ...message, head, foot };
    }

    // What a foot would say, as one value to tell a change by.
    private footOf({ standing, why, seq, edited }: Message, ends: boolean): string {
        return [standing, why, ends, edited, seq !== undefined && seq <= this.host.readUpTo()].join(",");
    }
    private drawFoot(message: Message, ends: boolean): void {
        const { words, again, discard } = this.host;
        const { standing, why, edited, at, seq, id } = message;
        const mark = edited === undefined ? undefined : el("span", {}, words.edited);
        if (!isOwn(message)) {
            this.foot.replaceChildren(...(mark === undefined ? [] : [mark]));
            return;
        }
        if (standing === "failed") {
            this.foot.replaceChildren(
                el("span", { class: "why" }, glyph(ALERT), why ?? words.refused.other),
                el("button", { type: "button", class: "word", onclick: () => again(id) }, words.again),
                el("button", { type: "button", class: "word", onclick: () => discard(id) }, words.remove),
            );
            return;
        }
        if (!ends && mark === undefined) {
            this.foot.replaceChildren();
            return;
        }
        const isRead = seq !== undefined && seq <= this.host.readUpTo();
        const isWaiting = standing !== "kept";
        const tick = isWaiting ? glyph(CLOCK, "tick") : glyph(isRead ? CHECKS : CHECK, isRead ? "tick read" : "tick");
        tick.setAttribute("role", "img");
        tick.removeAttribute("aria-hidden");
        tick.setAttribute("aria-label", isWaiting ? words.held : isRead ? words.read : words.sent);
        this.foot.replaceChildren(...(mark === undefined ? [] : [mark]), timeOf(at), tick);
    }

    private drawQuote(answers: number | undefined): void {
        const quoted = answers === undefined ? undefined : this.host.find(answers);
        this.quote.hidden = quoted === undefined;
        if (quoted !== undefined) {
            this.quote.replaceChildren(el("span", { class: "quoted-who" }, nameOf(quoted, this.host.words)), el("span", { class: "quoted-line" }, lineOf(quoted)));
        }
    }

    private drawWorn(message: Message): void {
        const { visitor = [], team = [] } = message.reactions ?? {};
        const before = new Set([...this.worn.children].map((node) => node.getAttribute("data-emoji")));
        this.worn.replaceChildren(
            ...[...new Set([...team, ...visitor])].map((emoji) => {
                const [mine, theirs] = [visitor.includes(emoji), team.includes(emoji)];
                return el(
                    "button",
                    { type: "button", class: `reaction${mine ? " mine" : ""}${before.has(emoji) ? "" : " fresh"}`, "data-emoji": emoji, "aria-pressed": String(mine), onclick: () => this.host.react(this.message, emoji) },
                    emoji,
                    mine && theirs ? el("span", {}, "2") : undefined,
                );
            }),
        );
    }

    private unfold(): void {
        const open = this.words.classList.toggle("long");
        this.whole.textContent = open ? this.host.words.whole : this.host.words.less;
    }
}

const dayName = (at: number, { today, yesterday }: MessageHost["words"]): string => {
    const [then, now] = [new Date(at).toDateString(), new Date()];
    const before = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString();
    return then === now.toDateString() ? today : then === before ? yesterday : day.format(at);
};
