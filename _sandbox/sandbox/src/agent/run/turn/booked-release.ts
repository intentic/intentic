import type { Services } from "../../../composition.js";
import type { Booked } from "../../../conversations/actor/conversation-actors.js";
import { afterTurnOf, type Booking, bookingOfItem, continueBooked } from "../../../conversations/actor/conversation-queue.js";
import { carryingOn } from "../../../conversations/actor/conversation-holdings.js";
import { versionCommitsSettled } from "../../../conversations/land/version-landed.js";
import { isOver, landingRepos, turnRested, workLanded } from "../../../conversations/land/work-landed.js";
import { rebookedForReopen } from "./holds/allowance-gate.js";
import type { HeldRecord } from "../../../conversations/actor/conversation-state.js";
import { limitBooking } from "../../../conversations/actor/limit-booking.js";
import { breakPolicyFor } from "./break-policy.js";
import type { DueAt } from "../../../workload/nudged-pass.js";
import { opt } from "../../../opt.js";

// A person's scheduled sends let go when what each waits for comes: its instant, another conversation's work landing, or
// another conversation's turn coming to rest with work to look at (a review booked on a session still at work).
// One step of the resume pass (turn-resume.ts, createTurnResumeScheduler), apart from it since nothing here touches a held
// turn: these are words in the queue, booked by their own bookings (conversation-queue.ts).

// Whether what a scheduled send waits for has come: its instant, the conversation it waits on finished with all of its
// work in the workspace, that conversation's turn at rest with work to look at, or its being over at all (work-landed.ts).
const bookingDue = (services: Services, booking: Booking, now: number): boolean => {
    if (booking.after === undefined) {
        return booking.until <= now;
    }
    const { conversationId, since, turn, ended } = booking.after;
    if (ended === true) {
        return isOver(services, conversationId);
    }
    return turn === true ? turnRested(services, conversationId) : workLanded(services, conversationId, since);
};

// Whether a message still waits by the same booking: a person may have sent it, taken it back or re-timed it while the
// release waited on a version commit, and their word is the newer one.
const sameBooking = (held: Booking | undefined, booked: Booking): boolean =>
    held !== undefined &&
    held.until === booked.until &&
    held.after?.conversationId === booked.after?.conversationId &&
    held.after?.turn === booked.after?.turn &&
    held.after?.ended === booked.after?.ended;

// Lets one conversation's due scheduled sends go, and only those: every other booking keeps its time. One that waited on
// another conversation's land first waits out that land's version commit (version-landed.ts), so the turn it starts reads
// that work committed under its own subject, rather than sweeping it into the commit of the owner's edits an isolated turn makes
// of the main tree before it starts (versionMainTree). Each message's booking is read again after that wait, and only one
// still booked the same goes.
const letGo = async (services: Services, conversationId: string, due: readonly Booked[], now: number): Promise<void> => {
    // A turn's end lands nothing, so a booking on one has no version commit to wait out: its work is read off its branch.
    const lands = new Set(due.flatMap(({ booking }) => (booking.after === undefined || afterTurnOf(booking.after) === true ? [] : [booking.after.conversationId])));
    const turns = [...new Set(due.flatMap(({ booking }) => (booking.after !== undefined && afterTurnOf(booking.after) === true ? [booking.after.conversationId] : [])))];
    if (lands.size > 0) {
        await versionCommitsSettled(services, [...new Set([...lands].flatMap((land) => landingRepos(services, land)))]);
    }
    const { items } = services.conversations.queued(conversationId);
    const still = due.filter(({ id, booking }) => {
        const item = items.find((waiting) => waiting.id === id);
        return item !== undefined && sameBooking(bookingOfItem(item), booking);
    });
    if (still.length === 0) {
        return;
    }
    const ids = still.map(({ id }) => id);
    // Their time came, but the account they go on is still spent: booked again for its reopen (allowance-gate.ts), as
    // the composer booked them for the reopen it read then, rather than burned on a refusal.
    if (await rebookedForReopen(services, conversationId, ids, now)) {
        return;
    }
    services.logger.info(
        { conversationId, messages: still.length, after: [...lands], ...opt("afterTurn", turns.length === 0 ? undefined : turns) },
        lands.size > 0
            ? "resume pass: the work a scheduled send waited for landed, it goes out"
            : turns.length > 0
              ? "resume pass: the turn a scheduled send waited for is over, it goes out"
              : "resume pass: a scheduled send's time came, it goes out",
    );
    // Releasing ends the booking the card stated (`next`), so the words are a turn on its way until it begins.
    await carryingOn(services.conversations, conversationId, "booked", async () => {
        services.conversations.send(conversationId, { kind: "queue-released", ids }, now);
        await services.turns.drain(conversationId);
    });
};

// A person's scheduled sends whose time has come (turn-admission.ts, bookingFor): their bookings are let go and they go
// out as the ordinary turn they would have been, together where they fall due together. Onto an account the records
// still call spent they are booked again for its reopen (letGo); should the provider refuse them all the same, that
// turn is refused like any other, and the conversation's limit answer takes it from there. A booking's instant still to
// come is reported to `dueAt`, which wakes the pass at it; one waiting on a land is woken by the land itself, and one on
// a turn by that turn settling (resume-nudges.ts).
export const releaseBooked = async (services: Services, now: number, dueAt?: DueAt): Promise<void> => {
    const due = new Map<string, Booked[]>();
    for (const booked of services.conversations.booked()) {
        if (bookingDue(services, booked.booking, now)) {
            due.set(booked.conversationId, [...(due.get(booked.conversationId) ?? []), booked]);
        } else if (booked.booking.after === undefined) {
            dueAt?.(booked.booking.until);
        }
    }
    for (const [conversationId, messages] of due) {
        try {
            await letGo(services, conversationId, messages, now);
        } catch (error) {
            services.logger.error({ err: error, conversationId }, "resume pass: a scheduled send could not be let go, the pass goes on to the next");
        }
    }
};

// When a spent allowance's unfired hold goes by itself, by the one rule the pass fires by (limit-booking.ts), over the
// reading of the records the pass last put on it (held-verdict.ts). Undefined for a hold only a press sends, and for one a
// person booked for a time of their own, which is that booking's to say.
const heldSendAt = async (services: Pick<Services, "agents" | "conversations" | "sandboxSettings">, conversationId: string, held: HeldRecord): Promise<number | undefined> =>
    held.reason !== "limit" || held.fired || continueBooked(services.conversations.queued(conversationId)) ? undefined : limitBooking(held, await breakPolicyFor(services, conversationId, "limit"))?.at;

/**
 * The soonest instant the sandbox's own clock sends something a conversation is waiting on (ms), or 0 for none: a
 * person's scheduled send, and a spent allowance's held turn booked to go again at its reset. A wake the machine must not
 * sleep through, since nothing outside restarts it for either.
 */
export const nextBookedSendAt = async (services: Pick<Services, "agents" | "conversations" | "sandboxSettings">): Promise<number> => {
    const scheduled = services.conversations.booked().flatMap(({ booking }) => (booking.until === undefined ? [] : [booking.until]));
    const held = await Promise.all(services.conversations.stranded().map(({ conversationId, record }) => heldSendAt(services, conversationId, record)));
    const instants = [...scheduled, ...held.filter((at): at is number => at !== undefined)];
    return instants.length === 0 ? 0 : Math.min(...instants);
};
