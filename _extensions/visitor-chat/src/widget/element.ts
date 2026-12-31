import type { WebchatMessage, WebchatPending, WebchatPublicConfig } from "@intentic/sandbox-contract/schemas/automations";
import { type EmbedEndpoint, EmbedError, escapeHtml, type PowChallenge, solveProofOfWork } from "@intentic/sandbox-contract/embed";
import { solveTurnstile } from "./challenge.js";
import {
    renderGoogleSignIn,
    resetConversation,
    storeCursor,
    storeDisplayName,
    storeSpoke,
    storedCursor,
    storedDisplayName,
    storedSpoke,
    visitorConversationId,
    visitorKey,
} from "./identity.js";
import { styles } from "./styles.js";
import { fetchChallenge, fetchConfig, fetchPending, isUnreachable, sendMessage } from "./transport.js";

// <intentic-visitor-chat>: a launcher and a panel, rendered into a shadow root so host and widget CSS can't cross. The
// gate area (Google sign-in, Turnstile) is the one exception, created in the light DOM and projected via <slot>.

const LAUNCHER_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>`;
const CLOSE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>`;
const RESET_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>`;
const SEND_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>`;

// The longest message the sandbox keeps whole (wire.ts VISITOR_TEXT_MAX, which would drag zod in).
const TEXT_MAX = 8000;

// How often the widget asks for what was written after its stream closed: a person's answer, or an agent's that finished
// later. Quickest while somebody watches the panel for one or talks with a person, slower with it shut, slowest when
// nothing is owed; all of it is gated on the thread having spoken at all, and none runs while the visitor's tab is hidden:
// shown again, or back online, it asks at once.
const POLL_WAITING_MS = 4_000;
const POLL_OPEN_MS = 20_000;
const POLL_CLOSED_MS = 90_000;
// Nobody watches for an answer this long: the quick pace ends here, and the next message on either side starts it again.
const QUICK_FOR_MS = 5 * 60_000;
// Each consecutive failure doubles the wait, to here. A sandbox that is off is the ordinary reason a poll fails, so the
// widget must get quiet rather than hammer an address that is not answering.
const POLL_CEILING_MS = 10 * 60_000;
const POLL_BACKOFF_MAX = 5;
// The longest wait of a panel standing open while the sandbox is off: it said it would come back by itself.
const POLL_OFFLINE_OPEN_MS = 60_000;

// Target of the "powered by" link; often the only Intentic surface a visitor sees.
const INTENTIC_URL = "https://intentic.dev";

// What the panel says of who writes in it, in the visitor's language: an AI always says so, whether it is the only one that
// answers here, one of two, or stepping into a chat a person was to answer.
interface Words {
    readonly agent: string;
    readonly either: string;
    readonly byAi: string;
    readonly byPerson: string;
    readonly offline: string;
}

const WORDS = {
    en: {
        agent: "Replies are written by an AI assistant and may contain mistakes.",
        either: "A person or an AI assistant answers here. AI replies are marked and may contain mistakes.",
        byAi: "AI assistant",
        byPerson: "Our team",
        offline: "This chat is offline right now. It will reconnect by itself.",
    },
    pl: {
        agent: "Odpowiedzi pisze asystent AI. Mogą zawierać błędy.",
        either: "Odpowiada tu człowiek albo asystent AI. Odpowiedzi AI są oznaczone i mogą zawierać błędy.",
        byAi: "Asystent AI",
        byPerson: "Nasz zespół",
        offline: "Czat jest teraz offline. Połączy się ponownie sam.",
    },
    de: {
        agent: "Die Antworten stammen von einem KI-Assistenten und können Fehler enthalten.",
        either: "Hier antwortet ein Mensch oder ein KI-Assistent. KI-Antworten sind gekennzeichnet und können Fehler enthalten.",
        byAi: "KI-Assistent",
        byPerson: "Unser Team",
        offline: "Dieser Chat ist gerade offline. Er verbindet sich von selbst wieder.",
    },
    fr: {
        agent: "Les réponses sont rédigées par un assistant IA et peuvent contenir des erreurs.",
        either: "Une personne ou un assistant IA vous répond ici. Les réponses de l'IA sont signalées et peuvent contenir des erreurs.",
        byAi: "Assistant IA",
        byPerson: "Notre équipe",
        offline: "Ce chat est hors ligne pour le moment. Il se reconnectera tout seul.",
    },
    es: {
        agent: "Las respuestas las escribe un asistente de IA y pueden contener errores.",
        either: "Aquí responde una persona o un asistente de IA. Las respuestas de la IA están marcadas y pueden contener errores.",
        byAi: "Asistente de IA",
        byPerson: "Nuestro equipo",
        offline: "Este chat está sin conexión en este momento. Se volverá a conectar solo.",
    },
} satisfies Record<string, Words>;

const wordsFor = (language: string): Words => Object.entries(WORDS).find(([key]) => key === language.toLowerCase().split("-")[0])?.[1] ?? WORDS.en;

// The line above the conversation. A chat only people answer has no AI to disclose; the owner's own sentence stands anyway.
const disclosureOf = ({ aiDisclosure, aiDisclosureText, answeredBy }: WebchatPublicConfig, language: string): string | undefined => {
    if (aiDisclosure === false) {
        return undefined;
    }
    const words = wordsFor(language);
    return aiDisclosureText?.trim() || (answeredBy === "person" ? undefined : answeredBy === "either" ? words.either : words.agent);
};

// What a visitor who comes back to an unanswered message is told; one who just wrote has the sandbox's own words.
const WAITING = "Someone will answer you here.";
const CUT_SHORT = "The connection closed before the reply finished. Try again.";
const TYPING = `<span class="typing"><span></span><span></span><span></span></span>`;

type From = "visitor" | "agent" | "person";

// The one scheme the page says it is drawn in (its root's `color-scheme`), undefined for a page that takes either or says
// nothing. 2026-12-31: on a site dark for everybody, a visitor whose system is light met a white panel.
const pageScheme = (): "light" | "dark" | undefined => {
    const said = getComputedStyle(document.documentElement).colorScheme.split(" ");
    const [light, dark] = [said.includes("light"), said.includes("dark")];
    return light === dark ? undefined : dark ? "dark" : "light";
};

export class VisitorChatElement extends HTMLElement {
    // Set by connectedCallback, which the host calls immediately after open() sets these.
    private config!: WebchatPublicConfig;
    private endpoint!: EmbedEndpoint;

    private root!: ShadowRoot;
    private panel!: HTMLElement;
    private launcher!: HTMLButtonElement;
    private log!: HTMLElement;
    private composer!: HTMLTextAreaElement;
    private sendButton!: HTMLButtonElement;
    private gate!: HTMLElement;
    private gateNote!: HTMLParagraphElement;
    // Light-DOM host for third-party frames, slotted into `gate`.
    private gateSlotTarget!: HTMLElement;
    private unreadDot!: HTMLElement;
    private offlineNote!: HTMLElement;

    // The last thing in the log: what the visitor's message waits on, or why it went unanswered. One line, replaced.
    private status!: HTMLElement;

    private conversationId = "";
    private key = "";
    // The conversation is the sandbox's, and this page draws it: how far it has been handed over, and the messages already
    // drawn, since one that streamed here comes again with the next ask.
    private cursor = 0;
    private drawn = new Set<number>();
    // How far the visitor has read, and whether the thread has ever spoken; both survive a reload, which is the whole point
    // of an answer that arrives hours later.
    private read = 0;
    private spoke = false;
    // What the visitor's last message waits on, and until when something is likely enough to be asked about often: an answer
    // that is owed, or a person's next line, since people write one thing in several messages.
    private owed: WebchatPending["state"];
    private quickUntil = 0;
    // An answer whose stream was cut, standing until the sandbox hands over the whole of it.
    private partial: HTMLElement | undefined;
    private cut = false;
    private pollTimer: number | undefined;
    private pollFailures = 0;
    private displayName: string | undefined;
    private idToken: string | undefined;
    // The anti-bot answer, held until the first message spends it.
    private antiBotToken: { kind: "turnstile" | "pow"; value: string } | undefined;
    // Whether the token above was spent on a message the sandbox took: the thread then needs no check until the sandbox
    // says it does (a 403 once the thread has expired), and a proof past its window must not be sent again.
    private antiBotSpent = false;
    private open = false;
    private sending = false;
    // The sandbox did not answer the last call: no bubble is shown, a panel already open says so, and nothing is sent. The
    // bot check it could not hand out is asked for once it is back.
    private offline = false;
    private gatesOwed = false;

    configure(config: WebchatPublicConfig, endpoint: EmbedEndpoint): void {
        this.config = config;
        this.endpoint = endpoint;
    }

    connectedCallback(): void {
        // A page that moves its body's children around puts the same element back: its conversation is already drawn, and a
        // shadow root attaches once.
        if (this.shadowRoot === null) {
            this.conversationId = visitorConversationId(this.config.automationId);
            this.key = visitorKey(this.config.automationId);
            this.displayName = storedDisplayName(this.config.automationId);
            this.read = storedCursor(this.config.automationId);
            this.spoke = storedSpoke(this.config.automationId);
            this.root = this.attachShadow({ mode: "open" });
            this.root.innerHTML = this.template();
            this.bind();
        }
        this.matchPage();
        // Before anything is opened: the conversation so far is drawn, and a reply written while this visitor was away is
        // what the dot is for. A thread that never spoke asks nothing: the page's boot just heard from the sandbox.
        if (this.spoke) {
            void this.collect();
        }
        document.addEventListener("visibilitychange", this.onSeen);
        window.addEventListener("online", this.onSeen);
    }

    disconnectedCallback(): void {
        window.clearTimeout(this.pollTimer);
        document.removeEventListener("visibilitychange", this.onSeen);
        window.removeEventListener("online", this.onSeen);
    }

    // The visitor looking at the page again, or the network coming back, is when a waiting reply is likeliest to matter.
    private readonly onSeen = (): void => {
        if (document.visibilityState === "hidden") {
            window.clearTimeout(this.pollTimer);
            this.pollTimer = undefined;
            return;
        }
        this.pollFailures = 0;
        void this.collect();
    };

    private template(): string {
        const disclosure = disclosureOf(this.config, navigator.language);
        return `
<style>${styles(this.config)}</style>
<button class="launcher" part="launcher" aria-haspopup="dialog" aria-expanded="false" aria-label="${escapeHtml(`Open ${this.config.title}`)}">
    ${LAUNCHER_ICON}
    <span class="unread" part="unread" hidden></span>
</button>
<div class="panel" role="dialog" aria-modal="false" aria-label="${escapeHtml(this.config.title)}" ${disclosure === undefined ? "" : 'aria-describedby="ai-disclosure"'} hidden>
    <div class="header">
        <span class="title">${escapeHtml(this.config.title)}</span>
        <button class="icon-button reset" aria-label="Start a new chat" title="Start a new chat">${RESET_ICON}</button>
        <button class="icon-button close" aria-label="Close chat">${CLOSE_ICON}</button>
    </div>
    ${disclosure === undefined ? "" : `<p id="ai-disclosure" class="ai-disclosure">${escapeHtml(disclosure)}</p>`}
    <div class="log${this.config.answeredBy === "agent" ? "" : " named"}" role="log" aria-live="polite"><div class="status" hidden></div></div>
    <div class="gate" hidden>
        <p class="gate-note"></p>
        <slot name="gate"></slot>
    </div>
    <p class="offline" role="status" hidden>${escapeHtml(wordsFor(navigator.language).offline)}</p>
    <div class="composer">
        <!-- The shell is what takes focus and draws the edge, so the textarea inside it is bare (see .composer-shell). -->
        <div class="composer-shell">
            <textarea rows="1" maxlength="${TEXT_MAX}" placeholder="Write a message…" aria-label="Message"></textarea>
            <button class="send" aria-label="Send message" disabled>${SEND_ICON}</button>
        </div>
    </div>
    <div class="footer"><a href="${INTENTIC_URL}" target="_blank" rel="noopener">Powered by Intentic</a></div>
</div>`;
    }

    private bind(): void {
        const query = <T extends Element>(selector: string): T => this.root.querySelector<T>(selector) as T;
        this.launcher = query<HTMLButtonElement>(".launcher");
        this.panel = query<HTMLElement>(".panel");
        this.log = query<HTMLElement>(".log");
        this.status = query<HTMLElement>(".status");
        this.composer = query<HTMLTextAreaElement>("textarea");
        this.sendButton = query<HTMLButtonElement>(".send");
        this.gate = query<HTMLElement>(".gate");
        this.gateNote = query<HTMLParagraphElement>(".gate-note");
        this.unreadDot = query<HTMLElement>(".unread");
        this.offlineNote = query<HTMLElement>(".offline");

        this.gateSlotTarget = document.createElement("div");
        this.gateSlotTarget.slot = "gate";
        this.append(this.gateSlotTarget);

        this.launcher.addEventListener("click", () => this.toggle());
        query<HTMLButtonElement>(".close").addEventListener("click", () => this.toggle(false));
        query<HTMLButtonElement>(".reset").addEventListener("click", () => this.startNewThread());
        this.sendButton.addEventListener("click", () => void this.submit());
        this.composer.addEventListener("input", () => {
            this.autoGrow();
            this.refreshSendState();
        });
        this.composer.addEventListener("keydown", (event) => {
            // Enter sends; Shift+Enter breaks the line.
            if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void this.submit();
            }
        });
        // Escape closes from anywhere inside the panel.
        this.panel.addEventListener("keydown", (event) => {
            if (event.key === "Escape") {
                this.toggle(false);
            }
        });
    }

    // Read again whenever the panel opens: a site with a switch of its own may have been turned since.
    private matchPage(): void {
        const scheme = pageScheme();
        if (scheme === undefined) {
            delete this.dataset["scheme"];
        } else {
            this.dataset["scheme"] = scheme;
        }
    }

    private toggle(next = !this.open): void {
        this.open = next;
        this.panel.hidden = !next;
        this.launcher.setAttribute("aria-expanded", String(next));
        this.launcher.hidden = this.offline && !next;
        this.matchPage();
        if (!next) {
            // Back to the idle cadence; nobody is watching the log for the next one to land.
            this.schedulePoll();
            return;
        }
        this.markRead();
        this.primeGreeting();
        this.scrollToEnd();
        void this.openGates();
        void this.collect();
        this.composer.focus();
    }

    // The opening line, before anything else is in the log. Shared by opening the panel and by a conversation arriving
    // first, so a returning visitor never meets a bare answer with no chat around it. The site's own words, nobody's reply.
    private primeGreeting(): void {
        if (this.log.firstElementChild === this.status && this.config.greeting !== "") {
            this.log.prepend(this.bubble("greeting", this.config.greeting));
        }
    }

    // Collects what was written past the cursor, then schedules the next pass. Never throws. It is also how the widget
    // learns that the sandbox went off or came back, so a thread that never spoke, with nothing to collect, asks for the
    // chat's settings, the lightest answer there is.
    private async collect(): Promise<void> {
        // A live reply owns the log while it streams; splicing another in would cut its bubble in half.
        if (!this.sending) {
            const { conversationId, key, cursor } = this;
            try {
                const pending = this.spoke ? await fetchPending(this.endpoint, { conversationId, key }, cursor) : undefined;
                if (pending === undefined) {
                    await fetchConfig(this.endpoint);
                }
                this.pollFailures = 0;
                this.setOffline(false);
                // Another pass already took these, or the visitor wrote or started a new chat meanwhile: what is still owed
                // comes with the next pass, from the cursor as it now stands.
                if (pending !== undefined && !this.sending && this.conversationId === conversationId && this.cursor === cursor) {
                    this.take(pending);
                }
            } catch (error) {
                this.pollFailures = Math.min(this.pollFailures + 1, POLL_BACKOFF_MAX);
                const off = isUnreachable(error instanceof EmbedError ? error : undefined);
                if (off && !this.sending) {
                    this.setOffline(true);
                } else if (!off && this.cut && this.conversationId === conversationId) {
                    this.showStatus("failed", CUT_SHORT);
                }
            }
        }
        this.schedulePoll();
    }

    // The sandbox stopped answering, or answers again. While it is off a page offers no chat, and one already open keeps
    // what it shows and what the visitor typed.
    private setOffline(next: boolean): void {
        if (this.offline === next) {
            return;
        }
        this.offline = next;
        this.launcher.hidden = next && !this.open;
        this.offlineNote.hidden = !next;
        if (next && this.status.classList.contains("agent")) {
            // Nobody is writing. The next pass that is answered says who is.
            this.showStatus(undefined);
        }
        this.refreshSendState();
        this.scrollToEnd();
        this.schedulePoll();
        if (!next && this.open && this.gatesOwed) {
            void this.openGates();
        }
    }

    // What the sandbox handed over, drawn, and what the visitor's last message waits on now.
    private take({ replies, cursor, state }: WebchatPending): void {
        this.cursor = cursor;
        const fresh = replies.filter((reply) => !this.drawn.has(reply.seq));
        if (fresh.length > 0) {
            this.primeGreeting();
        }
        for (const { seq, from = "agent", text } of fresh) {
            this.draw(seq, from, text);
        }
        const answered = fresh.some((reply) => reply.from !== "visitor");
        if (state === "writing") {
            this.showStatus("typing");
        } else if (this.cut && !answered) {
            this.showStatus("failed", CUT_SHORT);
        } else if (state === "waiting") {
            // The sandbox's own words stand, when the visitor just wrote.
            if (answered || this.status.hidden || this.status.classList.contains("agent")) {
                this.showStatus("notice", WAITING);
            }
        } else if (answered || this.status.classList.contains("agent")) {
            this.showStatus(undefined);
        }
        this.cut = this.cut && state === "writing";
        this.owe(state);
        const heard = fresh.findLast((reply) => reply.from === "person");
        if (heard !== undefined) {
            this.quickUntil = Math.max(this.quickUntil, heard.at + QUICK_FOR_MS);
        }
        if (this.open) {
            this.markRead();
        } else if (replies.some((reply) => reply.from !== "visitor" && reply.seq > this.read)) {
            this.markUnread(true);
        }
        if (fresh.length > 0) {
            this.scrollToEnd();
        }
    }

    private owe(state: WebchatPending["state"]): void {
        if (state === undefined) {
            this.quickUntil = this.owed === undefined ? this.quickUntil : 0;
        } else if (this.owed === undefined) {
            this.quickUntil = Date.now() + QUICK_FOR_MS;
        }
        this.owed = state;
    }

    private schedulePoll(): void {
        window.clearTimeout(this.pollTimer);
        // Nothing can be written in a thread that never spoke, so a visitor who is only reading the page never polls, unless
        // the sandbox went off and its bubble is to come back. Nor one whose tab is hidden, nor a widget the page has taken
        // out, whose last answer may land after it went.
        if (!(this.spoke || this.offline) || !this.isConnected || document.visibilityState === "hidden") {
            return;
        }
        const watched = this.cut || Date.now() < this.quickUntil;
        const base = this.open ? (watched ? POLL_WAITING_MS : POLL_OPEN_MS) : watched ? POLL_OPEN_MS : POLL_CLOSED_MS;
        const ceiling = this.offline && this.open ? POLL_OFFLINE_OPEN_MS : POLL_CEILING_MS;
        // allow(product-polling): a reply written after the stream closed (an approval, a person) has no push the
        // visitor's page can hold: an open stream per visitor would keep the sandbox's tunnel busy and the sandbox awake.
        this.pollTimer = window.setTimeout(() => void this.collect(), Math.min(base * 2 ** this.pollFailures, ceiling));
    }

    private markRead(): void {
        this.markUnread(false);
        this.read = Math.max(this.read, this.cursor, ...this.drawn);
        storeCursor(this.config.automationId, this.read);
    }

    private markUnread(next: boolean): void {
        this.unreadDot.hidden = !next;
        this.launcher.setAttribute("aria-label", next ? `${this.config.title}: a new reply is waiting` : `Open ${this.config.title}`);
    }

    // Sign-in, then the bot check, in that order; each renders into the slotted light-DOM container and hands back a
    // token the first message spends.
    private async openGates(): Promise<void> {
        this.gatesOwed = false;
        if (this.config.access === "google" && this.idToken === undefined) {
            if (this.config.googleClientId === undefined) {
                this.showGate("This chat requires sign-in, but the site hasn't finished setting it up.");
                this.refreshSendState();
                return;
            }
            this.showGate("Sign in to start the chat.");
            this.refreshSendState();
            try {
                const { idToken } = await renderGoogleSignIn(this.gateSlotTarget, this.config.googleClientId);
                this.idToken = idToken;
            } catch (error) {
                this.showGate(messageOf(error));
                return;
            }
        }
        if (this.config.antiBot !== "off" && this.antiBotToken === undefined) {
            try {
                await this.solveAntiBot();
            } catch (error) {
                if (this.gatesOwed) {
                    this.hideGate();
                    this.setOffline(true);
                } else {
                    this.showGate(messageOf(error));
                }
                return;
            }
        }
        this.hideGate();
        this.refreshSendState();
        // A check passed later than the visitor's press (the sandbox was off) takes the focus from nothing on the page.
        const held = document.activeElement;
        if (held === null || held === document.body || this.contains(held)) {
            this.composer.focus();
        }
    }

    private async solveAntiBot(): Promise<void> {
        if (this.config.antiBot === "turnstile") {
            if (this.config.turnstileSiteKey === undefined) {
                throw new Error("This chat's bot check isn't finished being set up.");
            }
            this.showGate("One quick check before we start.");
            this.antiBotToken = { kind: "turnstile", value: await solveTurnstile(this.gateSlotTarget, this.config.turnstileSiteKey) };
            this.antiBotSpent = false;
            return;
        }
        this.showGate("Checking your browser…");
        let challenge: PowChallenge;
        try {
            challenge = await fetchChallenge(this.endpoint, this.conversationId);
        } catch (error) {
            this.gatesOwed = isUnreachable(error instanceof EmbedError ? error : undefined);
            throw error;
        }
        this.antiBotToken = { kind: "pow", value: await solveProofOfWork(challenge, "This page must be served over HTTPS to start a chat.") };
        this.antiBotSpent = false;
    }

    private showGate(note: string): void {
        this.gateNote.textContent = note;
        this.gate.hidden = false;
    }

    private hideGate(): void {
        this.gate.hidden = true;
        this.gateSlotTarget.replaceChildren();
    }

    private startNewThread(): void {
        this.conversationId = resetConversation(this.config.automationId);
        this.key = visitorKey(this.config.automationId);
        this.log.replaceChildren(this.status);
        this.showStatus(undefined);
        // A fresh thread is owed nothing: what the old one still waits for belongs to a conversation this visitor left.
        this.cursor = 0;
        this.drawn = new Set();
        this.read = 0;
        this.owed = undefined;
        this.quickUntil = 0;
        this.partial = undefined;
        this.cut = false;
        this.spoke = false;
        this.pollFailures = 0;
        this.markUnread(false);
        this.schedulePoll();
        this.primeGreeting();
        this.composer.focus();
        // The check was cleared for the thread just left, and the sandbox asks a new one for its own.
        if (this.antiBotToken !== undefined) {
            this.antiBotToken = undefined;
            this.refreshSendState();
            void this.openGates();
        }
    }

    private autoGrow(): void {
        this.composer.style.height = "auto";
        this.composer.style.height = `${this.composer.scrollHeight}px`;
    }

    private gatesSatisfied(): boolean {
        const signedIn = this.config.access !== "google" || this.idToken !== undefined;
        return signedIn && (this.config.antiBot === "off" || this.antiBotToken !== undefined);
    }

    private refreshSendState(): void {
        const ready = this.gatesSatisfied() && !this.sending;
        this.composer.disabled = !ready;
        this.sendButton.disabled = !ready || this.offline || this.composer.value.trim() === "";
    }

    // One bubble. Who wrote it is drawn over it from `data-who` (styles.ts), where a chat has more than one who answers.
    private bubble(from: From | "greeting", text: string): HTMLElement {
        const words = wordsFor(navigator.language);
        const node = document.createElement("div");
        node.className = `msg ${from === "greeting" ? "agent" : from}`;
        if (from === "agent" || from === "person") {
            node.dataset["who"] = from === "agent" ? words.byAi : words.byPerson;
        }
        if (from === "person") {
            // From here the AI's words are told apart too.
            this.log.classList.add("named");
        }
        node.textContent = text;
        return node;
    }

    // One message of the conversation where its number puts it; one this page sent takes the bubble it already has.
    private draw(seq: number, from: From, text: string): void {
        const sent = from === "visitor" ? [...this.log.querySelectorAll<HTMLElement>(".msg.visitor:not([data-seq])")].find((node) => node.textContent === text) : undefined;
        if (sent !== undefined) {
            this.number(sent, seq);
            return;
        }
        if (from !== "visitor") {
            this.partial?.remove();
            this.partial = undefined;
        }
        const node = this.bubble(from, text);
        this.number(node, seq);
        this.log.insertBefore(node, [...this.log.querySelectorAll<HTMLElement>("[data-seq]")].find((other) => Number(other.dataset["seq"]) > seq) ?? this.status);
    }

    private number(node: HTMLElement, seq: number): void {
        this.drawn.add(seq);
        node.dataset["seq"] = String(seq);
    }

    private showStatus(kind: "notice" | "failed" | "typing" | undefined, text = ""): void {
        this.status.hidden = kind === undefined;
        this.status.className = kind === undefined ? "status" : `status msg ${kind === "typing" ? "agent" : kind}`;
        this.status.innerHTML = kind === "typing" ? TYPING : escapeHtml(text);
        if (kind !== undefined) {
            this.scrollToEnd();
        }
    }

    private scrollToEnd(): void {
        this.log.scrollTop = this.log.scrollHeight;
    }

    // Asks for a name inline, once, before the first message; a modal would overstate a cosmetic question.
    private captureName(): void {
        if (!this.config.requireName || this.displayName !== undefined) {
            return;
        }
        const typed = window.prompt("What's your name?")?.trim();
        if (typed !== undefined && typed !== "") {
            this.displayName = typed;
            storeDisplayName(this.config.automationId, typed);
        }
    }

    private async submit(): Promise<void> {
        const content = this.composer.value.trim();
        if (content === "" || this.sending || this.offline || !this.gatesSatisfied()) {
            return;
        }
        this.captureName();
        this.sending = true;
        this.composer.value = "";
        this.autoGrow();
        this.refreshSendState();
        const mine = this.bubble("visitor", content);
        this.log.insertBefore(mine, this.status);
        this.showStatus("typing");
        this.scrollToEnd();
        // "New chat" pressed while the answer streams leaves it to the thread it was for.
        const { conversationId } = this;
        const left = (): boolean => this.conversationId !== conversationId;
        let answer: HTMLElement | undefined;
        let text = "";
        let ended = false;

        const message: WebchatMessage = {
            conversationId,
            key: this.key,
            content,
            ...(this.displayName !== undefined ? { displayName: this.displayName } : {}),
            ...(this.idToken !== undefined ? { idToken: this.idToken } : {}),
            ...(this.antiBotToken?.kind === "turnstile" && !this.antiBotSpent ? { turnstileToken: this.antiBotToken.value } : {}),
            ...(this.antiBotToken?.kind === "pow" && !this.antiBotSpent ? { powNonce: this.antiBotToken.value } : {}),
        };

        try {
            const ending = (tell: () => void) => (): void => {
                ended = true;
                if (!left()) {
                    tell();
                }
            };
            await sendMessage(this.endpoint, message, {
                seq: (seq) => {
                    // The visitor's own message first, then the answer.
                    const node = mine.dataset["seq"] === undefined ? mine : answer;
                    if (!left() && node !== undefined) {
                        this.number(node, seq);
                    }
                },
                delta: (chunk) => {
                    if (left()) {
                        return;
                    }
                    text += chunk;
                    if (answer === undefined) {
                        // The dots become the answer, where they stood.
                        this.showStatus(undefined);
                        answer = this.bubble("agent", text);
                        this.log.insertBefore(answer, this.status);
                    }
                    answer.textContent = text;
                    this.scrollToEnd();
                },
                pending: (notice) =>
                    ending(() => {
                        this.showStatus("notice", notice);
                        this.owe("waiting");
                    })(),
                failed: (notice) => ending(() => this.showStatus("failed", notice))(),
                cut: ending(() => {
                    this.partial = answer;
                    this.cut = true;
                }),
            });
            if (left()) {
                return;
            }
            // Accepted, however it was answered: from here the thread can be owed a reply written after this stream
            // closed, which is what earns it a poll.
            this.spoke = true;
            this.antiBotSpent = this.antiBotToken !== undefined;
            storeSpoke(this.config.automationId);
            if (!ended && answer === undefined) {
                // Answered together with a message before it: the dots stand until the sandbox hands that answer over.
                this.owe("writing");
            } else if (!ended) {
                this.owe(undefined);
            }
            if (this.open) {
                this.markRead();
            }
        } catch (error) {
            const refusal = error instanceof EmbedError ? error : undefined;
            const off = isUnreachable(refusal);
            if (off) {
                this.setOffline(true);
            }
            if (left()) {
                return;
            }
            // Not taken, so it is still the visitor's to send: back in the composer, never lost.
            mine.remove();
            this.composer.value = content;
            this.autoGrow();
            this.showStatus(off ? undefined : "failed", off ? "" : messageOf(error));
            // A spent challenge can't be replayed; the visitor must re-clear the gate rather than retry the same
            // failure.
            if (refusal?.status === 403) {
                this.antiBotToken = undefined;
                void this.openGates();
            }
        } finally {
            this.sending = false;
            this.refreshSendState();
            this.composer.focus();
            // At once for an answer whose stream was cut, else with the next pass.
            if (this.cut) {
                void this.collect();
            } else {
                this.schedulePoll();
            }
        }
    }
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : "Something went wrong. Try again.");
