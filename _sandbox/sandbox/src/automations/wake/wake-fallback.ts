import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { pinnedAccount } from "@intentic/sandbox-contract/models/model-pins";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import type { LimitPolicy } from "@intentic/sandbox-contract/schemas/turn-break";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";
import { failingStreak } from "../../agent/models/role-model-health.js";
import { spentRung } from "../../agent/models/role-model-quota.js";
import type { HeldReason } from "../../agent/run/turn/holds/held-turn.js";
import { expectTurn } from "../../conversations/actor/conversation-holdings.js";
import type { TurnInput } from "../../seams/turn-starter.js";
import { providerWaiting } from "../../usage/serviceability/provider-health.js";

/* A WAKE NOBODY WATCHES ANSWERS ITS OWN SPENT ALLOWANCE. An automation's model ladder was walked once, when it fired
   (scheduler.ts wakeModel): a rung refused after that left an ordinary held turn under the sandbox-wide answer, which
   here was to wait for a person's press. On 2026-10-19 three marketing runs sat behind it: one on Cursor's Opus 4.8,
   whose refusal named no reset, with two unspent rungs standing behind it in its own ladder; one on Claude, whose reset
   was three minutes away and still waited an hour for a press. A wake now opens its conversation as a spawned child
   does (child-spec.ts childOpening): a spent allowance goes again at its reset, a stopped turn on the bounded stop
   ladder. And a refusal no near reset answers moves the held turn, whole, onto the next rung of the automation's own
   ladder the records do not call spent.

   BUT ONTO ANOTHER ACCOUNT OF THE SAME RUNG FIRST, where the wake named none. The rung is the model the owner put first;
   the account under it was only the sandbox's pick. On 2026-12-16 an x-grow wake on Devin was refused by the one Devin
   account whose weekly quota was spent and went down its ladder to Claude Haiku, on an account with 8% of its week left,
   while ten Devin accounts beside it had served nothing. So a wake on an account nobody named opens answering a spent
   allowance with `move` (limit-booking.ts): the held turn goes at once onto an account of the provider with room, and
   where none has any, the refusal stays the ladder's to answer, as before.

   AND AN OUTAGE IS THE LADDER'S TOO, AT ONCE. It reaches here only once the runtime's own retries were spent, and what
   answered it was the wait for the provider to come back: on 2026-12-25 one X reply wake, sent for the first fifteen
   minutes of a post, went back to the same Gemini model for an hour and was refused twelve times ("No capacity available
   for model gemini-helium-xhigh"). A rung on a provider that is itself being waited out goes last;
   with none open, the provider's own wait still brings the turn back. */

// A booked resend this close is waited for rather than moved off: the rung the automation put first is still its pick.
export const WAIT_FOR_RESEND_MS = 15 * 60_000;

// How long a move waits for the refused turn's hold to be filed: the stream ends as the settle is sent, and the
// conversation applies it a beat later, telling its observers the moment it does (it was looked for every 200 ms).
const HOLD_SETTLE_MS = 2_000;

type LadderHold = Extract<HeldReason, "limit" | "outage">;

/** True once the conversation holds its turn on that wall: at once if it already does, false after HOLD_SETTLE_MS. */
const untilHeld = async (conversations: Pick<Services["conversations"], "observe" | "state">, conversationId: string, reason: LadderHold): Promise<boolean> => {
    if (conversations.state(conversationId)?.resume.held?.reason === reason) {
        return true;
    }
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const unobserve = conversations.observe((id, _event, _before, after) => {
        if (id === conversationId && after.resume.held?.reason === reason) {
            resolve(true);
        }
    });
    const deadline = setTimeout(() => resolve(false), HOLD_SETTLE_MS);
    try {
        return await promise;
    } finally {
        clearTimeout(deadline);
        unobserve();
    }
};

/** What a wake's refusal frame said, as much of it as this needs: `moving` is the account a booked move takes it onto. */
export type WakeRefusal = Pick<Extract<AgentEvent, { kind: "error" }>, "code" | "autoResume" | "nextAt" | "offline"> & { readonly moving?: string };

export const refusalOf = (event: Extract<AgentEvent, { kind: "error" }>): WakeRefusal => ({
    ...opt("code", event.code),
    ...opt("autoResume", event.autoResume),
    ...opt("nextAt", event.nextAt),
    ...opt("offline", event.offline),
    ...opt("moving", event.held?.moving),
});

/**
 * The postures a wake's conversation opens with. A spent allowance on an account the wake did not name moves onto
 * another of the provider's accounts with room (`move`, its reset the fallback). On an account its rung or automation
 * names, the owner's pick, the sandbox's answer stands, except that where it waits for a press the wake goes again at
 * the reset instead. A sandbox already answering `move` is inherited as it stands. A turn that stopped short is carried
 * on, on the stop ladder's bounded tries.
 */
export const wakePostures = (sandboxLimit: LimitPolicy, accountNamed: boolean): NonNullable<TurnInput["postures"]> => {
    if (sandboxLimit === "move") {
        return { stopped: "retry" };
    }
    if (!accountNamed) {
        return { limit: "move", stopped: "retry" };
    }
    return sandboxLimit === "wait" ? { limit: "resend", stopped: "retry" } : { stopped: "retry" };
};

/**
 * The hold of a refusal the ladder answers, undefined for any other: an outage, or a spent allowance with no move onto
 * another account booked, and no resend booked, or one booked far off. With no internet connection no rung behind is
 * reachable either, so that one waits where it is.
 */
export const movesOnward = (refusal: WakeRefusal | undefined, now: number): LadderHold | undefined => {
    if (refusal?.code === "provider-outage") {
        return refusal.offline === true ? undefined : "outage";
    }
    const waits = refusal?.autoResume === "scheduled" && (refusal.nextAt === undefined || refusal.nextAt * 1000 - now <= WAIT_FOR_RESEND_MS);
    return refusal?.code === "rate_limit" && refusal.moving === undefined && !waits ? "limit" : undefined;
};

const samePin = (a: ModelPin, b: ModelPin): boolean =>
    a.provider === b.provider && a.model === b.model && (a.harness ?? "native") === (b.harness ?? "native") && pinnedAccount(a) === pinnedAccount(b);

/** The rungs after the one this wake ran on, best first. */
export const laterRungs = (ladder: readonly ModelPin[], ran: ModelPin): readonly ModelPin[] => {
    const at = ladder.findIndex((rung) => samePin(rung, ran));
    return at === -1 ? [] : ladder.slice(at + 1).filter((rung) => !samePin(rung, ran));
};

/**
 * Marks the turn a refusal's next rung is about to carry, from the refusal itself: a wake refused on one rung read as failed,
 * its card in Attention, for the second its ladder took to find the next. Answers what ends the watch and gives the mark
 * back, once wakeEnding has moved the wake or found no rung open.
 */
export const movesMarked = (
    conversations: Pick<Services["conversations"], "observe" | "holdings" | "state" | "queued" | "archived" | "send">,
    { conversationId, ladder, ran }: { readonly conversationId: string; readonly ladder: readonly ModelPin[] | undefined; readonly ran: ModelPin },
): (() => void) => {
    let marked: (() => void) | undefined;
    const behind = laterRungs(ladder ?? [], ran).length > 0;
    const unobserve = conversations.observe((id, event) => {
        const refused = id === conversationId && event.kind === "frame" && event.frame.kind === "error" ? refusalOf(event.frame) : undefined;
        if (behind && marked === undefined && movesOnward(refused, Date.now()) !== undefined) {
            marked = expectTurn(conversations, conversationId, "fallback");
        }
    });
    return () => {
        unobserve();
        marked?.();
    };
};

// The first of them this sandbox can start now: its provider connected, its pool not recorded spent, and not dying turn
// after turn; one whose provider is being waited out only where no other is. Unlike a fire's walk, none at all is an
// answer: every rung behind is spent, so the hold stays as it is.
const openRung = async (services: Services, rungs: readonly ModelPin[]): Promise<ModelPin | undefined> => {
    const ready: Readonly<Record<string, boolean>> = await services.providerReadiness();
    for (const rung of rungs.toSorted((a, b) => Number(providerWaiting(a.provider)) - Number(providerWaiting(b.provider)))) {
        // An endpoint provider is not in the native table; its rung is tried, and its own refusal says the rest.
        if (ready[rung.provider] === false) {
            continue;
        }
        if ((await spentRung(services, rung)) === undefined && (await failingStreak(services.usage, rung)) === undefined) {
            return rung;
        }
    }
    return undefined;
};

/** Where a refused wake went: the rung it moved to and the run that carries it, or undefined when it stayed held. */
export interface WakeMove {
    readonly rung: ModelPin;
    readonly run: string;
}

/**
 * Moves a wake whose rung was refused onto the next open rung of its ladder: the held turn runs again whole, as a
 * press onto that model would run it. Undefined when the refusal is not the ladder's to answer, no rung behind is open,
 * or the hold was never filed (a turn started there meanwhile).
 */
export const moveWakeOnward = async (
    services: Services,
    wake: { readonly conversationId: string; readonly ladder: readonly ModelPin[]; readonly ran: ModelPin },
    refusal: WakeRefusal | undefined,
    now: number = Date.now(),
): Promise<WakeMove | undefined> => {
    const hold = movesOnward(refusal, now);
    if (hold === undefined) {
        return undefined;
    }
    const rung = await openRung(services, laterRungs(wake.ladder, wake.ran));
    if (rung === undefined) {
        return undefined;
    }
    if (!(await untilHeld(services.conversations, wake.conversationId, hold))) {
        services.logger.warn({ conversationId: wake.conversationId }, "automation wake: refused, but no hold was filed to move onward");
        return undefined;
    }
    const run = await services.turns.resume(wake.conversationId, {
        agent: rung.provider,
        harness: rung.harness ?? "native",
        model: rung.model,
        ...opt("effort", rung.effort),
        // A rung naming its account moves onto that account, as a fire on it would have run there (run-fire.ts).
        ...opt("account", pinnedAccount(rung)),
    });
    return run === undefined ? undefined : { rung, run: run.id };
};

// When a booked resend goes, as the run's detail says it.
const clock = (epochSeconds: number): string => new Date(epochSeconds * 1000).toISOString().slice(11, 16);

/** How a wake's turn ended, as its automation's run records it, and whether that counts toward quarantine. */
export interface WakeEnding {
    readonly run: { readonly outcome: "completed" } | { readonly outcome: "error" | "carried" | "skipped"; readonly detail: string };
    // A failure the sandbox is not carrying on by itself: only these count toward disabling the automation.
    readonly failed: boolean;
}

/**
 * Settles a wake's ending: a clean one completed; a refusal its ladder answers moved onto the next open rung; one a
 * booked resend answers left to go at its reset. Each of the last two names what happens next in the run's detail and
 * does not count as a failure, since the work is still under way.
 */
export const wakeEnding = async (
    services: Services,
    wake: { readonly conversationId: string; readonly ladder: readonly ModelPin[] | undefined; readonly ran: ModelPin },
    failure: string | undefined,
    refusal: WakeRefusal | undefined,
): Promise<WakeEnding> => {
    if (failure === undefined) {
        return { run: { outcome: "completed" }, failed: false };
    }
    // Turned away for memory once it had waited as long as it was still this slot's run (fire-due.ts): the slot is
    // missed, which says nothing against the automation, so it never counts toward disabling it.
    if (refusal?.code === "sandbox-memory-low") {
        return { run: { outcome: "skipped", detail: `${failure} This slot was missed; the next runs at its own time.` }, failed: false };
    }
    const moved = await moveWakeOnward(services, { ...wake, ladder: wake.ladder ?? [] }, refusal);
    if (moved !== undefined) {
        return { run: { outcome: "carried", detail: `${failure} Moved on to ${moved.rung.provider}/${moved.rung.model} (run ${moved.run}).` }, failed: false };
    }
    if (refusal?.moving !== undefined) {
        return { run: { outcome: "carried", detail: `${failure} Goes again now on another ${wake.ran.provider} account, still on ${wake.ran.model}.` }, failed: false };
    }
    if (refusal?.autoResume === "scheduled") {
        const back = refusal.offline === true ? "once the internet connection is back" : "once the provider is back";
        const reopens = refusal.code === "provider-outage" ? back : "once the allowance reopens";
        const when = refusal.nextAt === undefined ? reopens : `at ${clock(refusal.nextAt)} UTC`;
        return { run: { outcome: "carried", detail: `${failure} Goes again ${when}.` }, failed: false };
    }
    return { run: { outcome: "error", detail: failure }, failed: true };
};
