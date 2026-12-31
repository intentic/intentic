import { el, glyph, glyphButton } from "../dom.js";
import { CLOSE, COMPRESS, EXPAND, PLUS } from "../glyphs.js";
import type { PanelHost } from "../host.js";
import { storedDisplayName, storeDisplayName, storeDraft, storedDraft } from "../identity.js";
import { matchPage } from "../theme.js";
import { createActions } from "./actions.js";
import { Composer } from "./composer.js";
import { type FilesHost, kindOf } from "./files.js";
import type { GateView } from "./gates.js";
import { Log } from "./log.js";
import { createOpening, createResize } from "./motion.js";
import { sky } from "./sky.js";
import type { Talk } from "./talk.js";
import { createViewer } from "./viewer.js";
import { disclosureOf, type Words } from "./words.js";

/* THE PANEL, put together: a sky with the site's greeting in it, the conversation under that, and where one is written at the
   foot. Built the first time somebody opens it. */

// Target of the "powered by" link; often the only Intentic surface a visitor sees.
const INTENTIC_URL = "https://intentic.dev";
const PHONE = "(max-width: 520px)";

export interface PanelView {
    readonly draw: () => void;
    /** More of an answer, with the next frame. */
    readonly drawSoon: () => void;
    readonly toggle: (open: boolean) => void;
    readonly dispose: () => void;
}

export const createGate = ({ element }: Pick<PanelHost, "element">, words: Words): GateView & { readonly node: HTMLElement } => {
    // A third party's frame has to stand in the page's own document: shown in here, and kept out there.
    const target = el("div", { slot: "gate" });
    element.append(target);
    const note = el("p", {});
    const node = el("div", { class: "gate", role: "status", hidden: true, "aria-label": words.check }, note, el("slot", { name: "gate" }));
    return {
        node,
        target,
        show: (text) => {
            note.textContent = text;
            node.hidden = false;
        },
        hide: () => {
            node.hidden = true;
            target.replaceChildren();
        },
    };
};

export const createView = (host: PanelHost, talk: Talk, words: Words, gate: ReturnType<typeof createGate>): PanelView => {
    const { root, launcher, config, endpoint } = host;
    const { automationId } = config;
    const thread = (): ReturnType<Talk["whose"]> => talk.whose();

    const viewer = createViewer({ words, endpoint, thread });
    const files: FilesHost = {
        words,
        endpoint,
        thread,
        view: (file, from) =>
            viewer.show(
                file,
                talk.messages.flatMap((message) => message.files.filter((each) => kindOf(each) === "picture" && each.gone !== true)),
                from,
            ),
    };
    const disclosure = disclosureOf(config, words);
    const opening = el(
        "div",
        { class: "opening" },
        config.greeting === "" ? undefined : el("p", { class: "greeting" }, config.greeting),
        disclosure === undefined ? undefined : el("p", { class: "ai-disclosure", id: "ai-disclosure" }, disclosure),
    );
    const log = new Log(opening, {
        ...files,
        messages: () => talk.messages,
        readUpTo: () => talk.readUpTo,
        react: (message, emoji) => talk.react(message, emoji),
        again: (id) => talk.again(id),
        discard: (id) => talk.discard(id),
    });
    const composer = new Composer({
        words,
        asksName: config.requireName && storedDisplayName(automationId) === undefined,
        draft: storedDraft(automationId),
        attach: (file) => talk.attach(file),
        problemOf: (upload) => talk.problemOf(upload),
        send: (text, uploads, answers) => talk.send(text, uploads, answers),
        reword: (message, text) => talk.reword(message, text),
        named: (name) => {
            talk.displayName = name;
            storeDisplayName(automationId, name);
        },
        writes: (draft) => {
            storeDraft(automationId, draft);
            if (draft !== "") {
                talk.writes();
            }
        },
        lastOwn: () => talk.messages.findLast((message) => talk.canEdit(message)),
    });
    const actions = createActions({
        words,
        log: log.node,
        viewOf: (target) => log.viewOf(target),
        react: (message, emoji) => talk.react(message, emoji),
        reply: (message) => composer.take({ kind: "reply", message }),
        edit: (message) => composer.take({ kind: "edit", message }),
        canEdit: (message) => talk.canEdit(message),
    });

    /* THE HEAD */
    const fresh = glyphButton(PLUS, words.reset, "head-button reset", () => (talk.isEmpty ? undefined : ask(true)));
    const size = glyphButton(EXPAND, words.expand, "head-button size", () => void resize());
    const [mark, title] = [el("span", { class: "mark", "aria-hidden": "true" }), el("h2", { class: "title" }, config.title)];
    const head = el(
        "header",
        { class: "head" },
        mark,
        title,
        fresh,
        size,
        glyphButton(CLOSE, words.close, "head-button close", () => toggle(false)),
    );
    const asking = el(
        "div",
        { class: "asking", role: "alertdialog", "aria-label": words.reset, hidden: true },
        el("p", {}, words.resetAsk),
        el(
            "div",
            {},
            el("button", { type: "button", class: "plain", onclick: () => ask(false) }, words.cancel),
            el(
                "button",
                {
                    type: "button",
                    class: "loud",
                    onclick: () => {
                        ask(false);
                        composer.clear();
                        talk.reset();
                        composer.focus();
                    },
                },
                words.reset,
            ),
        ),
    );
    const ask = (open: boolean): void => {
        asking.hidden = !open;
        (open ? asking.querySelector<HTMLElement>(".loud") : fresh)?.focus({ preventScroll: true });
    };

    const offline = el("p", { class: "offline", role: "status", hidden: true }, words.offline);
    const over = el("div", { class: "drop", hidden: true }, el("span", {}, words.drop));
    const frame = el("div", { class: "frame" });
    const maker = el("a", { class: "maker", href: INTENTIC_URL, target: "_blank", rel: "noopener" }, "Powered by Intentic");
    const panel = el(
        "div",
        { class: "panel", role: "dialog", "aria-modal": "false", "aria-label": config.title, "aria-describedby": disclosure === undefined ? undefined : "ai-disclosure" },
        sky(),
        el("div", { class: "middle" }, log.node, log.jump),
        head,
        asking,
        el("div", { class: "foot" }, gate.node, offline, composer.node, maker),
        over,
        actions.sheet,
    );
    const shell = el("div", { class: "shell", hidden: true }, frame, panel);
    root.append(shell, viewer.node);
    const opens = createOpening({ launcher, frame, panel, send: composer.send, well: composer.well, wellWords: [maker, ...composer.words], words: [head, log.node, offline], disc: composer.disc });
    composer.disc.append(...[...launcher.children].filter((part) => part.matches("svg")).map((part) => part.cloneNode(true)));

    /* ITS SIZE */
    const phone = window.matchMedia(PHONE);
    const resize = createResize({ frame, panel, well: composer.well, head, atEdge: [mark, title], inMiddle: [maker], words: log.node }, (isLarge) => {
        shell.classList.toggle("large", isLarge);
        size.replaceChildren(glyph(isLarge ? COMPRESS : EXPAND));
        const name = isLarge ? words.compress : words.expand;
        size.setAttribute("aria-label", name);
        size.title = name;
        log.toEnd();
        composer.fit();
    });
    // A phone's keyboard takes its half of the screen without telling the page's own measures.
    const visual = window.visualViewport;
    const onVisual = (): void => {
        if (visual !== null && visual !== undefined && phone.matches) {
            shell.style.setProperty("--seen-height", `${visual.height}px`);
            shell.style.setProperty("--seen-top", `${visual.offsetTop}px`);
        }
    };
    visual?.addEventListener("resize", onVisual);
    visual?.addEventListener("scroll", onVisual);

    // Over the whole screen it is the page, and the one under it does not scroll along.
    let pageOverflow: string | undefined;
    const hold = (isHeld: boolean): void => {
        const { style } = document.documentElement;
        if (isHeld && phone.matches && pageOverflow === undefined) {
            pageOverflow = style.overflow;
            style.overflow = "hidden";
        } else if (!isHeld && pageOverflow !== undefined) {
            style.overflow = pageOverflow;
            pageOverflow = undefined;
        }
    };

    /* OPEN AND SHUT */
    let isOpen = false;
    const toggle = (open: boolean): void => {
        if (open === isOpen) {
            return;
        }
        isOpen = open;
        host.shown(open);
        if (open) {
            // Read again whenever it opens: a site with a switch of its own may have been turned since.
            matchPage(host.element);
            shell.hidden = false;
            onVisual();
            draw();
            composer.fit();
            log.toEnd();
            hold(true);
        } else {
            composer.disc.hidden = false;
        }
        shell.classList.toggle("shutting", !open);
        const run = opens.run(open);
        launcher.classList.add("away");
        void run.then(() => {
            if (!isOpen) {
                shell.hidden = true;
                shell.classList.remove("shutting");
                launcher.classList.remove("away");
                hold(false);
            }
        });
        talk.watch(open);
        if (open) {
            // A phone's keyboard would cover half of what was just opened.
            if (!phone.matches) {
                composer.focus();
            } else {
                panel.focus({ preventScroll: true });
            }
        } else {
            launcher.focus({ preventScroll: true });
        }
    };
    panel.tabIndex = -1;
    panel.addEventListener("keydown", (event) => {
        // The page's own shortcuts are not for what is written here.
        event.stopPropagation();
        if (event.key === "Escape") {
            (asking.hidden ? toggle : ask)(false);
        }
    });

    /* FILES OVER IT */
    let within = 0;
    const carries = (event: DragEvent): boolean => event.dataTransfer?.types.includes("Files") === true;
    const drag = (by: 1 | -1 | 0) => (event: DragEvent): void => {
        if (carries(event)) {
            event.preventDefault();
            within = by === 0 ? within : Math.max(0, within + by);
            over.hidden = within === 0;
        }
    };
    panel.addEventListener("dragenter", drag(1));
    panel.addEventListener("dragleave", drag(-1));
    panel.addEventListener("dragover", drag(0));
    panel.addEventListener("drop", (event) => {
        if (carries(event)) {
            event.preventDefault();
            within = 0;
            over.hidden = true;
            composer.add([...(event.dataTransfer?.files ?? [])]);
        }
    });

    let frameAsked: number | undefined;
    const draw = (): void => {
        if (frameAsked !== undefined) {
            cancelAnimationFrame(frameAsked);
            frameAsked = undefined;
        }
        if (shell.hidden) {
            return;
        }
        panel.classList.toggle("talking", !talk.isEmpty);
        fresh.hidden = talk.isEmpty;
        offline.hidden = !talk.offline;
        log.draw({ messages: talk.messages, writer: talk.writer, notice: talk.notice });
        composer.refresh();
    };

    return {
        draw,
        drawSoon: () => (frameAsked ??= document.visibilityState === "hidden" ? undefined : requestAnimationFrame(draw)),
        toggle,
        dispose: () => hold(false),
    };
};
