import { createHash } from "node:crypto";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { GuardrailRule } from "@intentic/sandbox-contract/schemas/guardrails";
import { isOpenNeed, type Need, type QueuedCall as ShownCall, type QueuedNeed } from "@intentic/sandbox-contract/schemas/needs";
import {
    type AskedNeed,
    type AskGate,
    type GateNeed,
    GateNeedSchema,
    isGateNeed,
    OUTSIDE_HOPS_MAX,
    type OutsideHop,
    QUEUED_IN_MAX,
    QUEUED_TEXT_MAX,
    QUEUED_WHERE_MAX,
    type StandingReach,
} from "@intentic/sandbox-contract/schemas/queued-need";
import { opt } from "../../opt.js";
import { type Asked, askNo, type AskWords, declinedWords, queuedWords, replacedWords, unansweredWords, waitingWords } from "../ask-words.js";

/* THE NEED BEHIND EVERY ASK: the half of a person's ask
   (guard/ask-person.ts) that holds what was asked until it is answered. The call may not wait that long: a device call has
   under a minute before the agent's MCP client reports a timeout, a CLI's connection goes when its job is stopped or the
   agent moves on, and a turn ends when its work does. So a call a person must answer is a need (needs/queued/
   queued-need.ts), which outlives the call, the turn and a restart, is drawn wherever the conversation waits, and wakes the
   conversation where no call was there to hear the answer. The guardrails' `ask` and `queue` differ only in how long the
   call holds on it: as long as it may, or not at all.

   What stands for the same call decides it. Its need still open: the call holds on it, or, where it would go through unasked
   by now (a standing yes, or the owner's guardrails as they are), closes it and goes. Its yes not yet spent, on the
   approvals ledger and never on the need's own word: it runs once, and the yes is spent. Its no: a queued call is refused
   with it while the guardrails still hold the call, and an asked one hears it once, where nobody had. Else a new need,
   unless the conversation's standing yes ("Allow everything in this conversation", the auto-approve mark:
   roles/standing-answer.ts) answers it.

   Two of the same call at once share one need, and its one yes lets one of them go: the other is decided afresh.

   A queued call the agent words anew takes the place of its earlier tries (`standsInFor`), so a person is asked once. The
   agent is told, and an earlier one it makes again waits beside the later. 2026-12-28: nine tries at one check of two
   signing keys put up nine cards with one title, and the owner allowed three before asking why the card stayed.

   2026-12-02: a queued call first raised the gate's permission card and answered at once, and the turn's close held the
   turn open until the card settled: an overnight turn finished its work and then sat waiting on the card. 2026-12-21: an
   asked call did so until its ask became a need too; a turn held that way neither landed its work nor let the sandbox
   update until somebody answered. */

/** How long one call may wait for its answer: from `arrivedAt` for `budgetMs`, and no longer than `signal`. Neither ends the ask. */
export interface CallWait {
    readonly budgetMs?: number | undefined;
    readonly arrivedAt?: number | undefined;
    readonly signal?: AbortSignal | undefined;
}

/**
 * The longest any call holds, where it says no shorter: under the ten minutes Claude Code gives a hook and a shell call. A
 * turn waiting on a person so ends by itself, which is what lets its work land and the sandbox update or sleep meanwhile.
 */
const HOLD_MAX_MS = 9 * 60_000;

// What the needs offer a gate (needs/queued/queued-need.ts `gateNeedsOver`), spelled here so guard/ imports nothing above it.
export interface GateNeeds {
    // The newest need for this exact call in this conversation, whatever its status.
    readonly find: (conversationId: string, key: string) => Promise<Need | undefined>;
    // Whether any need of this gate in this conversation is still up, or holds a yes nobody has spent.
    readonly any: (conversationId: string, gate: AskGate) => Promise<boolean>;
    // Raises it, drawn and pushed as any need is; the open one with the same key where there is one.
    readonly raise: (conversationId: string, subject: GateNeed, title: string, why: string | undefined) => Promise<Need>;
    // Closes the conversation's open needs this one takes the place of (`standsInFor`), older ones alone, and answers them;
    // none where this very call was closed that way before, so two calls the agent needs both of end up waiting together.
    readonly replace: (need: Need) => Promise<readonly Need[]>;
    // Waits while it is open, no longer than `ms` and `signal` let the call, with its card up in the live turn; answers it as it then stands.
    readonly hold: (need: Need, ms: number, signal: AbortSignal | undefined) => Promise<Need>;
    // Draws an ask the conversation's standing yes answered, settled as it is drawn, so what ran is on record; no need is kept.
    readonly drawAnswered: (conversationId: string, subject: AskedNeed) => void;
    // Spends a met need's yes: who gave it, for the one call that spent it; undefined where none stands (spent already, or
    // the need reads met with no yes on record).
    readonly spend: (need: Need) => Promise<{ readonly approver: string | undefined } | undefined>;
    // Closes a need still waiting whose call goes through without its answer, so nobody is asked about a call that went
    // through and no later yes runs it a second time; answers the need as it then stands (answered meanwhile, it stays so).
    readonly close: (need: Need) => Promise<Need>;
    // Marks an asked call's no as heard by the call that is answered with it.
    readonly heard: (need: Need) => Promise<void>;
    // The person's note on a declined need, where they gave one.
    readonly note: (need: Need) => string | undefined;
    // Where a yes to it is drawn, for a receipt under its card.
    readonly say: (conversationId: string) => (event: AgentEvent) => void;
    // Answers every open ask a conversation's standing yes reaches by now: one just given on another card, or put on from the
    // conversation's own. `by` is who gave it.
    readonly restand: (by: string | undefined) => Promise<void>;
    // The conversation's turn was stopped: the asks drawn as its cards go with it, unanswered. What the guardrails queued stays.
    readonly letGo: (conversationId: string) => Promise<void>;
}

// One line of the log an asked call writes: which conversation, gate and need, and whether the guardrails queued it.
export interface AskLogLine {
    readonly conversationId: string;
    readonly gate: AskGate;
    readonly need?: string;
    readonly useCase?: QueuedNeed["useCase"];
    readonly source?: GateNeed["source"];
    readonly queued: boolean;
}

export interface GateNeedsDeps {
    // Read late: the needs are composed after the gates that ask through them.
    readonly needs: () => GateNeeds;
    // The conversation's standing yes, as the card registry reads it; `hardRule` lets only the auto-approve mark answer.
    // One that cannot be read answers no.
    readonly standing: (conversationId: string, hardRule: boolean) => Promise<boolean>;
    readonly log: (fields: AskLogLine, message: string) => void;
}

// What of an ask its gate drafts; the rest is the call's own.
type Drafted<S> = S extends unknown ? Omit<S, "gate" | "key" | "words" | "standing" | "usedAt" | "clipped"> : never;

// The need a call raises the first time, in the gate's words: what its card shows.
export interface GateRaise {
    readonly title: string;
    // The agent's own case, where the gate's card carried one (a payment's `--why`): the one field of a need that is
    // the agent's.
    readonly why?: string | undefined;
    readonly subject: Drafted<GateNeed>;
}

export interface AskedCall {
    readonly conversationId: string;
    readonly gate: AskGate;
    // The exact call in the gate's own spelling, hashed with the gate into the need's opaque key.
    readonly key: string;
    readonly words: AskWords;
    readonly standing: StandingReach;
    readonly wait: CallWait;
    // What the owner's guardrails answer for this call as they are now, asked only of a need that still holds it.
    readonly ruleNow: () => Promise<GuardrailRule>;
}

// The need's opaque key for one call: never shown, and the same for the same call in the same gate. Pure.
const askKey = (gate: AskGate, key: string): string => createHash("sha256").update(`${gate}\u0000${key}`).digest("hex");

/**
 * Whether a queued call is another try at what an older one still waits for: a secret sent to the same place, with every
 * secret the older one spends. No other gate's call says as much of what it is for. It only ever closes a card, so a wrong
 * match costs the agent one more call and never lets anything run. Pure.
 */
export const standsInFor = (newer: GateNeed, older: GateNeed): boolean => {
    if (newer.kind !== "queued" || older.kind !== "queued" || newer.call.gate !== "secret-send" || older.call.gate !== "secret-send") {
        return false;
    }
    const [now, before] = [newer.call, older.call];
    return before.place === now.place && before.hosts.join(" ") === now.hosts.join(" ") && before.secrets.every((name) => now.secrets.includes(name));
};

// One step at a time per exact call: two of the same call at once find one need rather than raising two, and spend one
// yes once. Never held while a call waits for its answer.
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

// The longest case of the agent's a need carries (NeedSchema `why`), and the longest line one leads with.
const WHY_MAX = 280;
const TITLE_MAX = 400;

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
        case "manage":
            return { ...call, action: clip(call.action, 200), text: text(call.text) };
    }
};

// Where outside content came from, cut to what a need carries; a hop with nothing to name drops the chain, which `because`
// still says in words.
const hopsOf = (hops: readonly OutsideHop[] | undefined): OutsideHop[] | undefined => {
    const cut = hops
        ?.slice(0, OUTSIDE_HOPS_MAX)
        .map((hop): OutsideHop =>
            hop.kind === "conversation"
                ? { kind: "conversation", handle: clip(hop.handle, 200) }
                : hop.kind === "runtime"
                  ? { kind: "runtime", runtime: clip(hop.runtime, 200) }
                  : { kind: "source", words: clip(hop.words, 400) },
        );
    const named = (hop: OutsideHop): boolean => (hop.kind === "conversation" ? hop.handle : hop.kind === "runtime" ? hop.runtime : hop.words) !== "";
    return cut === undefined || cut.length === 0 || !cut.every(named) ? undefined : cut;
};

// The call as a need carries it: cut to size (`clipped` where its text was), so the stored need always reads back.
const carried = (call: AskedCall, drafted: GateRaise["subject"], key: string): GateNeed => {
    const { call: shown } = drafted;
    const long = (text: string | undefined): boolean => text !== undefined && text.length > QUEUED_TEXT_MAX;
    const clipped =
        shown === undefined || shown.gate === "payment" || shown.gate === "card"
            ? false
            : shown.gate === "device-command"
              ? long(shown.program) || (shown.cwd !== undefined && shown.cwd.length > QUEUED_WHERE_MAX)
              : long(shown.text);
    const { words } = call;
    return GateNeedSchema.parse({
        ...drafted,
        gate: call.gate,
        words: { ...words, ...opt("call", words.call === undefined ? undefined : clip(words.call, QUEUED_TEXT_MAX)) },
        standing: call.standing,
        ...opt("call", shown === undefined ? undefined : shownOf(shown)),
        ...(drafted.kind === "queued"
            ? {
                  because: clip(drafted.because, 600),
                  ...opt("item", drafted.item === undefined ? undefined : clip(drafted.item, 400)),
                  ...opt("clipped", clipped ? true : undefined),
                  ...opt("outsideFrom", hopsOf(drafted.outsideFrom)),
              }
            : {}),
        ...opt("explain", drafted.explain === undefined ? undefined : clip(drafted.explain, 2000)),
        key,
    });
};

const standsYes = async (deps: GateNeedsDeps, call: AskedCall): Promise<boolean> =>
    call.standing !== "none" && (await deps.standing(call.conversationId, call.standing === "mark"));

const logged = (deps: GateNeedsDeps, call: AskedCall, need: Need, message: string): void =>
    deps.log({ conversationId: call.conversationId, need: need.id, gate: call.gate, queued: !isAsked(need) }, message);

const ranStanding = (deps: GateNeedsDeps, call: AskedCall, queued: boolean): Asked => {
    deps.log({ conversationId: call.conversationId, gate: call.gate, queued }, "need: a call that would be asked about ran on the conversation's standing yes");
    return { yes: true, by: "standing" };
};

// Whether the need is drawn as a card a person answers beside the call that waits, rather than as a queued call's need.
const isAsked = (need: Need): boolean => need.subject.kind === "asked";

// What a call that waits no longer answers while its need is open: nothing ran, and nothing refused it. `replaced`: the needs it just took the place of.
const stillOpen = (call: AskedCall, need: Need, replaced: readonly Need[] = []): Asked =>
    isAsked(need)
        ? askNo(call.words, "waiting", waitingWords(call.words))
        : askNo(
              call.words,
              "queued",
              `${queuedWords(need.subject.kind === "queued" ? need.subject.because : "the owner's guardrails hold it for them", call.words, need.id)}${replacedWords(replaced.map(({ id }) => id))}`,
          );

// Where a call stands against its need: answered already, or to hold on it. Undefined where nothing of it stands.
type Stands = { readonly asked: Asked } | { readonly holdOn: Need } | undefined;

// An open need: held on, or closed for a call that goes through unasked by now. It closes before the call goes: left open,
// the owner's later yes would wake the conversation to make the call a second time.
const openNeed = async (deps: GateNeedsDeps, call: AskedCall, need: Need): Promise<Stands> => {
    const standing = await standsYes(deps, call);
    const rule = standing ? "allow" : await call.ruleNow();
    if (rule !== "allow") {
        return rule === "ask" ? { holdOn: need } : { asked: stillOpen(call, need) };
    }
    const closed = await deps.needs().close(need);
    if (closed.status !== "cancelled") {
        return answeredNeed(deps, call, closed);
    }
    if (standing) {
        return { asked: ranStanding(deps, call, !isAsked(need)) };
    }
    logged(deps, call, need, "need: a call that waited for a person ran, since the owner's guardrails let it through now");
    return { asked: { yes: true, by: "guardrails" } };
};

// A no: a queued call's stands while the guardrails still hold the call, so a turn nobody watches does not ask again and
// again; an asked call's is heard once, by the call that waits or the next one where nobody was told of it.
const declinedNeed = async (deps: GateNeedsDeps, call: AskedCall, need: Need, waited: boolean): Promise<Stands> => {
    if (isAsked(need)) {
        if (!waited && need.told !== undefined) {
            return undefined;
        }
        await deps.needs().heard(need);
    } else if ((await call.ruleNow()) === "allow") {
        return undefined;
    }
    return { asked: askNo(call.words, "declined", declinedWords(call.words, deps.needs().note(need))) };
};

// A need no longer open, or undefined where nothing of it stands: its yes spent (by the same call made beside this one, say),
// withdrawn, or a no already heard. `waited`: this call held on it.
const answeredNeed = async (deps: GateNeedsDeps, call: AskedCall, need: Need, waited = false): Promise<Stands> => {
    if (need.status === "declined") {
        return declinedNeed(deps, call, need, waited);
    }
    if (!isGateNeed(need) || need.status !== "met" || need.subject.usedAt !== undefined) {
        return undefined;
    }
    const spent = await deps.needs().spend(need);
    if (spent === undefined) {
        return undefined;
    }
    logged(deps, call, need, "need: a call ran on a person's yes, which is spent");
    const drawn = isAsked(need) ? { by: "card" as const, card: { requestId: need.id, say: deps.needs().say(call.conversationId) } } : { by: "need" as const };
    return { asked: { yes: true, ...drawn, ...opt("approvedBy", spent.approver), ...opt("approvalId", need.subject.approvalId) } };
};

const standingNeed = async (deps: GateNeedsDeps, call: AskedCall, key: string): Promise<Stands> => {
    const need = await deps.needs().find(call.conversationId, key);
    if (need === undefined) {
        return undefined;
    }
    return isOpenNeed(need) ? openNeed(deps, call, need) : answeredNeed(deps, call, need);
};

const alone = <T>(call: AskedCall, work: (key: string) => Promise<T>): Promise<T> => {
    const key = askKey(call.gate, call.key);
    return oneAtATime(`${call.conversationId}\u0000${key}`, () => work(key));
};

// The answer, once the call has held for it where it must; undefined where the need was answered and nothing of it is left
// for this call.
const held = async (deps: GateNeedsDeps, call: AskedCall, stands: Stands): Promise<Asked | undefined> => {
    if (stands === undefined || "asked" in stands) {
        return stands?.asked;
    }
    const { budgetMs, arrivedAt, signal } = call.wait;
    const need = await deps.needs().hold(stands.holdOn, Math.min(HOLD_MAX_MS, (budgetMs ?? HOLD_MAX_MS) - (Date.now() - (arrivedAt ?? Date.now()))), signal);
    if (isOpenNeed(need)) {
        return stillOpen(call, need);
    }
    const answered = await alone(call, () => answeredNeed(deps, call, need, true));
    if (answered !== undefined && "asked" in answered) {
        return answered.asked;
    }
    // Closed while this call held: gone through by the same call once nothing held it, or let go as its turn was stopped.
    const goes = need.status !== "cancelled" || (await standsYes(deps, call)) || (await call.ruleNow()) === "allow";
    return goes ? undefined : askNo(call.words, "unanswered", unansweredWords(call.words));
};

/** What stands for the same call (its need, held on while it is open; its unspent yes; its no), or undefined where nothing does, so the gate decides afresh. */
export const reattachNeed = async (deps: GateNeedsDeps, call: AskedCall): Promise<Asked | undefined> => held(deps, call, await alone(call, (key) => standingNeed(deps, call, key)));

/**
 * Puts a call to a person: what stands for it by now, else a need of its own, held on as `queued` and the call's own wait
 * allow. `raised` hears of a new one. Undefined where its yes went to the same call made beside this one.
 */
export const raiseNeed = async (deps: GateNeedsDeps, call: AskedCall, raise: () => GateRaise, raised: (how: "asked" | "queued" | "standing") => void | Promise<void>): Promise<Asked | undefined> =>
    held(
        deps,
        call,
        await alone(call, async (key): Promise<Stands> => {
            const stood = await standingNeed(deps, call, key);
            if (stood !== undefined) {
                return stood;
            }
            const drafted = raise();
            const subject = carried(call, drafted.subject, key);
            if (await standsYes(deps, call)) {
                await raised("standing");
                if (subject.kind === "asked") {
                    deps.needs().drawAnswered(call.conversationId, subject);
                }
                return { asked: ranStanding(deps, call, subject.kind === "queued") };
            }
            const need = await deps.needs().raise(call.conversationId, subject, clip(drafted.title, TITLE_MAX), drafted.why === undefined ? undefined : clip(drafted.why, WHY_MAX));
            deps.log(
                { conversationId: call.conversationId, need: need.id, gate: call.gate, ...(subject.kind === "queued" ? { useCase: subject.useCase } : {}), source: subject.source, queued: subject.kind === "queued" },
                subject.kind === "queued" ? "need: a call the guardrails queued waits for the owner" : "need: a call waits for a person's answer",
            );
            await raised(subject.kind);
            return subject.kind === "queued" ? { asked: stillOpen(call, need, await deps.needs().replace(need)) } : { holdOn: need };
        }),
    );
