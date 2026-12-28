import type { IconName, Tip } from "@intentic/ui";
import { formatClock, formatElapsed, formatWhen } from "@intentic/ui/format";
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import type { AgentNext } from "@intentic/sandbox-contract/schemas/agent-next";
import type { AgentWatch } from "@intentic/sandbox-contract/schemas/agents";
import { t } from "@intentic/ui/i18n";
import { CLOCK_FROM_MS } from "./agentStatus-meta";
import { type AgentStanding, limitClosed, promptHeldJob } from "./agentStatus-standing";

// An instant a card's corner counts to (a spent allowance's reopen, a scheduled message's time), in the few characters
// the corner has: whole minutes while that is a wait a person can hold (rounded up, as the chat's own press counts
// them), the clock later today, the day past that. Minutes, never seconds: a reset instant is the provider's guess and
// routinely early, so a corner ticking "26m 26s" claimed a precision nobody had. `wait` says which it is, since a wait
// reads "in 27m" and an instant stands bare ("back 14:05"); `at` is the instant (ms), for a hover that names it
// whatever the corner says. Undefined once the instant has passed. `exact` is an instant somebody chose (a booked send),
// counted to the nearest minute as the chat counts it, where a guessed one rounds up so it is never promised early: the
// hour a person booked reads "60m", not "61m".
interface LimitClock {
    readonly at: number;
    readonly text: string;
    readonly wait: boolean;
}
export const countdownTo = (at: number, now: number, exact = false): LimitClock | undefined => {
    if (at <= now) {
        return undefined;
    }
    if (at - now < CLOCK_FROM_MS) {
        const minutes = (exact ? Math.round : Math.ceil)((at - now) / 60_000);
        return { at, text: t(`agents.agentStatus.minutes`, { minutes: Math.max(1, minutes) }), wait: true };
    }
    return { at, text: new Date(at).toDateString() === new Date(now).toDateString() ? formatClock(at) : formatWhen(at, now), wait: false };
};

// When a spent allowance reopens (countdownTo). Undefined once the window is open, and for a provider that published no
// instant (Grok, Cursor).
export const limitCountdown = (agent: AgentStanding, now: number): LimitClock | undefined => {
    const reopensAt = agent.limitResetsAt;
    if (!limitClosed(agent, now) || reopensAt === undefined) {
        return undefined;
    }
    return countdownTo(reopensAt * 1_000, now);
};

// "back in 27m", "back Thu 14:05": when the allowance returns, the one thing a card nothing is booked for can plan around.
export const limitBack = (clock: LimitClock): string =>
    clock.wait ? t(`agents.agentCard.backIn`, { limitBackAt: clock.text }) : t(`agents.agentCard.back`, { limitBackAt: clock.text });

/**
 * WHEN A CARD GOES AGAIN BY ITSELF, read off the one thing that says so: the card's `next` (agent-next.ts), which the
 * sandbox derives from what the conversation holds by the rules its movers act by, so this corner, the lane and the chat
 * cannot disagree about whether or when. The chip beside the title says why it waits (Usage limit, Memory low,
 * Scheduled); this corner, in the date's seat, says what goes and when: a held turn's re-run ("⟳ 02:00") or move
 * ("moving to …"), a memory hold's send once memory frees, one held for the internet once that is back, messages booked
 * for a time or another agent's land. Nothing carries it on: a spent allowance's corner says when it is back, for the
 * press the card still owes.
 */
export type SelfStart =
    | { readonly kind: `moving`; readonly text: string; readonly account: string | undefined }
    | { readonly kind: `resend`; readonly text: string; readonly clock?: LimitClock }
    | { readonly kind: `back`; readonly text: string; readonly clock: LimitClock }
    | { readonly kind: `room`; readonly text: string }
    | { readonly kind: `online`; readonly text: string }
    | { readonly kind: `send`; readonly text: string; readonly count: number; readonly clock?: LimitClock; readonly after?: string; readonly turn?: true };

/** The names a corner says in place of the ids `next` carries: another agent's title, and an account of the card's provider. */
export interface CornerNames {
    readonly titleOf?: ((conversationId: string) => string | undefined) | undefined;
    readonly accountOf?: ((account: string) => string | undefined) | undefined;
}

// The few characters of a title a corner names another agent by; past them the hover has it whole.
const CORNER_TITLE = 24;
const cornerTitle = (title: string): string => (title.length > CORNER_TITLE ? `${title.slice(0, CORNER_TITLE - 1).trimEnd()}…` : title);

// A held turn's re-run: where a move takes it ("another account" while its name is unknown, never its id), else when it
// goes, "in a moment" once that instant has passed (the pass lets it go on its next beat). A resend's text is its time
// alone ("in 62m", "02:00"): the corner draws it beside the card's own Send again glyph (AgentCardClock), which says
// "resends" in the room "resends " took from a tight card, and its hover names it.
const rerunCorner = (next: Extract<AgentNext, { kind: `rerun` }>, now: number, accountOf: CornerNames[`accountOf`]): SelfStart => {
    // Its instant is when the wait began: what it waits for is the connection, which no clock counts to.
    if (next.offline === true) {
        return { kind: `online`, text: t(`agents.agentCard.sendsWhenOnline`) };
    }
    if (next.onto !== undefined) {
        const account = accountOf?.(next.onto);
        return { kind: `moving`, account, text: account === undefined ? t(`agents.agentCard.movingToAnother`) : t(`agents.agentCard.movingTo`, { account }) };
    }
    const clock = countdownTo(next.at, now);
    if (clock === undefined) {
        return { kind: `resend`, text: t(`agents.agentCard.shortly`) };
    }
    return { kind: `resend`, clock, text: clock.wait ? t(`agents.agentCard.inWait`, { wait: clock.text }) : clock.text };
};

// Messages booked for later, in the resend's grammar: "sends in 12m", "sends 14:05", "sends after <agent> lands", and
// "sends in a moment" once the instant has passed. The soonest booking speaks; `count` is how many wait, for the hover.
const sendCorner = (next: Extract<AgentNext, { kind: `send` | `land` }>, now: number, titleOf: CornerNames[`titleOf`]): SelfStart => {
    if (next.kind === `land`) {
        const title = titleOf?.(next.after);
        const after = title ?? t(`chat.sendLater.anotherAgent`);
        const named = { title: title === undefined ? after : cornerTitle(title) };
        const text = next.turn === true ? t(`chat.chatHeld.sendsAfterTurn`, named) : t(`chat.chatHeld.sendsAfter`, named);
        return next.turn === true ? { kind: `send`, count: next.count, after, turn: true, text } : { kind: `send`, count: next.count, after, text };
    }
    const clock = countdownTo(next.at, now, true);
    if (clock === undefined) {
        return { kind: `send`, count: next.count, text: t(`chat.chatHeld.sendsShortly`) };
    }
    return { kind: `send`, count: next.count, clock, text: clock.wait ? t(`chat.chatHeld.sendsIn`, { wait: clock.text }) : t(`agents.agentCard.sends`, { at: clock.text }) };
};

export const selfStart = (agent: AgentStanding, now: number, names: CornerNames = {}): SelfStart | undefined => {
    const next = agent.next;
    switch (next?.kind) {
        case `rerun`:
            return rerunCorner(next, now, names.accountOf);
        case `room`:
            return { kind: `room`, text: t(`agents.agentCard.sendsWhenRoom`) };
        case `send`:
        case `land`:
            return sendCorner(next, now, names.titleOf);
        default: {
            const clock = limitCountdown(agent, now);
            return clock === undefined ? undefined : { kind: `back`, clock, text: limitBack(clock) };
        }
    }
};

// Whether a card's corner counts to an instant, so its clock must tick: a shut allowance, a re-run or a booked send.
export const selfStartTicks = (agent: AgentStanding, now: number = Date.now()): boolean =>
    limitClosed(agent, now) || agent.next?.kind === `rerun` || agent.next?.kind === `send`;

// The glyph says what goes, where the card has a glyph for it, so the words can be only when: a resend wears the card's
// own Send again glyph ("⟳ in 62m", rerunCorner), a move the arrow its "Moved to" line wears. Everything else counts on
// a clock, its verb in its words ("back in 27m", "sends 14:05"). The card's closing row and a tray's child row alike.
export const SELF_START_GLYPHS = { resend: `refresh`, moving: `arrow-right`, back: `clock`, room: `clock`, online: `clock`, send: `clock` } as const satisfies Record<
    SelfStart[`kind`],
    IconName
>;

/**
 * What moves a resting card next without its reader, as the glyph its line starts with (cardLead.ts); undefined for one
 * nothing moves. The precedence is the card's clock's (cardClock.ts): a hold's end, else a watch, else a booked message.
 */
export const waitGlyph = (agent: AgentStanding, now: number): IconName | undefined => {
    const goes = selfStart(agent, now);
    if (goes !== undefined && goes.kind !== `send`) {
        return SELF_START_GLYPHS[goes.kind];
    }
    if (watchLine(agent, now) !== undefined) {
        return promptLine(agent, now) === undefined ? `eye` : `terminal`;
    }
    return goes === undefined ? undefined : SELF_START_GLYPHS[goes.kind];
};

/** A booked move, by the name of the account it goes to; "another account" while this window has no name for it. */
export const movingTitle = (account: string | undefined): string =>
    account === undefined ? t(`agents.agentStatus.movingToAnother`) : t(`agents.agentStatus.movingTo`, { account });

// A self-start's hover, from the facts the card holds (whose limit, when it reopens, when a message goes) rather than the
// provider's refusal sentence, which was true when the turn was refused and goes stale while it waits; the slot says the
// wait, the hover the instant. Whatever goes by itself says so, so nothing needs pressing; a limit nothing is booked for
// says when it is back.
export const selfStartTip = (corner: SelfStart, now: number, provider: string): Tip => {
    const noPress = t(`agents.agentCard.noPressNeeded`);
    if (corner.kind === `room`) {
        return { title: t(`agents.agentStatus.heldMemory`), tone: `info`, note: noPress };
    }
    if (corner.kind === `online`) {
        return { title: t(`agents.agentStatus.noInternet`), tone: `info`, note: noPress };
    }
    if (corner.kind === `send`) {
        const clockWhen = corner.clock === undefined ? corner.text : formatWhen(corner.clock.at, now);
        const afterWhen = (title: string): string => (corner.turn === true ? t(`chat.sendLater.afterTurn`, { title }) : t(`chat.sendLater.afterLands`, { title }));
        const when = corner.after === undefined ? clockWhen : afterWhen(corner.after);
        const many = corner.count > 1 ? [{ label: t(`agents.agentCard.scheduledMessages`), value: corner.count }] : [];
        return { title: t(`chat.chatHeld.scheduled`), tone: `info`, rows: [{ label: t(`chat.composerIntent.sendsAt`), value: when }, ...many], note: noPress };
    }
    const providerRow = { label: t(`agents.words.provider`), value: providerLabel(provider) };
    if (corner.kind === `back`) {
        return {
            title: t(`agents.agentStatus.usageLimit`),
            tone: `warning`,
            rows: [providerRow, { label: t(`agents.agentCard.reopens`), value: formatWhen(corner.clock.at, now) }],
        };
    }
    const at = corner.kind === `resend` && corner.clock !== undefined ? [{ label: t(`agents.agentCard.resendsAt`), value: formatWhen(corner.clock.at, now) }] : [];
    return {
        title: corner.kind === `moving` ? movingTitle(corner.account) : t(`agents.agentCard.resendBooked`),
        tone: `info`,
        rows: [providerRow, ...at],
        note: noPress,
    };
};

// The watch a card's clock counts to: the first deadline to arrive is the next moment the card definitely moves. One
// definition, since the chat's own watch row asks the same question about the same conversation.
const soonestWatch = (agent: AgentStanding): AgentWatch | undefined =>
    agent.watches?.reduce(
        (first: AgentWatch | undefined, next) => (first === undefined || next.deadlineAt < first.deadlineAt ? next : first),
        undefined,
    );

// Glyph, phrase and clock, matching the shape a running turn's own readout uses (`Bash · 1m 12s`), so the board
// has one grammar for "what is this doing and for how long". The phrase is the agent's own note, not the word
// "Watching", which tells the user nothing actionable; several watches collapse to a count since truncated notes
// in a narrow lane aren't readable. The clock counts to the deadline, the next moment this card definitely moves.
// A time the agent set itself (`once`) checks nothing and gives up on nothing: it is only the time left.
// The hint is a card: one watch's pacing and deadline as two rows, several as one row each (its note, its pacing), and
// the one line that matters about the end of the wait, that it wakes the conversation. The way out is the Stop press
// beside the readout, which says so itself.
export const watchLine = (
    agent: AgentStanding,
    now: number,
): { readonly text: string; readonly countdown: string; readonly hint: Tip } | undefined => {
    const watches = agent.watches;
    const soonest = soonestWatch(agent);
    if (watches === undefined || soonest === undefined) {
        return undefined;
    }
    // The time left, in the same vocabulary as a running turn's elapsed readout.
    const countdown = formatElapsed((soonest.deadlineAt - now) / 1000);
    const hint: Tip =
        watches.length === 1 && soonest.once === true
            ? { title: t(`agents.agentStatus.timeSet`), tone: `info`, rows: [{ label: t(`agents.agentStatus.wakesIn`), value: countdown }] }
            : watches.length === 1
            ? {
                  title: t(`agents.childRows.watching`),
                  tone: `info`,
                  rows: [
                      { label: t(`agents.agentStatus.checksEvery`), value: formatElapsed(soonest.intervalSeconds) },
                      { label: t(`agents.agentStatus.givesUpIn`), value: countdown },
                  ],
                  note: t(`agents.agentStatus.wakesThisChat`),
              }
            : {
                  title: t(`agents.childRows.watching`),
                  tone: `info`,
                  rows: watches.map((watch) => ({
                      label: watch.note,
                      value:
                          watch.once === true
                              ? t(`agents.agentStatus.timeLeft`, { time: formatElapsed((watch.deadlineAt - now) / 1000) })
                              : t(`agents.agentStatus.watchPace`, {
                                    interval: formatElapsed(watch.intervalSeconds),
                                    left: formatElapsed((watch.deadlineAt - now) / 1000),
                                }),
                  })),
                  note: t(`agents.agentStatus.firstWakesChat`),
              };
    return {
        text: watches.length === 1 ? soonest.note : t(`agents.agentStatus.watchingConditions`, { count: watches.length }, watches.length),
        // "5h 46m" alone beside a running card's elapsed readout read as six hours spent, not six hours to go.
        countdown: t(`agents.agentStatus.timeLeft`, { time: countdown }),
        hint,
    };
};

// The card's readout for a job at a prompt, in the slot a watch's countdown takes: what is waiting, for how long, and
// the job a press of Stop ends. Undefined unless one holds a watch (promptHeldJob).
export const promptLine = (
    agent: AgentStanding,
    now: number,
): { readonly jobId: string; readonly program: string; readonly elapsed: string; readonly hint: Tip } | undefined => {
    const job = promptHeldJob(agent);
    if (job?.inputWait === undefined) {
        return undefined;
    }
    const elapsed = formatElapsed((now - job.inputWait.since) / 1000);
    return {
        jobId: job.id,
        program: job.inputWait.program,
        elapsed,
        hint: {
            title: t(`agents.agentStatus.waitingForInput`),
            tone: `warning`,
            rows: [
                { label: t(`agents.agentStatus.inputWaitProcess`), value: job.inputWait.program },
                { label: t(`agents.agentStatus.inputWaitFor`), value: elapsed },
            ],
            note: t(`agents.agentStatus.inputWaitNote`),
        },
    };
};
