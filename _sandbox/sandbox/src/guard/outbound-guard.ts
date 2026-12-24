import type { ProgramAsk } from "@intentic/sandbox-contract/events/requests";
import type { GuardrailDecision } from "@intentic/sandbox-contract/schemas/guardrails";
import { classifyCommand, type DeclaredCommand, type OutboundCall } from "../activity/outbound.js";
import type { GuardrailsService } from "../guardrails/guardrails-service.js";
import { opt } from "../opt.js";
import { anythingAsked, type AskDeps, askPerson, type Verdict, verdictOf } from "./ask-person.js";
import { callWords } from "./ask-words.js";
import { conversationTaintSource } from "./turn-taint.js";

/* THE OWNER'S GUARDRAIL ON AN OUTWARD ACTION, wherever the sandbox
   sees one: the shared command guard reads a command of an extension's own tool, the credential gateway a request on its
   way to the service (capabilities/broker/broker-actions.ts), the messages door an agent's message to a contact
   (s2s/messages/send-guard.ts), the outward-action door an action an extension's backend carries out
   (capabilities/broker/outward-door.ts), and the shared-links routes a link a program makes or takes again
   (share-links/share-links-gate.ts). Each classifies by what the enabled extensions declare (activity/outbound.ts),
   so none knows a provider.

   The answer is the guardrail for the item `<provider>.<type>`, then `<provider>.*`, then the use case and the posture; in
   a turn that took in outside content it answers no looser than `outside.risky`, which Comfort queues. allow sends; never refuses; queue answers at
   once that the action waits for the owner, as a need their yes wakes the conversation from; ask raises the card and waits
   (guard/ask-person.ts). Where neither can be raised (no live conversation, a caller that cannot wait for an
   ask), a queue or an ask becomes a refusal pointing at the approvals queue, the held form of a send.

   (2026-12-02) A declaration's `unruled: "hold"` (the mail senders: held while no rule names them) is no longer read: it
   stood in for an owner who had written no rule, and the guardrails always hold one, Comfort's allow included. A posture
   the owner chose answers for them; Secure queues every outward action, and outside content queues them under Comfort.
   What only reads (an action declared `read`) and a gateway request no declaration names (`api.call`) are not outward
   actions: only an answer the owner set for exactly that item (`slack.messages.read`, `slack.api.call`) holds them. */

const DRAFT_REDIRECT =
    "Instead of sending directly, write the message as an approval into .intentic/config/approvals/ (the approvals skill " +
    "has the format): the owner approves before anything posts, and that approval is what this rule asks for.";

export interface OutwardAct extends Pick<OutboundCall, "provider" | "type"> {
    // It only reads, or no declaration names it: not an outward action, so only an answer set for exactly it is asked.
    readonly reads: boolean;
    // Its turn took in outside content.
    readonly tainted: boolean;
}

/** The owner's guardrail for one act on a service. */
export const outwardRule = (guardrails: Pick<GuardrailsService, "rule">, { provider, type, reads, tainted }: OutwardAct): GuardrailDecision =>
    guardrails.rule("outward.actions", { item: `${provider}.${type}`, ...(reads ? { exact: true } : { tainted, risky: true }) });

/** The declared outward action a command performs, or undefined for one no enabled extension's tool declares. */
export const outboundCallOf = (command: string, commands: readonly DeclaredCommand[]): OutboundCall | undefined => classifyCommand(commands, command);

/** Whether a classified command only reads: one declared `read` is shown with GET (activity/outbound.ts classifyCommand). Pure. */
export const commandReads = (call: Pick<OutboundCall, "method">): boolean => call.method === "GET";

export interface OutwardGateDeps {
    readonly guardrails: Pick<GuardrailsService, "rule">;
    readonly asks: AskDeps;
    // The service a provider id names, in its own words (a card's catalog name: `slack` is Slack), for what a person is
    // asked; undefined where none is known, and the id stands.
    readonly serviceName?: (provider: string) => Promise<string | undefined>;
}

export interface OutwardAsk {
    readonly provider: string;
    readonly type: string;
    // Whose call it is: its taint is read, and its live turn is where a card goes up. Undefined asks nobody.
    readonly conversationId: string | undefined;
    // The exact call in words (the command, the request line), so the same one again finds its card or its yes.
    readonly call: string;
    // The whole call, read only once it is held (queued or asked), where `call` is less than what runs: the key its yes
    // is kept under and what a queued need shows (a request's line with its query and body, a message with its files).
    readonly whole?: () => Promise<{ readonly key: string; readonly shown: string }>;
    // What the person is asked, where the caller words it better than the action and its service do (a message to a contact).
    readonly title?: string;
    // It goes back to the contact whose task the turn works on, the path that task's closing report takes ungated anyway
    // (s2s/messages/send-guard.ts): outside content is not weighed, since the contact that handed it over is that content.
    // The owner's own guardrail for the action still is.
    readonly returnsToOrigin?: boolean;
    // It only reads (an action declared `read`), or no declaration names it (a gateway request recorded as `api.call`):
    // not an outward action (OutwardAct `reads`).
    readonly reads?: boolean;
    // How the card shows a command; absent for a request.
    readonly program?: ProgramAsk;
    // Whether the caller can wait on a card: false for a runtime whose own clock aborts a paused call. A queued call
    // never waits, so it still queues.
    readonly canWait?: boolean;
    // The caller's own lifetime: its abort ends the wait, never the card.
    readonly signal?: AbortSignal;
}

export type OutwardAnswer = Verdict;

export interface OutwardGate {
    readonly check: (ask: OutwardAsk) => Promise<OutwardAnswer>;
}

const refused = (reason: string): OutwardAnswer => ({ allow: false, reason });

// What the actions the extensions declare do, as a person reads them (the editor's Guardrails rows say the same).
const ACTION_WORDS = new Map([
    ["message.send", "send a message"],
    ["message.edit", "edit a message"],
    ["message.delete", "delete a message"],
    ["reaction.add", "add a reaction"],
    ["reaction.remove", "remove a reaction"],
    ["mail.send", "send an e-mail"],
    ["calendar.write", "change the calendar"],
    ["files.upload", "upload files"],
    ["files.share", "share a file"],
    ["post.create", "publish a post"],
    ["document.register-incoming", "register incoming mail"],
    ["document.register-outgoing", "register outgoing mail"],
    ["case.attach-draft", "add a draft to a case"],
    ["delivery.send", "send a delivery"],
    ["delivery.open", "open a delivery"],
]);

/**
 * What one declared action does, in words: the table's, else its own key read as a verb and its object (`invoice.create`
 * is "create invoice"), since an extension declares its own and no id should reach a person as the question. Pure.
 */
const outwardActionWords = (type: string): string => {
    const known = ACTION_WORDS.get(type);
    if (known !== undefined) {
        return known;
    }
    const [object = "", ...verb] = type.split(".");
    const words = (part: string): string => part.replaceAll(/[-_]+/g, " ").trim();
    return verb.length === 0 ? `do ${words(object)}` : `${words(verb.join(" "))} ${words(object)}`;
};

/** What a person is asked about one outward action: what it does, and through which service. Pure. */
const outwardQuestion = (type: string, service: string): string => `Let the agent ${outwardActionWords(type)} on ${service}?`;

// A declared action the guardrails weigh: let go, refused, or put to a person.
const askOutward = async (deps: OutwardGateDeps, ask: OutwardAsk, decision: GuardrailDecision): Promise<OutwardAnswer> => {
    const { provider, type, conversationId } = ask;
    const item = `${provider}.${type}`;
    // Read whole (a request's body buffered) only where the exact call matters: it is about to be held, or one of the
    // conversation's still waits, which may be this very one.
    const matters = decision.rule === "queue" || decision.rule === "ask" || (conversationId !== undefined && (await anythingAsked(deps.asks, conversationId, "outward")));
    const whole = matters && ask.whole !== undefined ? await ask.whole() : { key: ask.call, shown: ask.call };
    const call = { gate: "outward" as const, provider, type, text: whole.shown };
    const asked = await askPerson(deps.asks, {
        gate: "outward",
        // A caller that cannot wait on a card has nowhere to be asked; a queued call never waits, so it still queues.
        conversationId: decision.rule === "ask" && ask.canWait === false ? undefined : conversationId,
        onlyNamed: true,
        key: `${item}\u0000${whole.key}`,
        words: callWords(call),
        standing: "any",
        wait: { signal: ask.signal },
        rule: () => decision,
        judge: async () => {
            if (decision.rule === "allow") {
                return { run: true };
            }
            const title = ask.title ?? outwardQuestion(type, (await deps.serviceName?.(provider)) ?? provider);
            return {
                card: {
                    kind: "permission",
                    toolName: item,
                    title,
                    displayName: "Outward action",
                    ...opt("program", ask.program),
                    explain: `The owner's guardrails ask before this outward action: the agent waits for your answer.`,
                },
                need: () => ({ title, call, useCase: "outward.actions", item }),
            };
        },
    });
    // With nobody to ask, the approvals queue is the held form of a send.
    return !asked.yes && asked.why === "nowhere" ? refused(`${asked.text} ${DRAFT_REDIRECT}`) : verdictOf(asked);
};

/** The gate every outward action's consult site shares. */
export const createOutwardGate = (deps: OutwardGateDeps): OutwardGate => ({
    check: async (ask) => {
        const reads = ask.reads === true;
        const tainted = ask.returnsToOrigin !== true && ask.conversationId !== undefined && conversationTaintSource(ask.conversationId) !== undefined;
        const decision = outwardRule(deps.guardrails, { ...ask, reads, tainted });
        return reads && decision.rule === "allow" ? { allow: true } : askOutward(deps, ask, decision);
    },
});
