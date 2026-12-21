import type { QueuedCall } from "@intentic/sandbox-contract/schemas/needs";
import { fenced, type WakeWords } from "../held-cards.js";
import { opt } from "../../opt.js";

/* WHAT A GATE SAYS OF ONE OF ITS CALLS, in one table for the four gates that queue (guard/queue/queued-asks.ts): a card
   the turn waits on (its wake, held-cards.ts `wakeWords`) and a need the owner answers later (needs/queued/queued-need.ts)
   word the same call alike. Built from a queued need's `call` alone, so the words survive a restart with the need. */

// "a", "a and b", "a, b and c".
const both = (items: readonly string[]): string => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`);

export interface CallWords extends WakeWords {
    // What a different try would look like, as "do not <another>" reads it: `run a different command to do the same thing`.
    readonly another: string;
}

// The arguments beside the command that the yes is also kept for, spelled as the call gave them, so a conversation woken
// after its context was compacted can still make exactly the same call.
const deviceArguments = (call: Extract<QueuedCall, { gate: "device-command" }>): readonly string[] => [
    ...(call.admin === true ? ["admin: true"] : []),
    ...(call.cwd === undefined ? [] : [`cwd: "${call.cwd}"`]),
    ...(call.in === undefined ? [] : [`in: "${call.in}"`]),
];

const deviceWords = (call: Extract<QueuedCall, { gate: "device-command" }>): CallWords => {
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
        another: `${typed ? "type" : "run"} a different command to do the same thing`,
    };
};

/** What a gate says of one call, by the gate. Pure. */
export const callWords = (call: QueuedCall): CallWords => {
    switch (call.gate) {
        case "device-command":
            return deviceWords(call);
        case "secret-send":
            return {
                who: "A person",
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
    }
};

/**
 * What a queued call answers, at once and each time the same call comes again while its need waits. Pure. It is the whole
 * of what a turn is told about a queued call (2026-12-04): the system prompt's paragraph on it (guidance.ts QUEUED) reached
 * every turn while a queued call came in a handful, so what it said (the yes runs it once, who changes the guardrails and
 * where to read them) is said here, where it is read at the moment it applies.
 */
export const queuedWords = (because: string, words: CallWords, need: string | undefined): string =>
    `Queued for the owner: ${because}, so ${words.doing} waits for their yes. ${words.notYet}. ` +
    `It waits for them as a need${need === undefined ? "" : ` (${need})`} with no time limit, and this turn may end while it does: ` +
    `if they allow it, this conversation is woken to make this exact call again, and it goes through then, once. ` +
    `Nothing is broken and nothing refused it, and the same call made again meanwhile gets this same answer. Do not ${words.another}. ` +
    `Only the owner changes what their guardrails queue, on Sandbox ▸ Guardrails; \`guardrails\` prints them.`;

/** What the same call answers once the owner declined its need: their note, where they gave one, and the way round it a no leaves shut. Pure. */
export const declinedWords = (words: CallWords, note: string | undefined): string =>
    `${words.who ?? "The owner"} declined ${words.doing}, so ${words.declinedSo}.${note === undefined ? "" : ` Their note: ${note}`} Do not ${words.another}.`;

export type QueuedAnswer = { readonly decision: "approved" } | { readonly decision: "declined"; readonly note: string | undefined };

/**
 * What the owner's answer to a queued call wakes its conversation with: on a yes, the exact call to make again; on a no
 * with a note, the note. Undefined for a bare no, which wakes nobody, as a bare deny on a card does (turn-resume.ts). Pure.
 */
export const queuedWake = (words: CallWords, answer: QueuedAnswer): string | undefined => {
    const who = words.who ?? "The owner";
    const quoted = (lead: string): string => (words.call === undefined ? `${lead}.` : `${lead}:\n\n${fenced(words.call)}`);
    if (answer.decision === "approved") {
        return (
            `${quoted(`${who} allowed ${words.doing}, which the owner's guardrails had queued for them. ${words.notYet}`)}\n\n` +
            `${words.again} The yes is kept for that exact call and used once; anything different is decided afresh.`
        );
    }
    if (answer.note === undefined) {
        return undefined;
    }
    return (
        `${quoted(`${who} declined ${words.doing}, which the owner's guardrails had queued for them, so ${words.declinedSo}`)}\n\n` +
        `Their note: ${answer.note}\n\nDo not ${words.another}.`
    );
};
