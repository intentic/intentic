import { providerAccounts } from "../../providers/providerAccounts";
import { t } from "@intentic/ui/i18n";
import { formatClock, formatWeekdayTime } from "@intentic/ui/format";
import type { ChatState } from "@intentic/sandbox-contract/schemas/chat-state";
import {
    atReopenPhrase,
    handoffPicked,
    memoryKilled,
    pickUpNext,
    pickUpOf,
    pickUpOfChat,
    pickUpReady,
    pickUpShort,
    pickUpStatus,
    pickUpWhen,
    pressCost,
    pressOnlyStop,
    type PickUp,
    wakesHeldUntil,
} from "./pickUp";

const NOW = 1_800_000_000_000;

describe(`pressCost`, () => {
    it(`reads the plain press off the daemon's own arms: a turn that ran re-reads its session, one refused at the door pays the hand-off`, () => {
        expect(pressCost({ ran: true, contextTokens: 85_000, handoffTokens: 6_000 })).toEqual({ kind: `reread`, tokens: 85_000 });
        expect(pressCost({ ran: false, contextTokens: 85_000, handoffTokens: 6_000 })).toEqual({ kind: `handoff`, tokens: 6_000 });
    });

    it(`reads a held turn with a choice of hand-offs off the way picked: the person's, else the suggestion`, () => {
        const handoff = {
            suggested: `trim`,
            basis: `size`,
            carry: { tokens: 430_000 },
            trim: { tokens: 110_000, cleared: 180 },
            summary: { tokens: 40_000 },
        } as const;
        const held = { ran: true, contextTokens: 430_000, handoff };
        expect(pressCost(held)).toEqual({ kind: `trim`, tokens: 110_000 });
        expect(pressCost({ ...held, handoff: { ...handoff, chosen: `summary` } })).toEqual({ kind: `summary`, tokens: 40_000 });
        expect(pressCost({ ...held, handoff: { ...handoff, chosen: `carry` } })).toEqual({ kind: `reread`, tokens: 430_000 });
    });

    it(`says nothing about a hold the daemon did not measure`, () => {
        expect(pressCost({ ran: true })).toBeUndefined();
        expect(pressCost({ ran: false })).toBeUndefined();
        expect(pressCost(undefined)).toBeUndefined();
    });
});

describe(`pickUpOf`, () => {
    it(`carries the held turn whole, and keeps the reset apart from the booking`, () => {
        const held = { ran: true, contextTokens: 85_000, handoffTokens: 6_000, moving: `alice` };
        expect(pickUpOf({ reason: `limit`, resetsAt: 1_800_003_600, nextAt: 1_800_003_600, held, scheduled: true })).toEqual({
            reason: `limit`,
            readyAt: 1_800_003_600_000,
            nextAt: 1_800_003_600_000,
            booked: true,
            held,
        });
    });

    // The record names `nextAt` only while it is ahead: a booking already due is still a booking, and reads as one.
    it(`keeps a spent allowance booked once its instant is due`, () => {
        const reopened = pickUpOf({ reason: `limit`, resetsAt: 1_799_999_000, held: { ran: true }, scheduled: true });
        expect(reopened).toEqual({ reason: `limit`, readyAt: 1_799_999_000_000, booked: true, held: { ran: true } });
        expect(pickUpNext(pickUpOf({ reason: `limit`, held: { ran: true }, scheduled: true }), `resend`, NOW)).toBe(`Goes by itself shortly`);
    });

    // A ladder rung falls short of any reset, and a stopped turn has no allowance at all: one field could not carry both.
    it(`takes a booking with no allowance behind it`, () => {
        expect(pickUpOf({ reason: `stopped`, nextAt: 1_800_000_015, held: { ran: true }, scheduled: true })).toEqual({
            reason: `stopped`,
            nextAt: 1_800_000_015_000,
            held: { ran: true },
        });
    });

    it(`carries how far the ladder got, so a reopened tab counts the same tries a watching one did`, () => {
        expect(pickUpOf({ reason: `stopped`, held: { ran: true }, retries: { made: 3, max: 3 } })).toEqual({
            reason: `stopped`,
            held: { ran: true },
            retries: { made: 3, max: 3 },
        });
    });
});

// The defect that made a reader believe there were two different waits: one card said "back at Sun 08:20" over
// "continuing in about 244 min", which are the same instant in two formats nobody can line up.
describe(`pickUpWhen`, () => {
    it(`states a far instant as a clock AND a wait, in units a reader does not have to divide`, () => {
        const line = pickUpWhen(NOW + 244 * 60_000, NOW);
        expect(line).toContain(`about 4h`);
        expect(line).not.toContain(`min`);
    });

    it(`counts a near instant down without a clock time nobody needs`, () => {
        expect(pickUpWhen(NOW + 4 * 60_000, NOW)).toBe(`about 4 min`);
    });
});

// A button has room for a few characters: minutes while close, the clock today, the weekday once it is another day.
describe(`pickUpShort`, () => {
    it(`counts minutes while close, never down to zero`, () => {
        expect(pickUpShort(NOW + 40 * 60_000, NOW)).toBe(`40m`);
        expect(pickUpShort(NOW + 5_000, NOW)).toBe(`1m`);
    });

    it(`names the clock later today and the weekday past it`, () => {
        const midnight = new Date(NOW);
        midnight.setHours(0, 0, 0, 0);
        const morning = midnight.getTime() + 6 * 3_600_000;
        const evening = midnight.getTime() + 22 * 3_600_000;
        expect(pickUpShort(evening, morning)).toBe(formatClock(evening));
        const tomorrow = evening + 12 * 3_600_000;
        expect(pickUpShort(tomorrow, morning)).toBe(formatWeekdayTime(tomorrow));
    });
});

describe(`pickUpStatus`, () => {
    // Two shapes of the same wall: hit mid-flight, or spent before the first request. Claiming survival for both is
    // what makes the line untrustworthy.
    it(`says whether anything ran, and when the allowance is back`, () => {
        expect(pickUpStatus({ reason: `limit`, held: { ran: true }, readyAt: NOW + 3_600_000 }, NOW)).toBe(
            `Limit reached · work kept · back about 60 min`,
        );
        expect(pickUpStatus({ reason: `limit`, held: { ran: false } }, NOW)).toBe(`Limit reached · nothing ran · reset time unknown`);
    });

    // A provider that publishes no reset (Z.ai) is said as such rather than left for "shortly" to imply one.
    it(`says the reset time is unknown only when nobody named one, and nothing once it has passed`, () => {
        expect(pickUpStatus({ reason: `limit`, held: { ran: true } }, NOW)).toBe(`Limit reached · work kept · reset time unknown`);
        expect(pickUpStatus({ reason: `limit`, held: { ran: true }, readyAt: NOW - 1 }, NOW)).toBe(`Limit reached · work kept`);
    });

    // The safety classifier stopping a turn names the model's safeguards, not a stop or a limit, since the way on differs.
    it(`names the model's safeguards for a flagged turn, and whether its work was kept`, () => {
        expect(pickUpStatus({ reason: `flagged`, held: { ran: true } }, NOW)).toBe(`Stopped by the model's safeguards · work kept`);
        expect(pickUpStatus({ reason: `flagged`, held: { ran: false } }, NOW)).toBe(`Stopped by the model's safeguards before any work`);
    });

    it(`says why Continue rests after a refusal where nothing ran`, () => {
        expect(pickUpStatus({ reason: `limit`, held: { ran: false }, coolUntil: NOW + 60_000 }, NOW + 1_000)).toBe(
            `Limit reached · nothing ran · reset time unknown · you can try again in a minute`,
        );
    });

    it(`spends either ladder's tries out loud, and says nothing about what happens next`, () => {
        expect(pickUpStatus({ reason: `outage`, retries: { made: 1, max: 5 } }, NOW)).toBe(`Provider failed · work kept · retried 1 of 5`);
        expect(pickUpStatus({ reason: `stopped`, held: { ran: true }, retries: { made: 2, max: 3 } }, NOW)).toBe(
            `Turn stopped short · work kept · retried 2 of 3`,
        );
    });

    it(`counts nothing before the first re-run has gone`, () => {
        expect(pickUpStatus({ reason: `stopped`, held: { ran: true }, retries: { made: 0, max: 3 } }, NOW)).toBe(`Turn stopped short · work kept`);
        expect(pickUpStatus({ reason: `stopped`, held: { ran: true } }, NOW)).toBe(`Turn stopped short · work kept`);
    });

    // A turn that stopped some other way on a spent account cannot go on before its reopen either: said beside what
    // happened, once, in the clock the rest of the card uses. A limit ending already says its own reopen.
    it(`names a spent account's reopen beside any other ending, and not twice beside a limit`, () => {
        const spentUntil = NOW + 30 * 60_000;
        expect(pickUpStatus({ reason: `stopped`, held: { ran: true } }, NOW, spentUntil)).toBe(
            `Turn stopped short · work kept · allowance back about 30 min`,
        );
        expect(pickUpStatus({ reason: `outage` }, NOW, spentUntil)).toBe(`Provider failed · work kept · allowance back about 30 min`);
        expect(pickUpStatus({ reason: `limit`, held: { ran: true }, readyAt: spentUntil }, NOW, spentUntil)).toBe(
            `Limit reached · work kept · back about 30 min`,
        );
        // A reopen already passed is a stale reading, said as nothing.
        expect(pickUpStatus({ reason: `stopped`, held: { ran: true } }, NOW, NOW - 1)).toBe(`Turn stopped short · work kept`);
    });
});

describe(`atReopenPhrase`, () => {
    const KEYS = {
        at: (when: string) => t(`chat.chatContinueStrip.continueAt`, { when }),
        in: (when: string) => t(`chat.chatContinueStrip.continueIn`, { when }),
    };
    // The press says the instant the way the composer's time-labelled button does: a wait while close, a clock past that.
    it(`says a close reopen as a wait and a far one as the clock`, () => {
        expect(atReopenPhrase(KEYS, NOW + 40 * 60_000, NOW)).toBe(`Continue in 40m`);
        expect(atReopenPhrase(KEYS, NOW + 3 * 3_600_000, NOW)).toMatch(/^Continue at /u);
    });
});

describe(`pickUpNext`, () => {
    // The whole point of one question with one answer: `wait` shows no countdown at all, so a card can never carry a
    // clock for an automation nobody armed.
    it(`says nothing while the answer is to wait`, () => {
        expect(pickUpNext({ reason: `limit`, readyAt: NOW + 3_600_000 }, `wait`, NOW)).toBeUndefined();
    });

    it(`names the instant the chosen answer fires`, () => {
        expect(pickUpNext({ reason: `limit`, readyAt: NOW + 3_600_000 }, `resend`, NOW)).toBe(`Goes by itself about 60 min`);
    });

    // The booking, not the allowance: a rung fires long before any reset the frame also carries.
    it(`prefers the daemon's own booking to the allowance behind it`, () => {
        expect(pickUpNext({ reason: `stopped`, readyAt: NOW + 3_600_000, nextAt: NOW + 15_000 }, `retry`, NOW)).toBe(`Goes by itself about 15s`);
    });

    it(`names which try the booking is, of how many, whichever wall climbs the ladder`, () => {
        expect(pickUpNext({ reason: `outage`, nextAt: NOW + 30_000, retries: { made: 1, max: 5 } }, `retry`, NOW)).toBe(`Try 2 of 5 in about 30s`);
        expect(pickUpNext({ reason: `stopped`, nextAt: NOW + 15_000, retries: { made: 1, max: 3 } }, `retry`, NOW)).toBe(`Try 2 of 3 in about 15s`);
        expect(pickUpNext({ reason: `stopped`, retries: { made: 0, max: 3 } }, `retry`, NOW)).toBe(`Try 1 of 3 shortly`);
    });

    // The defect behind "I chose keep trying and nothing happened": a spent ladder books nothing, and a line promising
    // "shortly" under the selected answer kept the reader waiting for a send that was never coming.
    it(`says a spent ladder has stood down, whatever the answer`, () => {
        expect(pickUpNext({ reason: `stopped`, held: { ran: true }, retries: { made: 3, max: 3 } }, `retry`, NOW)).toBe(
            `Stood down after 3 tries that got nowhere · Continue sends it again`,
        );
    });

    // Nothing books a turn against an unknown reset (classify-failure.ts), so "shortly" was a promise no clock kept.
    it(`promises nothing for a limit with no reset time, whatever the answer`, () => {
        expect(pickUpNext({ reason: `limit`, held: { ran: false } }, `resend`, NOW)).toBe(
            `Nothing resends it by itself: the provider gave no reset time. Continue tries again.`,
        );
        expect(pickUpNext({ reason: `limit`, readyAt: NOW - 1 }, `resend`, NOW)).toBe(`Goes by itself shortly`);
    });

    it(`reports a booked move instead of an hour`, () => {
        const moving = { reason: `limit`, held: { ran: true, moving: `acct-2` } } as const;
        const none = providerAccounts.value;
        providerAccounts.value = { ...none, claude: [{ id: `acct-2`, label: `alice`, connectedAt: 1 }] };
        expect(pickUpNext(moving, `wait`, NOW, `claude`)).toBe(`Moving to alice now`);
        providerAccounts.value = none;
        expect(pickUpNext(moving, `wait`, NOW, `claude`)).toBe(`Moving to another account now`);
    });

    // The daemon's pass goes later than the reset where the account it goes on is still spent then: the line names the
    // pass's instant, and one already due, or never named, goes on the next pass rather than never.
    it(`names a booked limit's own instant over the reset, and a due or unnamed one as shortly`, () => {
        const booked = { reason: `limit`, readyAt: NOW + 3_600_000, nextAt: NOW + 2 * 3_600_000, booked: true, held: { ran: true } } as const;
        expect(pickUpNext(booked, `resend`, NOW)).toBe(pickUpNext({ reason: `limit`, readyAt: NOW + 2 * 3_600_000 }, `resend`, NOW));
        expect(pickUpNext({ ...booked, readyAt: NOW - 60_000, nextAt: NOW - 1 }, `resend`, NOW)).toBe(`Goes by itself shortly`);
        expect(pickUpNext({ reason: `limit`, booked: true, held: { ran: true } }, `resend`, NOW)).toBe(`Goes by itself shortly`);
    });

    // A sandbox older than the card's instant states the booking alone, and fires it at the reset.
    it(`times a booking that names no instant by the reset`, () => {
        expect(pickUpNext({ reason: `limit`, readyAt: NOW + 3_600_000, booked: true, held: { ran: true } }, `resend`, NOW)).toBe(`Goes by itself about 60 min`);
    });

    // An answer not booked yet says what it would do: go at the reset, whatever instant a stale booking named.
    it(`says what an answer not booked yet would do off the reset`, () => {
        expect(pickUpNext({ reason: `limit`, readyAt: NOW + 3_600_000, nextAt: NOW + 7_200_000 }, `move`, NOW)).toBe(`Goes by itself about 60 min`);
    });
});

// The strip's pick-up is the sandbox's word on the card and nothing else: no frame, usage reading or timer of this
// window's re-times it (2026-10-19), and it stands only where a press would be taken.
describe(`pickUpOfChat`, () => {
    const refused: ChatState = {
        situation: `stopped`,
        offers: [{ kind: `continue`, id: `r1`, restsUntil: NOW + 60_000 }],
        ending: { reason: `limit`, resetsAt: NOW / 1_000 + 3_600, held: { ran: false } },
    };

    it(`is the ending the chat states, for as long as the sandbox takes a Continue for it`, () => {
        expect(pickUpOfChat({ ...refused, offers: [{ kind: `continue`, id: `r1` }] })).toEqual({ reason: `limit`, readyAt: NOW + 3_600_000, held: { ran: false } });
        expect(pickUpOfChat({ ...refused, offers: [] })).toBeUndefined();
        expect(pickUpOfChat({ situation: `blocked`, offers: [{ kind: `continue`, id: `r1` }] })).toBeUndefined();
        expect(pickUpOfChat({ situation: `working`, offers: [{ kind: `stop`, id: `r2` }] })).toBeUndefined();
    });

    // Seven presses in two minutes each came back "Limit reached · nothing ran": the press rests a minute after such a
    // refusal, by the sandbox's clock and in every window, then comes back by itself.
    it(`rests while a press would only be refused the same way, on this browser's clock`, () => {
        const pickUp = pickUpOfChat(refused, 5_000)!;
        expect([pickUpReady(pickUp, NOW + 64_999), pickUpReady(pickUp, NOW + 65_000)]).toEqual([false, true]);
        expect(pickUpStatus(pickUp, NOW)).toContain(`nothing ran`);
    });

    it(`carries what marks a stop for a press alone, and one memory killed`, () => {
        for (const held of [{ ran: true, pressOnly: true }, { ran: true, memoryKill: true }]) {
            expect(pickUpOfChat({ situation: `stopped`, offers: [{ kind: `continue`, id: `r1` }], ending: { reason: `stopped`, held } })).toEqual({ reason: `stopped`, held });
        }
    });
});

describe(`wakesHeldUntil`, () => {
    const wake = { id: `w1`, text: `Watch fired`, voice: `sandbox`, queuedAt: 1, revision: 1 } as const;
    const report = { id: `r1`, text: `child report`, voice: `agent`, queuedAt: 1, revision: 1 } as const;
    const typed = { id: `m1`, text: `and the docs`, voice: `person`, queuedAt: 1, revision: 1 } as const;
    const held = { reason: `limit`, readyAt: NOW + 3_600_000, held: { ran: true } } as const;

    it(`holds the sandbox's and an agent's words until a held limit reopens, as the daemon does`, () => {
        expect(wakesHeldUntil(held, [wake, report], NOW)).toBe(NOW + 3_600_000);
    });

    it(`lets them go the ordinary way once anything a person typed waits with them: that turn is the person's call`, () => {
        expect(wakesHeldUntil(held, [wake, typed], NOW)).toBeUndefined();
    });

    it(`holds nothing with no turn held, no reopen named, the reopen passed, another wall, or nothing waiting`, () => {
        expect(wakesHeldUntil(undefined, [wake], NOW)).toBeUndefined();
        expect(wakesHeldUntil({ reason: `limit`, readyAt: NOW + 60_000 }, [wake], NOW)).toBeUndefined();
        expect(wakesHeldUntil({ reason: `limit`, held: { ran: true } }, [wake], NOW)).toBeUndefined();
        expect(wakesHeldUntil({ ...held, readyAt: NOW - 1 }, [wake], NOW)).toBeUndefined();
        expect(wakesHeldUntil({ reason: `outage`, readyAt: NOW + 60_000, held: { ran: true } }, [wake], NOW)).toBeUndefined();
        expect(wakesHeldUntil(held, [], NOW)).toBeUndefined();
    });
});

// A turn that reached its own ceiling or ended incomplete is held for a press alone (the daemon's held-turn.ts
// pressOnly): no answer to the stop's question would send it, so nothing says one would, and the status says the press is
// the way on. A death nothing coded still climbs its ladder, and says so.
describe(`a stop held for a press alone`, () => {
    const pressOnly: PickUp = { reason: `stopped`, held: { ran: true, pressOnly: true } };

    it(`says nothing goes by itself, whatever the answer`, () => {
        for (const policy of [`wait`, `retry`, `resend`, `move`] as const) {
            expect(pickUpNext(pressOnly, policy, NOW)).toBeUndefined();
            expect(pickUpNext({ ...pressOnly, retries: { made: 1, max: 3 }, nextAt: NOW + 15_000 }, policy, NOW)).toBeUndefined();
        }
        expect(pickUpNext({ reason: `stopped`, held: { ran: true } }, `retry`, NOW)).toBe(`Goes by itself shortly`);
    });

    it(`says the press is the way on`, () => {
        expect(pickUpStatus(pressOnly, NOW)).toBe(`Turn stopped short · work kept · only Continue carries it on`);
        expect(pickUpStatus({ reason: `stopped`, held: { ran: true } }, NOW)).toBe(`Turn stopped short · work kept`);
    });

    it(`is only a stop's`, () => {
        expect(pressOnlyStop(pressOnly)).toBe(true);
        expect(pressOnlyStop({ reason: `stopped`, held: { ran: true } })).toBe(false);
        expect(pressOnlyStop({ reason: `limit`, held: { ran: true, pressOnly: true } })).toBe(false);
        expect(pressOnlyStop(undefined)).toBe(false);
    });
});

// A stop the sandbox killed because memory ran out (the daemon's memory-death.ts marks the frame, turn-ending.ts the
// card's press): its question is the memory kill's, and what it goes by is room, never the stop ladder's clock.
describe(`a stop memory killed`, () => {
    const killed: PickUp = { reason: `stopped`, held: { ran: true, memoryKill: true } };

    it(`is told apart from a plain stop, and only a stop's mark counts`, () => {
        expect(memoryKilled(killed)).toBe(true);
        expect(memoryKilled({ reason: `stopped`, held: { ran: true } })).toBe(false);
        expect(memoryKilled({ reason: `limit`, held: { ran: true, memoryKill: true } })).toBe(false);
        expect(memoryKilled(undefined)).toBe(false);
    });

    it(`says it goes once memory frees up, with no instant and no ladder; nothing while the answer is to wait`, () => {
        expect(pickUpNext(killed, `resume`, NOW)).toBe(`Goes by itself once memory frees up`);
        expect(pickUpNext({ ...killed, retries: { made: 1, max: 2 } }, `resume`, NOW)).toBe(`Goes by itself once memory frees up`);
        expect(pickUpNext(killed, `wait`, NOW)).toBeUndefined();
        // The likely cause is held for a press alone, whatever the answer.
        expect(pickUpNext({ reason: `stopped`, held: { ran: true, memoryKill: true, pressOnly: true } }, `resume`, NOW)).toBeUndefined();
    });

    it(`says on the strip that memory killed it, not that it stopped short, with its re-runs and its press`, () => {
        expect(pickUpStatus(killed, NOW)).toBe(`Killed for memory · work kept`);
        expect(pickUpStatus({ ...killed, retries: { made: 1, max: 2 } }, NOW)).toBe(`Killed for memory · work kept · retried 1 of 2`);
        expect(pickUpStatus({ reason: `stopped`, held: { ran: true, memoryKill: true, pressOnly: true } }, NOW)).toBe(
            `Killed for memory · work kept · only Continue carries it on`,
        );
        // A plain stop keeps its own line.
        expect(pickUpStatus({ reason: `stopped`, held: { ran: true } }, NOW)).toBe(`Turn stopped short · work kept`);
    });
});
