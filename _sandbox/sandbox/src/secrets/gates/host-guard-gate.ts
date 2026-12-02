import { hostAllowed, type HostGuardSetting } from "@intentic/sandbox-contract/policy/secret-hosts";
import { ruleRank } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import type { ProgramAsk } from "@intentic/sandbox-contract/events/requests";
import type { GuardrailDecision, GuardrailRule } from "@intentic/sandbox-contract/schemas/guardrails";
import type { SecretHostGuard } from "@intentic/sandbox-contract/schemas/secrets";
import { type CardDeps, cardRun, type LiveCard, raiseRequest } from "../../guard/card-offers.js";
import { secretSend } from "../../guard/actions.js";
import { guard } from "../../guard/guard.js";
import { type HeldAnswer, type HeldAsks, type HoldDeps, createHeldAsks } from "../../guard/held-asks.js";
import { wakeWords } from "../../guard/held-cards.js";
import { createQueuedAsks, queuedWords } from "../../guard/queue/queued-asks.js";
import { conversationTaintSource, taintWords } from "../../guard/turn-taint.js";
import type { GuardrailsService } from "../../guardrails/guardrails-service.js";
import { guardrailSourceWords } from "../../guardrails/guardrail-gates.js";
import { opt } from "../../opt.js";
import { type HostReading, type GuardedName, guardForName, readHosts } from "../guards/host-guards.js";
import type { SecretTarget } from "../secret-access.js";
import { commandDestination, type Destination, pageDestination, SCRIPT_DESTINATION, serverDestination } from "../secret-destinations.js";

// The check every exit makes before a secret's value leaves: where the reference becomes a value, after the command gate
// has had its say and whatever it said. For a secret whose host guard is on, a use whose every named host is on the list
// goes; one aimed off the list, or anywhere its text cannot show, is answered as the owner's guardrails say for that
// secret (`secrets.newHost`, item its subject: docs/architecture/guardrails.md): allow lets it go as if the guard were off,
// ask raises a card in the live conversation and waits for a person, queue raises the same card and answers at once
// (guard/queue/queued-asks.ts), never refuses. In a turn that took in outside content it answers no looser than
// `outside.risky`, which Comfort queues. A keyring's own list (a secret kept on one of the owner's computers) is that
// computer's, and asks whatever the guardrails say. With nobody to ask, a use that would ask or queue is refused. A
// secret whose guard is off is never asked about here. No judge is consulted, so none can let a guarded use through, and
// none being unreachable does either. The one standing yes is a person's own: a card's "Allow <secret> anywhere in this
// conversation" lets that conversation send it past its guard from then on, until it is taken back on the Grants page. A
// card waits for its answer however long that takes (guard/held-asks.ts): a caller that stops waiting leaves it up, held
// for the turn's close, and a yes given after that wakes the conversation to make the same call again.

export interface HostGuardGateDeps extends CardDeps {
    // Every guard as each secret's own setting has it (a keyring's first), never read through the guardrails: the gate
    // weighs them itself, per use. A rejection (the owner's file exists but cannot be read) refuses rather than lets
    // anything by.
    readonly guards: () => Promise<readonly SecretHostGuard[]>;
    // The owner's guardrails, for `secrets.newHost`. Absent, every use off a list asks, as before the guardrails.
    readonly guardrails?: Pick<GuardrailsService, "rule">;
    // Who may answer a request to loosen a guard; undefined where no owner is recorded, which lets any signed-in person.
    readonly ownerEmail: () => Promise<string | undefined>;
    // Secrets a conversation may send past their guard, answered on this gate's own card; absent keeps every use asking.
    readonly grants?: SecretPasses;
    // Adds hosts to these secrets' host guards for good: the send card's "Always allow <secret> to <host>", the owner's
    // own answer, since adding a host loosens a guard. Absent offers no such answer.
    readonly widenHosts?: (names: readonly string[], hosts: readonly string[]) => Promise<void>;
    readonly hold: HoldDeps;
}

// "Allow <secret> anywhere in this conversation", kept per conversation by registry name.
export interface SecretPasses {
    readonly of: (conversationId: string) => Promise<readonly string[]>;
    readonly add: (conversationId: string, names: readonly string[], by: string | undefined) => Promise<void>;
}

export interface HostGuardCheck {
    // Registry names this use spends (`GITHUB_TOKEN`, `github/token`).
    readonly names: readonly string[];
    readonly target: SecretTarget;
    readonly conversationId: string | undefined;
    readonly signal: AbortSignal;
}

export type HostGuardVerdict = { readonly allow: true; readonly approvedBy?: string } | { readonly allow: false; readonly reason: string };

// The agent asking the owner to loosen a secret's guard, by a host (`secrets hosts … add`) or off (`secrets hosts … off`):
// the one change to a guard it cannot make alone.
export interface WidenRequest {
    readonly subject: string;
    // The guard in force now, and the one asked for.
    readonly from: HostGuardSetting;
    readonly to: HostGuardSetting;
    readonly conversationId: string | undefined;
    readonly signal: AbortSignal;
}

export type WidenVerdict = { readonly approvedBy?: string } | { readonly refusal: string };

export interface HostGuardGate {
    readonly check: (input: HostGuardCheck) => Promise<HostGuardVerdict>;
    readonly widen: (input: WidenRequest) => Promise<WidenVerdict>;
}

// How much of the program the card shows, the command gate's own measure.
const SHOWN = 400;

// A window or a phone app on one of the owner's computers, or a window on the sandbox's own desktop (the typist files
// that one under the machine "desktop"), in words: where a typed value lands.
const placeOf = (target: Extract<SecretTarget, { readonly kind: "window" | "app" }>): string => {
    if (target.kind === "app") {
        return `an app on the phone attached to ${target.machine}`;
    }
    const where = target.machine === "desktop" ? "the sandbox's desktop" : target.machine;
    return `${target.program === undefined ? "a window" : `${target.program}'s window`} on ${where}`;
};

// A window and an app name no site, so a value typed into one goes where no host guard can follow: it reads like a
// script, whose destination cannot be read either, and a host-guarded secret asks.
const destinationOf = (target: SecretTarget): Destination => {
    switch (target.kind) {
        case "page":
            return pageDestination(target.url);
        case "mcp":
            return serverDestination(target.url);
        case "program":
            return target.language === "bash" ? commandDestination(target.text) : SCRIPT_DESTINATION;
        case "window":
        case "app":
            return { certain: false, why: `it is typed into ${placeOf(target)}, which names no site its host guard could check` };
    }
};

const nounOf = (target: SecretTarget): string => {
    switch (target.kind) {
        case "page":
            return "page";
        case "mcp":
            return "call";
        case "program":
            return target.language === "bash" ? "command" : "script";
        case "window":
        case "app":
            return "typing";
    }
};

// What tells one use apart from another to the same names: the page, the program's text, or the window or app.
const whereOf = (target: SecretTarget): string => {
    switch (target.kind) {
        case "page":
            return target.url;
        case "mcp":
            return `${target.tool}\u0000${target.url}`;
        case "program":
            return target.text;
        case "window":
            return `${target.machine}\u0000${target.program ?? ""}`;
        case "app":
            return `${target.machine}\u0000${target.serial}`;
    }
};

// "a", "a or b", "a, b or c": every host written out, since "one of 3 hosts" gives nobody anything to check.
const either = (items: readonly string[]): string =>
    items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} or ${items.at(-1) ?? ""}`;
const both = (items: readonly string[]): string =>
    items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`;

// Each guarded secret's list, in one clause.
const listOf = (entry: GuardedName): string =>
    entry.hosts.length === 0
        ? `${entry.name}'s host guard asks before every use`
        : `${entry.name}'s host guard lets it go unasked only to ${either(entry.hosts)}`;
const listsOf = (guarded: readonly GuardedName[]): string => guarded.map(listOf).join("; ");

type Asked = Exclude<HostReading, { readonly destination: "none" | "inside" }>;

// What the card and the refusal both say: the lists, then what this use does against them.
const sentenceOf = (reading: Asked, target: SecretTarget): string => {
    const noun = nounOf(target);
    const them = reading.guarded.length === 1 ? "it" : "them";
    if (target.kind === "window" || target.kind === "app") {
        return `${listsOf(reading.guarded)}, and this would type ${them} into ${placeOf(target)}, which names no site to check.`;
    }
    if (reading.destination === "outside") {
        if (target.kind === "page") {
            return `${listsOf(reading.guarded)}, and this page is on ${both(reading.hosts)}.`;
        }
        // The server's tool named, since the card is the one place the person sees which call carries it.
        const what = target.kind === "mcp" ? `call to ${target.tool}` : noun;
        return `${listsOf(reading.guarded)}, and this ${what} would send ${them} to ${both(reading.hosts)}.`;
    }
    return `${listsOf(reading.guarded)}, and where this ${noun} sends ${them} cannot be read from it: ${reading.why}.`;
};

const titleOf = (reading: Asked, target: SecretTarget): string => {
    const names = both(reading.guarded.map((entry) => entry.name));
    if (target.kind === "window" || target.kind === "app") {
        return `Type ${names} into ${placeOf(target)}?`;
    }
    if (reading.destination === "outside") {
        return target.kind === "page" ? `Type ${names} into a page on ${both(reading.hosts)}?` : `Send ${names} to ${both(reading.hosts)}?`;
    }
    return `Send ${names} where its host guard can't check?`;
};

// Every place `token` sits in `text`, as spans; a reference token never overlaps itself.
const occurrences = (text: string, token: string): { readonly start: number; readonly end: number }[] => {
    const found: { readonly start: number; readonly end: number }[] = [];
    for (let at = text.indexOf(token); at !== -1; at = text.indexOf(token, at + token.length)) {
        found.push({ start: at, end: at + token.length });
    }
    return found;
};

// The program the card holds, with every guarded reference marked: the part the card is about.
const programAskOf = (target: SecretTarget, guarded: readonly GuardedName[]): ProgramAsk | undefined => {
    if (target.kind !== "program") {
        return undefined;
    }
    const text = target.text.slice(0, SHOWN);
    const spans = guarded.flatMap((entry) => occurrences(text, `{{secret:${entry.name}}}`)).toSorted((left, right) => left.start - right.start);
    return { text, language: target.language, truncated: target.text.length > SHOWN, spans };
};

// What the agent reads for each way a card can end, and for having nobody to ask.
const TO_SEND_FREELY =
    "To use it without a card, keep every host the command names on its list (`secrets hosts` shows it) and let the reader follow where it goes: a curl, wget or git command — piped into a reader like `jq` or `head`, or joined to more by `&&` or `;` — is read, but a script, an interpreter (`python -c`, `node -e`), a subshell, `curl -L`, or a host from a variable filled in as it runs is not (one set to a plain value earlier in the line, `R=https://…; curl $R/x`, is read).";
const refusal = (sentence: string, ending: string): HostGuardVerdict => ({ allow: false, reason: `${sentence} ${ending}` });

// The card's question, and what a no leaves standing: turning the guard off, or adding hosts to it.
const wideningTitle = (request: WidenRequest): string => {
    if (!request.to.guard) {
        return `Turn off ${request.subject}'s host guard, so the agent may send it anywhere?`;
    }
    const added = request.to.hosts.filter((host) => !request.from.hosts.includes(host));
    return `Let the agent also send ${request.subject} to ${both(added)} without asking?`;
};
const declinedOf = (request: WidenRequest): string =>
    request.to.guard ? `The owner kept those hosts off ${request.subject}'s host guard` : `The owner kept ${request.subject}'s host guard on`;

// The guard as it stands, for the card's explanation.
const standing = (request: WidenRequest): string =>
    request.from.hosts.length === 0
        ? `${request.subject}'s host guard asks before every use now.`
        : `${request.subject}'s host guard lets it go unasked only to ${either(request.from.hosts)} now. Anything else asks first, every time.`;

// What a call that stopped waiting on a card reads: nothing happened yet, the card is up, and how to collect its answer.
const STILL_WAITING =
    "The card stays up until it is answered. Make exactly the same call again to collect the answer, or carry on with other work and end your turn: if it is allowed after, you are woken to make the call again.";

const widen = async (deps: HostGuardGateDeps, asks: HeldAsks<WidenVerdict>, request: WidenRequest): Promise<WidenVerdict> => {
    const card = cardRun(deps, request.conversationId);
    // Asked in the conversation whoever started its turn: a card nobody has answered yet waits, and only a call with no
    // live conversation to ask in is refused.
    if (card === undefined) {
        return {
            refusal:
                `Only the owner can loosen ${request.subject}'s host guard, and there is no live conversation to ask in. ` +
                "Do not retry: say which host the task needed, so the owner can add it on the Secrets view.",
        };
    }
    const asked = {
        conversationId: card.conversationId,
        key: `${request.subject}\u0000${JSON.stringify(request.to)}`,
        waiting: () => ({
            refusal: `Still waiting for the owner to answer the card asking to loosen ${request.subject}'s host guard; nothing changed yet. ${STILL_WAITING}`,
        }),
        signal: request.signal,
    };
    return (
        asks.reattach(asked) ??
        asks.ask(asked, {
            raise: (ended) => askToWiden(deps, card, request, ended),
            told: wakeWords({
                doing: `loosening ${request.subject}'s host guard`,
                notYet: "Nothing has changed yet",
                again: "Make the same request again now, with the same hosts.",
                declinedSo: "the guard is unchanged",
                refrain: "Do not ask again for the same change.",
            }),
            held: deps.hold.held,
            finished: deps.hold.finished(card.conversationId),
        })
    );
};

// Raises the widening card and settles with the owner's answer; `ended` settles it unanswered.
const askToWiden = async (deps: HostGuardGateDeps, card: LiveCard, request: WidenRequest, ended: AbortSignal): Promise<HeldAnswer<WidenVerdict>> => {
    const owner = await deps.ownerEmail();
    const raised = await raiseRequest(deps, card, {
        kind: "permission",
        onAbort: { kind: "permission", requestId: "", decision: "deny" },
        raised: (requestId) => ({
            kind: "permission",
            requestId,
            toolName: "secrets.hosts",
            title: wideningTitle(request),
            displayName: "Loosen host guard",
            explain: standing(request),
            reason: "only the owner can loosen a secret's host guard",
        }),
        // The owner's own guard, so only the owner loosens it; checked against the identity verified on the reply.
        mayAnswer: (caller) =>
            owner === undefined || caller?.email.toLowerCase() === owner.toLowerCase()
                ? undefined
                : `Only the owner (${owner}) can loosen a secret's host guard.`,
        approves: (reply) => reply.decision !== "deny",
        signal: ended,
    });
    if (raised.decision === "approved") {
        return { answer: raised.caller === undefined ? {} : { approvedBy: raised.caller.email }, outcome: { decision: "approved" } };
    }
    if (raised.decision === "declined") {
        return {
            answer: { refusal: `${declinedOf(request)}: nothing changed. Do not ask again for the same change.` },
            outcome: { decision: "declined", ...opt("feedback", raised.reply.feedback) },
        };
    }
    return {
        answer: {
            refusal: `The turn ended before anyone answered, so the guard is unchanged. Say which host the task needed, so the owner can add it on the Secrets view.`,
        },
        outcome: { decision: "unanswered" },
    };
};

// Whether a person already let this conversation send every one of these past its guard. An unreadable grant file reads
// as no, which asks rather than sends.
const passed = async (deps: HostGuardGateDeps, conversationId: string, names: readonly string[]): Promise<boolean> => {
    if (deps.grants === undefined) {
        return false;
    }
    // allow(silent-catch): an unreadable grant file reads as no grant, which asks a person rather than sends.
    const granted = await deps.grants.of(conversationId).catch((): readonly string[] => []);
    return names.every((name) => granted.includes(name));
};

// "Always allow <secret> to <host>": the hosts go on each secret's list, so every later use there goes unasked, in any
// conversation. Adding a host loosens a guard, which is the owner's alone (secret-hosts.routes.ts), so anyone else's pick
// of it lets this one use go and keeps nothing. Kept before the use goes, so the very next one reads it.
const keepHosts = async (deps: HostGuardGateDeps, names: readonly string[], hosts: readonly string[] | undefined, by: string | undefined): Promise<void> => {
    if (hosts === undefined || deps.widenHosts === undefined) {
        return;
    }
    const owner = await deps.ownerEmail();
    if (owner !== undefined && by?.toLowerCase() !== owner.toLowerCase()) {
        return;
    }
    // allow(silent-catch): the owner's yes for this use stands either way; a host not kept only asks again next time.
    await deps.widenHosts(names, hosts).catch(() => undefined);
};

// The send card for one use: raised, and settled with the person's answer; `ended` settles it unanswered.
const askToSend = async (
    deps: HostGuardGateDeps,
    card: LiveCard,
    input: HostGuardCheck,
    reading: Asked,
    ended: AbortSignal,
    queued: boolean,
): Promise<HeldAnswer<HostGuardVerdict>> => {
    const sentence = sentenceOf(reading, input.target);
    const names = reading.guarded.map((entry) => entry.name);
    const program = programAskOf(input.target, reading.guarded);
    // Only where the use names its hosts: a script or a window has none to add.
    const hosts = reading.destination === "outside" && deps.widenHosts !== undefined ? reading.hosts : undefined;
    const raised = await raiseRequest(deps, card, {
        kind: "permission",
        // `deny` in the abort stand-in reads a stopped turn as "not sent", never as a yes nobody gave.
        onAbort: { kind: "permission", requestId: "", decision: "deny" },
        raised: (requestId) => ({
            kind: "permission",
            requestId,
            toolName: input.target.tool,
            title: titleOf(reading, input.target),
            displayName: "Send secret",
            ...opt("program", program),
            explain: sentence,
            ...opt("alwaysLabel", deps.grants === undefined ? undefined : `Allow ${both(names)} anywhere in this conversation`),
            ...opt("keepLabel", hosts === undefined ? undefined : `Always allow ${both(names)} to ${both(hosts)}`),
        }),
        approves: (reply) => reply.decision !== "deny",
        queued,
        signal: ended,
    });
    if (raised.decision === "unanswered") {
        return {
            answer: refusal(
                sentence,
                "The turn ended before anyone answered, so it was not used. Carry on without it and say what you left undone; ask again only if somebody is around.",
            ),
            outcome: { decision: "unanswered" },
        };
    }
    if (raised.decision === "declined") {
        const feedback = raised.reply.feedback?.trim();
        return {
            answer: refusal(
                sentence,
                feedback || "The person declined: it was not used. Do not retry, and do not look for another way to send it there.",
            ),
            outcome: { decision: "declined", ...opt("feedback", feedback) },
        };
    }
    if (raised.reply.decision === "always" && raised.reply.keep === true) {
        await keepHosts(deps, names, hosts, raised.caller?.email);
    } else if (raised.reply.decision === "always") {
        // Kept before the use goes, so the very next one reads it; a write that fails costs only a second card.
        // allow(silent-catch): the person's yes for this use stands either way; a grant not kept only asks again next time.
        await deps.grants?.add(card.conversationId, names, raised.caller?.email).catch(() => undefined);
    }
    return {
        answer: raised.caller === undefined ? { allow: true } : { allow: true, approvedBy: raised.caller.email },
        outcome: { decision: "approved" },
    };
};

// The exact use within its conversation: the same names to the same place by the same text.
const sendKey = (input: HostGuardCheck): string => [input.target.tool, ...input.names, whereOf(input.target)].join("\u0000");

// What the owner's guardrails answer for one secret a use sends off its list. A keyring's own list asks whatever they say.
type NewHost = { readonly rule: GuardrailRule; readonly decision?: GuardrailDecision };
const KEYRING_ASKS: NewHost = { rule: "ask" };

// Whether this secret is one the use sends off its list: every one of them where the destination cannot be read, else one
// whose list leaves out a host the use names.
const offList = (reading: Asked, entry: GuardedName): boolean =>
    reading.destination === "unreadable" || reading.hosts.some((host) => !hostAllowed(entry.hosts, host));

// The secrets a use sends off their lists that the guardrails do not let go, each with its answer, and the reading narrowed
// to them, so the card and the refusal name only what holds the use.
const heldBy = (
    deps: HostGuardGateDeps,
    guards: readonly SecretHostGuard[],
    reading: Asked,
    tainted: boolean,
): { readonly rule: GuardrailRule; readonly decision?: GuardrailDecision; readonly reading: Asked } | undefined => {
    const answers = reading.guarded
        .filter((entry) => offList(reading, entry))
        .map((entry) => {
            const guarded = guardForName(guards, entry.name);
            if (guarded?.source === "keyring") {
                return { entry, answer: KEYRING_ASKS };
            }
            const decision = deps.guardrails?.rule("secrets.newHost", { item: guarded?.subject ?? entry.name, tainted, risky: true }) ?? {
                rule: "ask",
                source: "posture",
            };
            return { entry, answer: { rule: decision.rule, decision } satisfies NewHost };
        });
    const held = answers.filter(({ answer }) => answer.rule !== "allow");
    const strictest = held.reduce<NewHost | undefined>(
        (most, { answer }) => (most === undefined || ruleRank(answer.rule) > ruleRank(most.rule) ? answer : most),
        undefined,
    );
    if (strictest === undefined) {
        return undefined;
    }
    // Only the secrets the guardrails let go drop out: one on its list stays named, as it always was.
    const allowed = new Set(answers.filter(({ answer }) => answer.rule === "allow").map(({ entry }) => entry));
    if (allowed.size === 0) {
        return { rule: strictest.rule, ...opt("decision", strictest.decision), reading };
    }
    const guarded = reading.guarded.filter((entry) => !allowed.has(entry));
    const narrowed: Asked =
        reading.destination === "outside"
            ? { ...reading, guarded, hosts: reading.hosts.filter((host) => guarded.some((entry) => !hostAllowed(entry.hosts, host))) }
            : { ...reading, guarded };
    return { rule: strictest.rule, ...opt("decision", strictest.decision), reading: narrowed };
};

// Why a use is queued rather than asked about, as the agent reads it: outside content, or the owner's own answer.
const queuedBecause = (conversationId: string, decision: GuardrailDecision | undefined): string => {
    const source = conversationTaintSource(conversationId);
    return decision?.source === "outside"
        ? `this turn took in outside content${source === undefined ? "" : ` (${taintWords(source)})`}`
        : `the owner's guardrails hold it for them${decision === undefined ? "" : ` ${guardrailSourceWords(decision)}`}`;
};

// The guards and what this use's destination means against them, or the refusal an unreadable guard file gives.
const readUse = async (
    deps: HostGuardGateDeps,
    input: HostGuardCheck,
): Promise<{ readonly guards: readonly SecretHostGuard[]; readonly read: HostReading } | HostGuardVerdict> => {
    try {
        const guards = await deps.guards();
        return { guards, read: readHosts(guards, input.names, destinationOf(input.target)) };
    } catch {
        return {
            allow: false,
            reason:
                "The secret could not be used: the owner's secret host guards could not be read, so it was refused rather than sent on a guess. " +
                "Do not retry: tell the owner their secret host guards are unreadable.",
        };
    }
};

// A gate's two registries of send cards: asked (the call waits) and queued (it answers at once).
interface SendCards {
    readonly asked: HeldAsks<HostGuardVerdict>;
    readonly queued: ReturnType<typeof createQueuedAsks<HostGuardVerdict>>;
}

type Held = NonNullable<ReturnType<typeof heldBy>>;

// A use the guardrails ask or queue, in a live conversation: the same use's card again, else a new one, asked or queued.
const holdUse = (deps: HostGuardGateDeps, cards: SendCards, input: HostGuardCheck, card: LiveCard, held: Held): Promise<HostGuardVerdict> => {
    const { reading } = held;
    const sentence = sentenceOf(reading, input.target);
    const names = reading.guarded.map((entry) => entry.name);
    const key = sendKey(input);
    const asked = {
        conversationId: card.conversationId,
        key,
        waiting: () => refusal(sentence, `Still waiting for a person to answer the card: it has not been used yet. ${STILL_WAITING}`),
        signal: input.signal,
    };
    const queuedCall = {
        conversationId: card.conversationId,
        key,
        queued: (): HostGuardVerdict =>
            refusal(
                sentence,
                queuedWords({
                    because: queuedBecause(card.conversationId, held.decision),
                    waiting: `sending ${both(names)} there`,
                    notYet: "It has not been used yet",
                    another: "send it another way or somewhere else",
                }),
            ),
        signal: input.signal,
    };
    // The same use again, while its card is up or its answer uncollected: no second card, asked or queued.
    const open = cards.asked.reattach(asked) ?? cards.queued.reattach(queuedCall);
    if (open !== undefined) {
        return open;
    }
    const toHold = (queued: boolean) => ({
        raise: (ended: AbortSignal) => askToSend(deps, card, input, reading, ended, queued),
        told: wakeWords({
            who: "A person",
            doing: `sending ${both(names)} past its host guard`,
            ...opt("call", input.target.kind === "window" || input.target.kind === "app" ? undefined : whereOf(input.target)),
            notYet: "It has not been used yet",
            again: "Make it now with exactly the same call: the same tool and exactly the same text.",
            declinedSo: "it was not used",
            refrain: "Do not retry, and do not look for another way to send it there.",
        }),
        held: deps.hold.held,
        finished: deps.hold.finished(card.conversationId),
    });
    return held.rule === "queue" ? cards.queued.queue(queuedCall, toHold(true)) : cards.asked.ask(asked, toHold(false));
};

// A use the guardrails do not allow: never refuses, a person's pass lets it go, nowhere to ask (no card) refuses, else
// the card, asked or queued.
const answerHeld = async (
    deps: HostGuardGateDeps,
    cards: SendCards,
    input: HostGuardCheck,
    held: Held,
    card: LiveCard | undefined,
): Promise<HostGuardVerdict> => {
    const sentence = sentenceOf(held.reading, input.target);
    const names = held.reading.guarded.map((entry) => entry.name);
    if (held.rule === "never") {
        const why = held.decision === undefined ? "" : `, ${guardrailSourceWords(held.decision)}`;
        return refusal(
            sentence,
            `Your owner's guardrails do not let ${both(names)} go there${why}: it was not used. Do not retry, and do not look for another way to send it there.`,
        );
    }
    if (card === undefined) {
        return refusal(
            sentence,
            `There is no live conversation to ask in: it was not used. Do not retry: carry on without it, and say what you left undone. ${TO_SEND_FREELY}`,
        );
    }
    if (await passed(deps, card.conversationId, names)) {
        return { allow: true };
    }
    return holdUse(deps, cards, input, card, held);
};

export const createHostGuardGate = (deps: HostGuardGateDeps): HostGuardGate => {
    // One registry per kind of card, so a widening never answers a send, and a queued send answers at once again.
    const widenings = createHeldAsks<WidenVerdict>();
    const cards: SendCards = { asked: createHeldAsks<HostGuardVerdict>(), queued: createQueuedAsks<HostGuardVerdict>() };
    return {
        widen: (request) => widen(deps, widenings, request),
        check: async (input) => {
            const use = await readUse(deps, input);
            if ("allow" in use) {
                return use;
            }
            const { guards, read } = use;
            if (read.destination === "none" || read.destination === "inside") {
                return { allow: true };
            }
            const tainted = input.conversationId !== undefined && conversationTaintSource(input.conversationId) !== undefined;
            const held = heldBy(deps, guards, read, tainted);
            const card = cardRun(deps, input.conversationId);
            const verdict = guard(secretSend, {
                guarded: true,
                destination: read.destination,
                rule: held?.rule ?? "allow",
                canPark: card !== undefined,
            });
            if (verdict.effect === "allow" || held === undefined) {
                return { allow: true };
            }
            return answerHeld(deps, cards, input, held, verdict.effect === "deny" ? undefined : card);
        },
    };
};
