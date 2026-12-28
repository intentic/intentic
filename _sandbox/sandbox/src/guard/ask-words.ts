import type { AskWords, GateNeed, QueuedCall } from "@intentic/sandbox-contract/schemas/queued-need";
import type { DrawnCard } from "./card-offers.js";
import { opt } from "../opt.js";

/* WHAT A GATE SAYS OF ONE CALL A PERSON IS ASKED ABOUT, for every way it can come out. A gate gives the parts once
   (`AskWords`, kept with the need its call raises); every sentence the agent reads of the call is built from them here, so
   a call that waited, one that stopped waiting and one the guardrails queued (guard/ask-person.ts) read alike, in the answer
   to the call and in the wake that follows a late one, before a restart and after it. */

export type { AskWords };

// Why a call did not go: the gate's own floor refused it, there is nowhere to ask, the guardrails refuse it, nobody has
// answered it yet, the guardrails queued it, a person said no, or its turn was stopped with nobody's answer.
type NotYes = "refused" | "nowhere" | "never" | "waiting" | "queued" | "declined" | "unanswered";

/** What a call a person may be asked about came to (guard/ask-person.ts `askPerson`). */
export interface AskYes {
    readonly yes: true;
    // What let it go: the gate's floor had nothing to ask, the owner's guardrails, the conversation's standing yes, or a
    // person's yes, on the card an asked call is drawn as or on a queued call's need.
    readonly by: "gate" | "guardrails" | "standing" | "card" | "need";
    readonly approvedBy?: string;
    // The owner's approval of a payment or a purchase on the platform, where their editor made one.
    readonly approvalId?: string;
    // The card that carried the yes, for a receipt drawn under it.
    readonly card?: DrawnCard;
}
export interface AskNo {
    readonly yes: false;
    readonly why: NotYes;
    readonly text: string;
}
export type Asked = AskYes | AskNo;

export const askNo = (words: AskWords, why: NotYes, text: string, lead: string | undefined = words.lead): AskNo => ({
    yes: false,
    why,
    text: lead === undefined ? text : `${lead} ${text}`,
});

// "a", "a and b", "a, b and c".
const both = (items: readonly string[]): string => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`);

// The arguments beside the command that the yes is also kept for, spelled as the call gave them, so a conversation woken
// after its context was compacted can still make exactly the same call.
const deviceArguments = (call: Extract<QueuedCall, { gate: "device-command" }>): readonly string[] => [
    ...(call.admin === true ? ["admin: true"] : []),
    ...(call.cwd === undefined ? [] : [`cwd: "${call.cwd}"`]),
    ...(call.in === undefined ? [] : [`in: "${call.in}"`]),
];

const deviceWords = (call: Extract<QueuedCall, { gate: "device-command" }>): AskWords => {
    const typed = call.how === "typed";
    const admin = call.admin === true;
    const named = deviceArguments(call);
    return {
        doing: `${typed ? "typing this" : admin ? "running this as administrator" : "running this"} on "${call.device}"`,
        call: call.program,
        notYet: `It has not ${typed ? "been typed" : "run"} yet`,
        again: typed
            ? "Type it now with exactly the same call: the same tool and exactly the same text."
            : `Run it now with exactly the same call: the same tool, the same command and the same arguments${named.length === 0 ? "" : `, ${both(named)} included`}.`,
        declinedSo: `it did not ${typed ? "get typed" : "run"}`,
        another: `${typed ? "type" : "run"} a different command${admin ? ", or raise Windows' own prompt," : ""} to do the same thing`,
    };
};

/** What a gate that queues says of one of its calls, by the gate. Pure. */
export const callWords = (call: QueuedCall): AskWords => {
    switch (call.gate) {
        case "device-command":
            return deviceWords(call);
        case "secret-send":
            return {
                doing: `sending ${both(call.secrets)} past its host guard`,
                ...opt("call", call.text),
                notYet: "It has not been used yet",
                again: "Make it now with exactly the same call: the same tool and exactly the same text.",
                declinedSo: "it was not used",
                another: "send it another way or somewhere else",
            };
        case "outward":
            return {
                doing: `the ${call.provider} ${call.type} action`,
                call: call.text,
                notYet: "Nothing has been sent yet",
                again: "Make exactly the same call again now.",
                declinedSo: "nothing was sent",
                another: "send it another way",
            };
        case "payment":
            return {
                doing: `paying $${call.amountUsd} to ${call.host}`,
                call: `wallet fetch ${call.method} ${call.url}`,
                notYet: "Nothing has been paid yet",
                again: "Make exactly the same request again now: the same method, URL and body. It pays once, at the price the owner saw.",
                declinedSo: "nothing was spent",
                another: "pay for it another way",
            };
        case "card":
            return {
                doing: `a one-purchase card for ${call.amount} ${call.currency.toUpperCase()} at ${call.merchantHost}`,
                call: `wallet card --merchant ${call.merchantUrl} --amount ${call.amount} --currency ${call.currency} --rail ${call.rail}`,
                notYet: "No card has been made yet",
                again: "Run exactly the same `wallet card` command again now: the same merchant, amount, currency and rail. It makes one card, bound to that merchant and amount.",
                declinedSo: "no card was made",
                another: "pay for it another way",
            };
        case "manage":
            return {
                doing: `\`${call.action}\``,
                call: call.text,
                notYet: "It has not been done yet",
                again: "Run exactly the same `manage` command again now, with the same inputs.",
                declinedSo: "it was not done",
                another: "do the same thing another way",
            };
    }
};

/** What the gate said of a call, read off its need; one from a sandbox older than its `words` says them by its `call`. Pure. */
export const wordsOf = ({ words, call }: Pick<GateNeed, "words" | "call">): AskWords | undefined => words ?? (call === undefined ? undefined : callWords(call));

const mid = (words: AskWords): string => words.who ?? "the owner";
const opening = (words: AskWords): string => words.who ?? "The owner";
// A note is the person's own last word on it, so it may ask for the very other way a bare no leaves shut.
const notAnother = (words: AskWords, note?: string): string =>
    words.another === undefined ? "" : `Do not ${words.another}${note === undefined ? "" : ", unless their note asks for it"}.`;
const ending = (sentence: string): string => (sentence === "" ? "" : ` ${sentence}`);

/** What a call that stops waiting answers while its card is still up: nothing ran and nothing refused it, and the same call collects the answer. Pure. */
export const waitingWords = (words: AskWords): string =>
    `Still waiting for ${mid(words)}: a card asks them to allow ${words.doing}. ${words.notYet}, and nothing failed or refused it. ` +
    `The card stays up until they answer: make exactly the same call again to wait for their answer, and if they allow it after this ` +
    `turn ends you are woken to make it then.${ending(notAnother(words))}`;

/**
 * What a queued call answers, at once and each time the same call comes again while its need waits. Pure. It is the whole
 * of what a turn is told about a queued call (2026-12-04): the system prompt's paragraph on it (guidance.ts QUEUED) reached
 * every turn while a queued call came in a handful, so what it said (the yes runs it once, who changes the guardrails and
 * where to read them) is said here, where it is read at the moment it applies.
 */
export const queuedWords = (because: string, words: AskWords, need: string | undefined): string =>
    `Queued for ${mid(words)}: ${because}, so ${words.doing} waits for their yes. ${words.notYet}. ` +
    `It waits for them as a need${need === undefined ? "" : ` (${need})`} with no time limit, and this turn may end while it does: ` +
    `if they allow it, this conversation is woken to make this exact call again, and it goes through then, once. ` +
    `Nothing is broken and nothing refused it, and the same call made again meanwhile gets this same answer.` +
    `${need === undefined ? "" : ` \`needs cancel ${need}\` takes it back.`}${ending(notAnother(words))} ` +
    `Only the owner changes what their guardrails queue, on Sandbox ▸ Guardrails; \`guardrails\` prints them.`;

/** Said after `queuedWords` where the call took the place of earlier ones (queue/queued-asks.ts `standsInFor`), by their needs. Pure. */
export const replacedWords = (needs: readonly string[]): string =>
    needs.length === 0
        ? ""
        : ` It took the place of what you asked before with the same secrets for the same place (${both(needs)}), so the owner is asked once: nothing wakes you for that any more. ` +
          `If you need that call as well, make it again, and both wait.`;

/** What the call answers once a person said no to it: their note, where they gave one, and the way round it a no leaves shut. Pure. */
export const declinedWords = (words: AskWords, note: string | undefined): string =>
    `${opening(words)} declined ${words.doing}, so ${words.declinedSo}.${note === undefined ? "" : ` Their note: ${note}`}${ending(notAnother(words, note))}`;

/** What the call answers where its turn was stopped before anybody did. Pure. */
export const unansweredWords = (words: AskWords): string => `The turn ended before anyone answered about ${words.doing}, so ${words.declinedSo}.`;

/** What the call answers where a person would be asked and none can be: no live turn, nowhere to queue, a caller that cannot wait. Pure. */
export const nowhereWords = (words: AskWords): string => `There is nowhere to ask ${mid(words)} about ${words.doing} from here, so ${words.declinedSo}.`;

/** What the call answers where the owner's guardrails refuse it; `where` is the clause that says which answer of theirs. Pure. */
export const neverWords = (words: AskWords, where: string): string =>
    `The owner's guardrails do not allow ${words.doing}, ${where}, so ${words.declinedSo}.${ending(notAnother(words))}`;

// A fence longer than any run of backticks in the text, so a command quoting backticks cannot close it early.
const fenced = (text: string): string => {
    const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((run) => run[0].length));
    const fence = "`".repeat(Math.max(3, longest + 1));
    return `${fence}\n${text}\n${fence}`;
};

/**
 * What an answer no call was waiting for wakes its conversation with: on a yes, the exact call to make again; on a no with
 * a note, the note. Undefined for a bare no, which wakes nobody, as a resumed turn treats a bare deny (turn-resume.ts). Pure.
 */
export const wakeWords = (words: AskWords, answer: { readonly yes: true } | { readonly yes: false; readonly note: string | undefined }): string | undefined => {
    const quoted = (sentence: string): string => (words.call === undefined ? `${sentence}.` : `${sentence}:\n\n${fenced(words.call)}`);
    if (answer.yes) {
        return (
            `${quoted(`${opening(words)} allowed ${words.doing}, which waited for their answer. ${words.notYet}`)}\n\n` +
            `${words.again} The yes is kept for that exact call and used once; anything different is decided afresh.`
        );
    }
    if (answer.note === undefined) {
        return undefined;
    }
    const shut = notAnother(words, answer.note);
    return (
        `${quoted(`${opening(words)} declined ${words.doing}, which waited for their answer, so ${words.declinedSo}`)}\n\n` +
        `Their note: ${answer.note}${shut === "" ? "" : `\n\n${shut}`}`
    );
};
