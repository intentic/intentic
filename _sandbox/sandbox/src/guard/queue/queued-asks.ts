import { createHash } from "node:crypto";
import type { Need, QueuedCall as ShownCall, QueuedGate, QueuedNeed } from "@intentic/sandbox-contract/schemas/needs";
import { QUEUED_IN_MAX, QUEUED_TEXT_MAX, QUEUED_WHERE_MAX, QueuedNeedSchema } from "@intentic/sandbox-contract/schemas/queued-need";
import { opt } from "../../opt.js";
import { callWords, declinedWords, queuedWords } from "./queued-words.js";

/* A CALL QUEUED FOR THE OWNER (docs/architecture/guardrails.md, "How a gate queues"). Where the owner's guardrails answer
   `queue`, the call does not run and does not wait: it answers at once, and what waits is a need
   (needs/queued/queued-need.ts). A need outlives the turn and a restart, is drawn wherever the conversation waits, and
   wakes the conversation when the owner answers, so the turn ends when its work does: nothing here is registered with
   the turn's close (guard/held-cards.ts).

   One order for the four gates that queue (a device command, a secret's send, an outward action, a payment): the
   conversation's standing yes first ("Allow everything in this conversation", the auto-approve mark:
   roles/standing-answer.ts), which runs the call as a yes would, where it would have answered the gate's card; then what
   stands for the same call (its need still waiting answers queued again, or, where a standing yes came since, closes and
   runs it; its yes not yet spent runs it once and spends it; its decline refuses with the owner's note); else a new
   need, and the call answers queued.

   2026-12-02: a queued call first raised the gate's permission card and answered at once, and the turn's close held the
   turn open until the card settled, since a card cannot outlive its turn: an overnight turn finished its work and then
   sat waiting on the card. Freezing the card as the turn ended instead left the owner nothing to approve. */

// What the needs offer a gate's queue (needs/queued/queued-need.ts `queuedNeedsOver`), spelled here so guard/ imports
// nothing above it.
export interface QueuedNeeds {
    // The newest queued need for this exact call in this conversation, whatever its status.
    readonly find: (conversationId: string, key: string) => Promise<Need | undefined>;
    // Raises it, drawn and pushed as any need is; the open one with the same key where there is one.
    readonly raise: (conversationId: string, subject: QueuedNeed, title: string, why: string | undefined) => Promise<Need>;
    // Spends a met need's yes: true for the one call that spent it, false where it was spent already.
    readonly spend: (id: string) => Promise<boolean>;
    // Closes a need still waiting whose call a standing yes just ran, so nobody is asked about a call that went through
    // and no later yes runs it a second time; answers the need as it then stands (answered meanwhile, it stays so).
    readonly close: (need: Need) => Promise<Need>;
    // The owner's note on a declined need, where they gave one.
    readonly note: (need: Need) => string | undefined;
}

// One line of the log a queued call writes: which conversation, gate and need, and that it was queued.
export interface QueuedLogLine {
    readonly conversationId: string;
    readonly gate: QueuedGate;
    readonly need?: string;
    readonly useCase?: QueuedNeed["useCase"];
    readonly source?: QueuedNeed["source"];
    readonly queued: true;
}

export interface QueueDeps {
    // Read late: the needs are composed after the gates that queue on them.
    readonly needs: () => QueuedNeeds;
    // The conversation's standing yes, as the card registry reads it; `hardRule` lets only the auto-approve mark answer.
    // One that cannot be read answers no.
    readonly standing: (conversationId: string, hardRule: boolean) => Promise<boolean>;
    readonly log: (fields: QueuedLogLine, message: string) => void;
}

// Where a standing yes reaches a queued call, as it would have reached the gate's card: any, only the auto-approve mark
// (a hard rule's call), or none (a card addressed to the owner alone: a payment).
export type QueuedStanding = "any" | "mark" | "none";

// How a queued call came to run: a standing yes, or the owner's yes on its need, spent now.
// A payment's yes carries the owner's approval of it on the platform, where their editor made one.
export type QueuedYes =
    | { readonly by: "standing" }
    | { readonly by: "owner"; readonly answeredBy: string | undefined; readonly approvalId?: string | undefined };

// The need a call raises the first time, in the gate's words: what its card shows.
export interface QueuedRaise {
    readonly title: string;
    // The agent's own case, where the gate's card carried one (a payment's `--why`): the one field of a need that is
    // the agent's.
    readonly why?: string | undefined;
    readonly subject: Omit<QueuedNeed, "kind" | "key" | "usedAt" | "clipped">;
}

export interface QueuedCall<Answer> {
    readonly conversationId: string;
    readonly gate: QueuedGate;
    // The exact call in the gate's own spelling, hashed with the gate into the need's opaque key.
    readonly key: string;
    readonly standing: QueuedStanding;
    // What the call answers where it does not run, in the words this module gives it: queued, or declined.
    readonly refuse: (text: string, why: "queued" | "declined") => Answer;
    // What the call answers where it runs, as on a yes.
    readonly go: (yes: QueuedYes) => Answer | Promise<Answer>;
}

export interface QueuedAsks {
    // What stands for the same call (its need waiting, its yes unspent, its decline), or undefined where nothing does, so
    // the gate decides afresh.
    readonly reattach: <Answer>(call: QueuedCall<Answer>) => Promise<{ readonly answer: Answer } | undefined>;
    // The gate's `queue` answer. `raised` hears of a new need, so a gate that logs can say queued.
    readonly queue: <Answer>(call: QueuedCall<Answer>, raise: () => QueuedRaise, raised?: (need: Need) => void) => Promise<Answer>;
}

// The need's opaque key for one call: never shown, and the same for the same call in the same gate. Pure.
const queuedKey = (gate: QueuedGate, key: string): string => createHash("sha256").update(`${gate}\u0000${key}`).digest("hex");

// One call at a time per exact call: two of the same call at once find one need rather than raising two, and spend one
// yes once.
const inFlight = new Map<string, Promise<unknown>>();
const oneAtATime = async <T>(lock: string, work: () => Promise<T>): Promise<T> => {
    const mine = (inFlight.get(lock) ?? Promise.resolve()).then(work, work);
    const done = mine.then(
        () => undefined,
        () => undefined,
    );
    inFlight.set(lock, done);
    try {
        return await mine;
    } finally {
        if (inFlight.get(lock) === done) {
            inFlight.delete(lock);
        }
    }
};

// The longest case of the agent's a need carries (NeedSchema `why`).
const WHY_MAX = 280;

// A word cut to its field's size for an owner's card, marked where it was cut.
export const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

// Every word of the call cut to its field's size (schemas/queued-need.ts), its text to what a need holds.
const shownOf = (call: ShownCall): ShownCall => {
    const text = (value: string): string => clip(value, QUEUED_TEXT_MAX);
    switch (call.gate) {
        case "device-command":
            return {
                ...call,
                device: clip(call.device, 200),
                program: text(call.program),
                ...opt("cwd", call.cwd === undefined ? undefined : clip(call.cwd, QUEUED_WHERE_MAX)),
                ...opt("in", call.in === undefined ? undefined : clip(call.in, QUEUED_IN_MAX)),
            };
        case "secret-send":
            return {
                ...call,
                secrets: call.secrets.slice(0, 20).map((name) => clip(name, 200)),
                tool: clip(call.tool, 200),
                ...opt("text", call.text === undefined ? undefined : text(call.text)),
                hosts: call.hosts.slice(0, 50).map((host) => clip(host, 253)),
                place: clip(call.place, 400),
            };
        case "outward":
            return { ...call, provider: clip(call.provider, 200), type: clip(call.type, 200), text: text(call.text) };
        case "payment":
            return {
                ...call,
                amountUsd: clip(call.amountUsd, 40),
                payTo: clip(call.payTo, 200),
                host: clip(call.host, 253),
                network: clip(call.network, 80),
                method: clip(call.method, 16),
                url: clip(call.url, 4000),
            };
        case "card":
            return { ...call, merchantUrl: clip(call.merchantUrl, 4000), merchantHost: clip(call.merchantHost, 253), amount: clip(call.amount, 40), limit: clip(call.limit, 40) };
    }
};

// The call as a need carries it: cut to size (`clipped` where its text was), so the stored need always reads back.
const carried = (drafted: QueuedRaise["subject"], key: string): QueuedNeed => {
    const call = drafted.call;
    const long = (text: string | undefined): boolean => text !== undefined && text.length > QUEUED_TEXT_MAX;
    const clipped =
        call.gate === "device-command"
            ? long(call.program) || (call.cwd !== undefined && call.cwd.length > QUEUED_WHERE_MAX)
            : call.gate === "payment" || call.gate === "card"
              ? false
              : long(call.text);
    return QueuedNeedSchema.parse({
        ...drafted,
        kind: "queued",
        call: shownOf(call),
        ...opt("clipped", clipped ? true : undefined),
        ...opt("item", drafted.item === undefined ? undefined : clip(drafted.item, 400)),
        because: clip(drafted.because, 600),
        ...opt("explain", drafted.explain === undefined ? undefined : clip(drafted.explain, 2000)),
        key,
    });
};

/** A gate's queue over the needs: one per gate, each call's key its own. */
export const createQueuedAsks = (deps: QueueDeps): QueuedAsks => {
    const standsYes = async (call: QueuedCall<unknown>): Promise<boolean> => call.standing !== "none" && (await deps.standing(call.conversationId, call.standing === "mark"));
    const ranStanding = <Answer>(call: QueuedCall<Answer>): Answer | Promise<Answer> => {
        deps.log({ conversationId: call.conversationId, gate: call.gate, queued: true }, "need: a call the guardrails queue ran on the conversation's standing yes");
        return call.go({ by: "standing" });
    };
    // What stands for the call's newest need, or undefined where nothing does: none, its yes spent, withdrawn. Wrapped,
    // since a gate's own answer may be undefined (a device command forwarded).
    const standingFor = async <Answer>(call: QueuedCall<Answer>, need: Need | undefined, askStanding: boolean): Promise<{ readonly answer: Answer } | undefined> => {
        if (need?.subject.kind !== "queued") {
            return undefined;
        }
        const words = callWords(need.subject.call);
        if (need.status === "open" || need.status === "working") {
            if (!askStanding || !(await standsYes(call))) {
                return { answer: call.refuse(queuedWords(need.subject.because, words, need.id), "queued") };
            }
            // A standing yes given since it was queued runs it, and its need closes first: left open, the owner's later
            // yes would wake the conversation to run it a second time.
            const closed = await deps.needs().close(need);
            return closed.status === "cancelled" ? { answer: await ranStanding(call) } : standingFor(call, closed, false);
        }
        if (need.status === "declined") {
            return { answer: call.refuse(declinedWords(words, deps.needs().note(need)), "declined") };
        }
        if (need.status !== "met" || need.subject.usedAt !== undefined || !(await deps.needs().spend(need.id))) {
            return undefined;
        }
        deps.log({ conversationId: call.conversationId, need: need.id, gate: call.gate, queued: true }, "need: a queued call ran on the owner's yes, which is spent");
        return { answer: await call.go({ by: "owner", answeredBy: need.answeredBy, ...opt("approvalId", need.subject.approvalId) }) };
    };
    const lockOf = (call: QueuedCall<unknown>, key: string): string => `${call.conversationId}\u0000${key}`;
    return {
        reattach: (call) => {
            const key = queuedKey(call.gate, call.key);
            return oneAtATime(lockOf(call, key), async () => standingFor(call, await deps.needs().find(call.conversationId, key), true));
        },
        queue: (call, raise, raised) => {
            const key = queuedKey(call.gate, call.key);
            return oneAtATime(lockOf(call, key), async () => {
                if (await standsYes(call)) {
                    return ranStanding(call);
                }
                const stood = await standingFor(call, await deps.needs().find(call.conversationId, key), false);
                if (stood !== undefined) {
                    return stood.answer;
                }
                const drafted = raise();
                const why = drafted.why === undefined ? undefined : clip(drafted.why, WHY_MAX);
                const need = await deps.needs().raise(call.conversationId, carried(drafted.subject, key), drafted.title, why);
                const subject = need.subject.kind === "queued" ? need.subject : carried(drafted.subject, key);
                deps.log(
                    { conversationId: call.conversationId, need: need.id, gate: call.gate, useCase: subject.useCase, source: subject.source, queued: true },
                    "need: a call the guardrails queued waits for the owner",
                );
                raised?.(need);
                return call.refuse(queuedWords(subject.because, callWords(subject.call), need.id), "queued");
            });
        },
    };
};
