import type { WebchatMessage, WebchatPublicConfig } from "@intentic/sandbox-contract/schemas/automations";
import { type EmbedEndpoint, EmbedError, escapeHtml, solveProofOfWork } from "@intentic/sandbox-contract/embed";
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
} from "./identity.js";
import { styles } from "./styles.js";
import { fetchChallenge, fetchPending, sendMessage } from "./transport.js";

// <intentic-visitor-chat>: a launcher and a panel, rendered into a shadow root so host and widget CSS can't cross. The
// gate area (Google sign-in, Turnstile) is the one exception, created in the light DOM and projected via <slot>.

const LAUNCHER_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>`;
const CLOSE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>`;
const RESET_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>`;
const SEND_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>`;

// How much of the client-held transcript rides along with a message; the daemon reads it only when it starts a fresh
// conversation for the thread, which is after it expired the last one.
const HISTORY_MAX = 20;

// How often the widget collects replies written after its stream closed: an approval-gated answer, or a human's. Slower
// with the panel shut, since nobody is watching for it to land; both are gated on the thread having spoken at all, and
// neither runs while the visitor's tab is hidden: shown again, or back online, it collects at once.
const POLL_OPEN_MS = 20_000;
const POLL_CLOSED_MS = 90_000;
// Each consecutive failure doubles the wait, to here. A sandbox that is off is the ordinary reason a poll fails, so the
// widget must get quiet rather than hammer an address that is not answering.
const POLL_CEILING_MS = 10 * 60_000;
const POLL_BACKOFF_MAX = 5;

// Target of the "powered by" link; often the only Intentic surface a visitor sees.
const INTENTIC_URL = "https://intentic.dev";

const DISCLOSURE = {
    en: "Replies are written by an AI assistant and may contain mistakes.",
    pl: "Odpowiedzi pisze asystent AI. Mogą zawierać błędy.",
    de: "Die Antworten stammen von einem KI-Assistenten und können Fehler enthalten.",
    fr: "Les réponses sont rédigées par un assistant IA et peuvent contenir des erreurs.",
    es: "Las respuestas las escribe un asistente de IA y pueden contener errores.",
} satisfies Record<string, string>;

const disclosureText = (config: Pick<WebchatPublicConfig, "aiDisclosureText">, language: string): string =>
    config.aiDisclosureText?.trim() || Object.entries(DISCLOSURE).find(([key]) => key === language.toLowerCase().split("-")[0])?.[1] || DISCLOSURE.en;

interface Turn {
    readonly author: "visitor" | "agent";
    text: string;
}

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

    private turns: Turn[] = [];
    private conversationId = "";
    // How far this browser has collected the thread's queued replies, and whether the thread has ever spoken; both
    // survive a reload, which is the whole point of an answer that arrives hours later.
    private cursor = 0;
    private spoke = false;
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

    configure(config: WebchatPublicConfig, endpoint: EmbedEndpoint): void {
        this.config = config;
        this.endpoint = endpoint;
    }

    connectedCallback(): void {
        this.conversationId = visitorConversationId(this.config.automationId);
        this.displayName = storedDisplayName(this.config.automationId);
        this.cursor = storedCursor(this.config.automationId);
        this.spoke = storedSpoke(this.config.automationId);
        // A page that moves its body's children around puts the same element back, and a shadow root attaches once.
        if (this.shadowRoot === null) {
            this.root = this.attachShadow({ mode: "open" });
            this.root.innerHTML = this.template();
            this.bind();
        }
        // Before anything is opened: a reply written while this visitor was away is what the dot is for.
        void this.collect();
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
        return `
<style>${styles(this.config)}</style>
<button class="launcher" part="launcher" aria-haspopup="dialog" aria-expanded="false" aria-label="${escapeHtml(`Open ${this.config.title}`)}">
    ${LAUNCHER_ICON}
    <span class="unread" part="unread" hidden></span>
</button>
<div class="panel" role="dialog" aria-modal="false" aria-label="${escapeHtml(this.config.title)}" ${this.config.aiDisclosure === false ? "" : 'aria-describedby="ai-disclosure"'} hidden>
    <div class="header">
        <span class="title">${escapeHtml(this.config.title)}</span>
        <button class="icon-button reset" aria-label="Start a new chat" title="Start a new chat">${RESET_ICON}</button>
        <button class="icon-button close" aria-label="Close chat">${CLOSE_ICON}</button>
    </div>
    ${this.config.aiDisclosure === false ? "" : `<p id="ai-disclosure" class="ai-disclosure">${escapeHtml(disclosureText(this.config, navigator.language))}</p>`}
    <div class="log" role="log" aria-live="polite"></div>
    <div class="gate" hidden>
        <p class="gate-note"></p>
        <slot name="gate"></slot>
    </div>
    <div class="composer">
        <!-- The shell is what takes focus and draws the edge, so the textarea inside it is bare (see .composer-shell). -->
        <div class="composer-shell">
            <textarea rows="1" placeholder="Write a message…" aria-label="Message"></textarea>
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
        this.composer = query<HTMLTextAreaElement>("textarea");
        this.sendButton = query<HTMLButtonElement>(".send");
        this.gate = query<HTMLElement>(".gate");
        this.gateNote = query<HTMLParagraphElement>(".gate-note");
        this.unreadDot = query<HTMLElement>(".unread");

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

    private toggle(next = !this.open): void {
        this.open = next;
        this.panel.hidden = !next;
        this.launcher.setAttribute("aria-expanded", String(next));
        if (!next) {
            // Back to the idle cadence; nobody is watching the log for the next one to land.
            this.schedulePoll();
            return;
        }
        this.markUnread(false);
        this.primeGreeting();
        void this.openGates();
        void this.collect();
        this.composer.focus();
    }

    // The opening line, before anything else is in the log. Shared by opening the panel and by a queued reply arriving
    // first, so a returning visitor never meets a bare answer with no chat around it.
    private primeGreeting(): void {
        if (this.turns.length === 0 && this.config.greeting !== "") {
            this.appendTurn("agent", this.config.greeting);
        }
    }

    // Collects replies written after this thread's stream closed, then schedules the next pass. Never throws and never
    // shows a failure: an unreachable sandbox is this widget's ordinary weather, not something to tell a visitor about.
    private async collect(): Promise<void> {
        // A live reply owns the log while it streams; splicing a queued one in would cut its bubble in half.
        if (this.spoke && !this.sending) {
            const { conversationId, cursor } = this;
            try {
                const pending = await fetchPending(this.endpoint, conversationId, cursor);
                this.pollFailures = 0;
                // Another pass already took these replies, or the visitor wrote or started a new chat meanwhile: what is
                // still owed comes with the next pass, from the cursor as it now stands.
                const overtaken = this.sending || this.conversationId !== conversationId || this.cursor !== cursor;
                if (!overtaken) {
                    this.cursor = pending.cursor;
                    storeCursor(this.config.automationId, pending.cursor);
                }
                if (!overtaken && pending.replies.length > 0) {
                    this.primeGreeting();
                    for (const reply of pending.replies) {
                        this.appendTurn("agent", reply.text);
                    }
                    if (!this.open) {
                        this.markUnread(true);
                    }
                }
            } catch {
                this.pollFailures = Math.min(this.pollFailures + 1, POLL_BACKOFF_MAX);
            }
        }
        this.schedulePoll();
    }

    private schedulePoll(): void {
        window.clearTimeout(this.pollTimer);
        // Nothing can be queued for a thread that never wrote, so a visitor who is only reading the page never polls, nor
        // one whose tab is hidden. Nor a widget the page has taken out, whose last answer may land after it went.
        if (!this.spoke || !this.isConnected || document.visibilityState === "hidden") {
            return;
        }
        const base = this.open ? POLL_OPEN_MS : POLL_CLOSED_MS;
        // allow(product-polling): a reply written after the stream closed (an approval, a person) has no push the
        // visitor's page can hold: an open stream per visitor would keep the sandbox's tunnel busy and the sandbox awake.
        this.pollTimer = window.setTimeout(() => void this.collect(), Math.min(base * 2 ** this.pollFailures, POLL_CEILING_MS));
    }

    private markUnread(next: boolean): void {
        this.unreadDot.hidden = !next;
        this.launcher.setAttribute("aria-label", next ? `${this.config.title}: a new reply is waiting` : `Open ${this.config.title}`);
    }

    // Sign-in, then the bot check, in that order; each renders into the slotted light-DOM container and hands back a
    // token the first message spends.
    private async openGates(): Promise<void> {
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
                this.showGate(messageOf(error));
                return;
            }
        }
        this.hideGate();
        this.refreshSendState();
        this.composer.focus();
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
        const challenge = await fetchChallenge(this.endpoint, this.conversationId);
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
        this.turns = [];
        this.log.replaceChildren();
        // A fresh thread is owed nothing: the old thread's queued replies belong to a conversation this visitor left.
        this.cursor = 0;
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
        this.sendButton.disabled = !ready || this.composer.value.trim() === "";
    }

    private appendTurn(author: Turn["author"], text: string): HTMLElement {
        const turn: Turn = { author, text };
        this.turns.push(turn);
        const node = document.createElement("div");
        node.className = `msg ${author}`;
        node.textContent = text;
        this.log.append(node);
        this.scrollToEnd();
        return node;
    }

    private notice(text: string, kind: "notice" | "failed"): void {
        const node = document.createElement("div");
        node.className = `msg ${kind}`;
        node.textContent = text;
        this.log.append(node);
        this.scrollToEnd();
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
        if (content === "" || this.sending || !this.gatesSatisfied()) {
            return;
        }
        this.captureName();
        this.sending = true;
        this.composer.value = "";
        this.autoGrow();
        this.refreshSendState();
        this.appendTurn("visitor", content);
        // "New chat" pressed while the answer streams leaves it to the thread it was for.
        const { conversationId } = this;
        const left = (): boolean => this.conversationId !== conversationId;

        // Placeholder that becomes the agent's bubble on the first delta.
        const bubble = document.createElement("div");
        bubble.className = "msg agent";
        bubble.innerHTML = `<span class="typing"><span></span><span></span><span></span></span>`;
        this.log.append(bubble);
        this.scrollToEnd();
        const reply: Turn = { author: "agent", text: "" };

        const message: WebchatMessage = {
            conversationId,
            content,
            ...(this.displayName !== undefined ? { displayName: this.displayName } : {}),
            ...(this.idToken !== undefined ? { idToken: this.idToken } : {}),
            ...(this.antiBotToken?.kind === "turnstile" && !this.antiBotSpent ? { turnstileToken: this.antiBotToken.value } : {}),
            ...(this.antiBotToken?.kind === "pow" && !this.antiBotSpent ? { powNonce: this.antiBotToken.value } : {}),
            // Every message after the first carries the recent transcript: the widget cannot tell whether the daemon
            // still holds the thread, and the daemon ignores it while the conversation resumes. The first has nothing
            // before it but the greeting.
            ...(this.turns.length <= 2 ? {} : { history: this.recentHistory() }),
        };

        try {
            await sendMessage(this.endpoint, message, {
                delta: (text) => {
                    reply.text += text;
                    bubble.textContent = reply.text;
                    this.scrollToEnd();
                },
                pending: (notice) => {
                    bubble.remove();
                    if (!left()) {
                        this.notice(notice, "notice");
                    }
                },
                // Empty replies surface here too; a silently dropped bubble would leave the visitor wondering if it
                // sent. Text that did arrive stays, as it does in `turns`, with the notice under it.
                failed: (notice) => {
                    if (reply.text === "") {
                        bubble.remove();
                    }
                    if (!left()) {
                        this.notice(notice, "failed");
                    }
                },
            });
            if (left()) {
                return;
            }
            // Accepted, however it was answered: from here the thread can be owed a reply written after this stream
            // closed, which is what earns it a poll.
            this.spoke = true;
            this.antiBotSpent = this.antiBotToken !== undefined;
            storeSpoke(this.config.automationId);
            this.schedulePoll();
            if (reply.text === "") {
                bubble.remove();
            } else {
                this.turns.push(reply);
            }
        } catch (error) {
            bubble.remove();
            if (left()) {
                return;
            }
            this.notice(messageOf(error), "failed");
            // A spent challenge can't be replayed; the visitor must re-clear the gate rather than retry the same
            // failure.
            if (error instanceof EmbedError && error.status === 403) {
                this.antiBotToken = undefined;
                void this.openGates();
            }
        } finally {
            this.sending = false;
            this.refreshSendState();
            this.composer.focus();
        }
    }

    private recentHistory(): WebchatMessage["history"] {
        // Visitor turns get an author when named; agent turns never do, so an entry is one or two fields.
        return this.turns.slice(-HISTORY_MAX).map((turn) => {
            if (turn.author === "visitor" && this.displayName !== undefined) {
                return { author: this.displayName, content: turn.text };
            }
            return { content: turn.text };
        });
    }
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : "Something went wrong. Try again.");
