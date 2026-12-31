import { el, glyph } from "../dom.js";
import { ARROW_DOWN } from "../glyphs.js";
import { faceOf, type MessageHost, MessageView } from "./message.js";
import { isOwn, type Message, placed } from "./model.js";
import { appear, createGlide, rise } from "./motion.js";
import type { Notice } from "./talk.js";

/* THE CONVERSATION'S COLUMN: every message in it once, in order, held at the newest while the reader is there and left where
   they scrolled to otherwise. */

// This near the end counts as there.
const NEAR = 48;

export interface LogHost extends Omit<MessageHost, "find" | "goTo"> {
    readonly messages: () => readonly Message[];
}

export interface LogState {
    readonly messages: readonly Message[];
    readonly writer: "agent" | "person" | undefined;
    readonly notice: Notice | undefined;
}

export class Log {
    readonly node: HTMLElement;
    /** Back to the newest, with how many came meanwhile. */
    readonly jump: HTMLButtonElement;
    readonly views = new Map<string, MessageView>();

    private readonly column: HTMLElement;
    private readonly tail = el("div", { class: "tail", role: "status" });
    private readonly missed = el("span", {});
    private readonly glide: (by: number) => void;
    private readonly host: MessageHost;
    private readonly watched: ResizeObserver | undefined;
    private isPinned = true;
    private isDrawn = false;
    private tailSays = "";
    private seenLast = 0;
    private lastTop = 0;

    constructor(
        opening: HTMLElement,
        private readonly outer: LogHost,
    ) {
        this.host = { ...outer, find: (seq) => outer.messages().find((message) => message.seq === seq), goTo: (seq) => this.goTo(seq) };
        this.column = el("div", { class: "column" }, opening, this.tail);
        this.node = el("div", { class: "log", role: "log", "aria-live": "polite", tabindex: -1 }, el("div", { class: "flow" }, this.column));
        this.jump = el("button", { type: "button", class: "jump", hidden: true, "aria-label": outer.words.latest, title: outer.words.latest, onclick: () => this.toEnd(true) }, glyph(ARROW_DOWN), this.missed);
        this.glide = createGlide(this.column);
        this.node.addEventListener("scroll", () => this.onScroll(), { passive: true });
        this.node.addEventListener("keydown", (event) => this.onKey(event));
        // The composer grew, the window did, or a picture came in: whoever was at the end still is.
        this.watched = typeof ResizeObserver === "function" ? new ResizeObserver(() => this.isPinned && this.toEnd()) : undefined;
        this.watched?.observe(this.node);
    }

    draw({ messages, writer, notice }: LogState): void {
        const wasDrawn = this.isDrawn;
        const anchor = messages.findLast((message) => this.views.has(message.id));
        const anchored = anchor === undefined ? undefined : this.views.get(anchor.id)?.node;
        const before = anchored?.getBoundingClientRect().top;
        const fresh: MessageView[] = [];

        const kept = new Set(messages.map((message) => message.id));
        for (const [id, view] of this.views) {
            if (!kept.has(id)) {
                view.node.remove();
                this.views.delete(id);
            }
        }
        let after: Element = this.column.firstElementChild!;
        for (const each of placed(messages)) {
            const known = this.views.get(each.message.id);
            const view = known ?? new MessageView(each.message, this.host);
            view.update(each);
            if (known === undefined) {
                this.views.set(each.message.id, view);
                fresh.push(view);
            }
            if (after.nextElementSibling !== view.node) {
                after.after(view.node);
            }
            after = view.node;
            view.node.tabIndex = -1;
        }
        if (after instanceof HTMLElement && after.classList.contains("msg")) {
            // The newest is where the keyboard comes in.
            after.tabIndex = 0;
        }
        this.drawTail(writer, notice, messages);
        this.isDrawn = true;

        const sent = fresh.find((view) => isOwn(view.message) && view.message.seq === undefined);
        if (sent !== undefined || !wasDrawn) {
            this.isPinned = true;
        }
        if (this.isPinned) {
            this.node.scrollTop = this.node.scrollHeight;
        }
        const last = messages.at(-1)?.seq ?? 0;
        if (this.isPinned) {
            this.seenLast = last;
        }
        this.drawJump(messages);
        if (!wasDrawn) {
            return;
        }
        const moved = anchored === undefined || before === undefined ? 0 : before - anchored.getBoundingClientRect().top;
        if (this.isPinned) {
            this.glide(moved);
        }
        for (const view of fresh) {
            // With the column full, what is new comes up with everything over it. With room left, it goes to its place alone.
            if (view === sent) {
                rise(view.node, this.node.getBoundingClientRect().bottom - view.node.getBoundingClientRect().top + moved);
            } else if (view.message.standing !== "live") {
                appear(view.node);
            }
        }
    }

    toEnd(smooth = false): void {
        this.isPinned = true;
        if (smooth) {
            this.node.scrollTo({ top: this.node.scrollHeight, behavior: "smooth" });
        } else {
            this.node.scrollTop = this.node.scrollHeight;
        }
    }

    goTo(seq: number): void {
        const view = [...this.views.values()].find(({ message }) => message.seq === seq);
        if (view !== undefined) {
            this.isPinned = false;
            view.node.scrollIntoView({ block: "center", behavior: "smooth" });
            view.node.classList.remove("found");
            void view.node.offsetWidth;
            view.node.classList.add("found");
        }
    }

    viewOf(target: EventTarget | null): MessageView | undefined {
        const node = target instanceof Element ? target.closest(".msg") : null;
        return node === null ? undefined : [...this.views.values()].find((view) => view.node === node);
    }

    dispose(): void {
        this.watched?.disconnect();
    }

    // Who is at it stands where their message will, under the same name, so the message only has to be written in.
    private drawTail(writer: LogState["writer"], notice: Notice | undefined, messages: readonly Message[]): void {
        const { words } = this.host;
        const says = writer ?? (notice === undefined ? "" : `${notice.kind}:${notice.text}`);
        const isRun = writer !== undefined && messages.at(-1)?.from === writer;
        this.tail.className = `tail${writer === undefined ? (notice === undefined ? "" : ` ${notice.kind}`) : isRun ? " writes run" : " writes"}`;
        if (says === this.tailSays) {
            return;
        }
        this.tailSays = says;
        if (writer !== undefined) {
            const who = writer === "agent" ? words.byAi : words.byPerson;
            this.tail.setAttribute("aria-label", words.writing(who));
            this.tail.replaceChildren(faceOf(writer), el("span", { class: "name" }, who), el("span", { class: "dots" }, el("i"), el("i"), el("i")));
        } else {
            this.tail.removeAttribute("aria-label");
            this.tail.replaceChildren(...(notice === undefined ? [] : [notice.text]));
        }
    }

    private drawJump(messages: readonly Message[]): void {
        const missed = messages.filter((message) => !isOwn(message) && (message.seq ?? 0) > this.seenLast).length;
        this.jump.hidden = this.isPinned;
        this.missed.textContent = missed === 0 ? "" : String(missed);
        this.jump.classList.toggle("news", missed > 0);
    }

    private onScroll(): void {
        const { scrollTop, scrollHeight, clientHeight } = this.node;
        // Left by scrolling up from it and by nothing else: what is written under the reader leaves them where they were, at the end.
        const next = scrollHeight - scrollTop - clientHeight < NEAR || (this.isPinned && scrollTop >= this.lastTop - 1);
        this.lastTop = scrollTop;
        if (next !== this.isPinned) {
            this.isPinned = next;
            const messages = this.outer.messages();
            if (next) {
                this.seenLast = messages.at(-1)?.seq ?? this.seenLast;
            }
            this.drawJump(messages);
        }
    }

    // One stop for the keyboard, and the arrows from message to message in it.
    private onKey(event: KeyboardEvent): void {
        const view = event.key === "ArrowUp" || event.key === "ArrowDown" ? this.viewOf(event.target) : undefined;
        if (view === undefined || view.node !== event.target) {
            return;
        }
        const next = event.key === "ArrowUp" ? view.node.previousElementSibling : view.node.nextElementSibling;
        if (next instanceof HTMLElement && next.classList.contains("msg")) {
            event.preventDefault();
            next.focus();
        }
    }
}
