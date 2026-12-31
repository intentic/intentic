import { REACTIONS } from "../../limits.js";
import { el, glyph, glyphButton } from "../dom.js";
import { COPY, PENCIL, REPLY, SMILE } from "../glyphs.js";
import { copying } from "./markdown.js";
import type { MessageView } from "./message.js";
import type { Message } from "./model.js";
import type { Words } from "./words.js";

/* WHAT CAN BE DONE WITH A MESSAGE: react, answer it, copy it, put its words right. One bar for the whole conversation, which
   goes to the message the pointer or the keyboard is on; on a phone the same things on a sheet, under a finger that stays,
   and a pull to the side to answer. */

const QUICK = REACTIONS.slice(0, 3);
const HOLD_MS = 420;
// How far a pull goes before it means an answer, and the most it moves.
const PULL = 52;
const PULL_MOST = 76;

const isWide = (target: EventTarget | null): boolean => {
    const box = target instanceof Element ? target.closest("pre, .table") : null;
    return box !== null && box.scrollWidth > box.clientWidth;
};

export interface ActionsHost {
    readonly words: Words;
    readonly log: HTMLElement;
    readonly viewOf: (target: EventTarget | null) => MessageView | undefined;
    readonly react: (message: Message, emoji: string) => void;
    readonly reply: (message: Message) => void;
    readonly edit: (message: Message) => void;
    readonly canEdit: (message: Message) => boolean;
}

export const createActions = ({ words, log, viewOf, react, reply, edit, canEdit }: ActionsHost): { readonly sheet: HTMLElement } => {
    let on: MessageView | undefined;
    const message = (): Message | undefined => on?.message;
    const about = (act: (message: Message) => void) => (): void => {
        const current = message();
        if (current !== undefined) {
            act(current);
        }
    };
    const emoji = (each: string, then: () => void): HTMLButtonElement => {
        const onclick = (): void => {
            about((current) => react(current, each))();
            then();
        };
        return el("button", { type: "button", class: "emoji", "aria-label": `${words.react}: ${each}`, onclick }, each);
    };

    /* THE BAR */
    const edits = glyphButton(PENCIL, words.edit, "act", about(edit));
    const copies = copying(words, () => message()?.text ?? "", "act");
    const answers = glyphButton(REPLY, words.reply, "act", about(reply));
    const more = glyphButton(SMILE, words.react, "act", () => bar.classList.toggle("wide"));
    const bar = el(
        "div",
        { class: "bar", role: "toolbar" },
        el("span", { class: "emojis" }, ...REACTIONS.map((each) => emoji(each, () => bar.classList.remove("wide")))),
        more,
        el("span", { class: "acts" }, answers, copies, edits),
    );
    for (const [index, each] of [...bar.querySelectorAll(".emoji")].entries()) {
        each.classList.toggle("rare", index >= QUICK.length);
    }
    const fit = (current: Message): void => {
        const isThere = current.seq !== undefined;
        bar.classList.toggle("quiet", !isThere);
        answers.hidden = !isThere;
        copies.hidden = current.text === "";
        edits.hidden = !canEdit(current);
    };
    const go = (view: MessageView | undefined): void => {
        if (view === on || view === undefined) {
            return;
        }
        on = view;
        bar.classList.remove("wide");
        fit(view.message);
        view.hold.append(bar);
    };
    const leave = (): void => {
        on = undefined;
        bar.remove();
    };
    log.addEventListener("pointerover", (event) => event.pointerType === "mouse" && go(viewOf(event.target)));
    log.addEventListener("pointerleave", (event) => event.pointerType === "mouse" && leave());
    log.addEventListener("focusin", (event) => event.target instanceof HTMLElement && event.target.matches(":focus-visible") && go(viewOf(event.target)));

    /* THE SHEET */
    const ends = (): void => {
        sheet.hidden = true;
        on?.node.classList.remove("held");
        on = undefined;
    };
    const row = (path: string, name: string, act: (message: Message) => void): HTMLButtonElement => {
        const onclick = (): void => {
            about(act)();
            ends();
        };
        return el("button", { type: "button", class: "sheet-row", onclick }, glyph(path), name);
    };
    const rows = {
        reply: row(REPLY, words.reply, reply),
        // a page that may not use the clipboard has the words there to be held and selected
        copy: row(COPY, words.copy, (current) => void navigator.clipboard.writeText(current.text).catch(() => undefined)),
        edit: row(PENCIL, words.edit, edit),
    };
    const sheet = el(
        "div",
        { class: "sheet", hidden: true, onclick: (event: MouseEvent) => event.target === sheet && ends() },
        el("div", { class: "sheet-card", role: "menu" }, el("div", { class: "sheet-emojis" }, ...REACTIONS.map((each) => emoji(each, ends))), rows.reply, rows.copy, rows.edit),
    );
    const open = (view: MessageView): void => {
        on = view;
        const { message: current } = view;
        sheet.firstElementChild?.firstElementChild?.toggleAttribute("hidden", current.seq === undefined);
        rows.reply.hidden = current.seq === undefined;
        rows.copy.hidden = current.text === "";
        rows.edit.hidden = !canEdit(current);
        view.node.classList.add("held");
        sheet.hidden = false;
    };

    /* THE FINGER */
    let touch: { readonly view: MessageView; readonly x: number; readonly y: number; readonly timer: number; readonly isFixed: boolean; pull: number; isPull: boolean } | undefined;
    const release = (): void => {
        if (touch === undefined) {
            return;
        }
        window.clearTimeout(touch.timer);
        const { view, pull } = touch;
        view.hold.style.transition = "transform .25s cubic-bezier(.22,1,.36,1)";
        view.hold.style.transform = "";
        view.node.style.removeProperty("--pull");
        if (pull >= PULL) {
            reply(view.message);
        }
        touch = undefined;
    };
    log.addEventListener("pointerdown", (event) => {
        const view = event.pointerType === "mouse" ? undefined : viewOf(event.target);
        if (view === undefined) {
            return;
        }
        view.hold.style.transition = "";
        touch = {
            view,
            x: event.clientX,
            y: event.clientY,
            // What scrolls sideways under the finger does that instead, and one that is not there yet cannot be answered.
            isFixed: view.message.seq === undefined || isWide(event.target),
            pull: 0,
            isPull: false,
            timer: window.setTimeout(() => {
                release();
                open(view);
                navigator.vibrate?.(8);
            }, HOLD_MS),
        };
    });
    log.addEventListener("pointermove", (event) => {
        if (touch === undefined || event.pointerType === "mouse") {
            return;
        }
        const [x, y] = [event.clientX - touch.x, event.clientY - touch.y];
        if (Math.hypot(x, y) > 10) {
            window.clearTimeout(touch.timer);
        }
        touch.isPull ||= x > 12 && x > Math.abs(y) * 1.6 && !touch.isFixed;
        if (touch.isPull) {
            // It gives less the further it is pulled, and follows the finger back.
            touch.pull = Math.max(0, Math.min(PULL_MOST, x < PULL ? x : PULL + (x - PULL) * 0.3));
            touch.view.hold.style.transform = `translateX(${touch.pull}px)`;
            touch.view.node.style.setProperty("--pull", String(Math.min(1, touch.pull / PULL)));
        }
    });
    log.addEventListener("pointerup", release);
    log.addEventListener("pointercancel", release);
    // The sheet is what a held finger opens here; what is selected with it is the sheet's Copy.
    log.addEventListener("contextmenu", (event) => touch !== undefined && event.preventDefault());

    return { sheet };
};
