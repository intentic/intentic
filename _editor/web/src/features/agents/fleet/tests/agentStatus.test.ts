import type { AgentJob, AgentStatus, AgentWatch } from "@intentic/sandbox-contract/schemas/agents";
import { formatWhen } from "@intentic/ui/format";
import { adoptSandboxMode } from "../../../../app/useAudience";
import { attentionReason, changesToRead, drillTarget, landFailure, retryLand, reviewAction, verbNamesReason, workspaceOverlap } from "../../../../models/agent-status/agentStatus-attention";
import { providerAccounts } from "../../../../models/providers/providerAccounts";
import { cardFailure, cardLine, standingChip } from "../../../../models/agent-status/agentStatus-chips";
import { unfinishedMark } from "../../../../models/changes/unfinishedMark";
import { cardServingAccount } from "../../board/cards/cardServingAccount";
import { attentionCalls, attentionCards } from "@intentic/sandbox-contract/models/board/places";
import { callsOwner } from "@intentic/sandbox-contract/models/agent-lanes";
import { laneOf, type RimAgent, tileRim } from "../../../../models/agent-status/agentStatus-lanes";
import { agentStandingMeta, agentStatusMeta, activityLine, currentAction } from "../../../../models/agent-status/agentStatus-meta";
import { type AgentStanding, awaitingUser, blocked, heardByParent, type ClientAgentStatus, conflictIsYours, goesBySelf, standingFrom, memoryHeld, onlyOwnerCanAnswer, promptHeldJob, turnInFlight, unregistered, watching } from "../../../../models/agent-status/agentStatus-standing";
import { limitBack, limitCountdown, promptLine, selfStart, selfStartTicks, watchLine } from "../../../../models/agent-status/agentStatus-clock";
import { landedAway, landedDelivery } from "../agentStatus-land";
import { BAD_OBJECT, CORRUPT_PATCH, MISSING_PATCH, PATCH_CLASH } from "./gitFailures";

// No mocks: agentStatus is a pure-function leaf, apart from the fleet store's chain through useChat and the router.
const none = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
// One armed watch as the roster carries it; `deadlineAt` is relative to NOW, and every countdown assertion below states
// a distance rather than a wall-clock instant.
const NOW = 1_700_000_000_000;
const watch = (over: Partial<AgentWatch> = {}): AgentWatch => ({
    id: `watch-1`,
    note: `CI run 316 on intentic/intentic`,
    intervalSeconds: 60,
    deadlineAt: NOW + 42 * 60 * 1000,
    ...over,
});

// The kanban lane projection, pure over status + attention: a cleanly-completed, auto-landed turn needs no explicit
// action, since idle/landed already reads as finished.
describe("laneOf", () => {
    // A land spends no model, so it never reaches Active: the card is pressed in Finished and stays there, drawing its
    // progress in place. The daemon still holds the worktree exactly as a turn would, so every hands-off guard reads it
    // as in flight and nothing offers a press the daemon would refuse.
    it("keeps a landing card in Finished, in flight for every guard", () => {
        expect(laneOf({ status: `landing`, attention: none })).toBe(`finished`);
        expect(laneOf({ status: `ready`, attention: none })).toBe(`finished`);
        expect(turnInFlight({ status: `landing`, attention: none })).toBe(true);
        expect(agentStatusMeta(`landing`).label).toBe(`Landing…`);
    });

    // (2026-12-17) A turn whose closing said it left work undone: Finished would tell a reader who skimmed the reply that it
    // was done. Its own running turn is the one working on it, so it is Active then, as a need is.
    it("keeps a card whose last turn left work open out of Finished, until a turn takes it up", () => {
        expect(laneOf({ status: `idle`, attention: { ...none, leftOpen: true } })).toBe(`attention`);
        expect(laneOf({ status: `ready`, attention: { ...none, leftOpen: true } })).toBe(`attention`);
        expect(laneOf({ status: `running`, attention: { ...none, leftOpen: true } })).toBe(`active`);
        expect(attentionReason({ status: `idle`, attention: { ...none, leftOpen: true } })).toBe(`Left open`);
    });

    it("routes pending plan/question/conflict and errors to attention", () => {
        expect(laneOf({ status: `running`, attention: { ...none, plan: true } })).toBe(`attention`);
        expect(laneOf({ status: `running`, attention: { ...none, question: true } })).toBe(`attention`);
        expect(laneOf({ status: `conflict`, attention: { ...none, conflict: true } })).toBe(`attention`);
        expect(laneOf({ status: `awaiting`, attention: none })).toBe(`attention`);
        expect(laneOf({ status: `error`, attention: none })).toBe(`attention`);
    });

    // The lane a turn lands in when the daemon dies under it: its attention flags were runtime state and died with it,
    // so only the status it started with says the turn stopped mid-task.
    it("routes an interrupted turn to attention, not finished", () => {
        expect(laneOf({ status: `interrupted`, attention: none })).toBe(`attention`);
    });

    it("routes running turns and fresh drafts to active", () => {
        expect(laneOf({ status: `running`, attention: none })).toBe(`active`);
        expect(laneOf({ status: `draft`, attention: none })).toBe(`active`);
    });

    // A sent-but-unfiled turn is work in flight; only whose account of it the card draws differs from `running`.
    it("routes a sent-but-unfiled turn to active", () => {
        expect(laneOf({ status: `starting`, attention: none })).toBe(`active`);
    });

    // A draft is the tab about to be typed into; a refused send is a card for work that never started and won't until
    // the user acts, so it belongs in attention, not active.
    it("routes a refused send to attention, apart from the draft it is not", () => {
        expect(laneOf({ status: `failed`, attention: none })).toBe(`attention`);
    });

    // `stopping` and `stopped` both file under attention from the press onward: an ending before the work was done,
    // whose worktree only a further message carries forward.
    it("files both halves of a stop under attention, from the press onwards", () => {
        expect(laneOf({ status: `stopping`, attention: none })).toBe(`attention`);
        expect(laneOf({ status: `stopped`, attention: none })).toBe(`attention`);
    });

    // Waving a question away also ends the turn, but nothing is owed afterward, so it files under finished instead,
    // from the press onward, unlike a stop.
    it("files a dismissed card under finished, from the press onwards", () => {
        expect(laneOf({ status: `dismissing`, attention: none })).toBe(`finished`);
        expect(laneOf({ status: `idle`, attention: none })).toBe(`finished`);
    });

    // Both unwinds are still live turns to every hands-off guard, whatever lane they're drawn in: the worktree is the
    // turn's working state until the generator lets go.
    it("keeps both endings in flight for the hands-off guards", () => {
        expect(turnInFlight({ status: `stopping`, attention: none })).toBe(true);
        expect(turnInFlight({ status: `dismissing`, attention: none })).toBe(true);
    });

    // A turn the daemon is already re-running (a rotated token, an outage) has stopped without ending, so it stays
    // active rather than briefly reading as finished.
    it("keeps a turn that is coming back in active, not finished", () => {
        expect(laneOf({ status: `resuming`, attention: none })).toBe(`active`);
    });

    it("routes landed and idle agents to finished: the auto-finish rule", () => {
        expect(laneOf({ status: `landed`, attention: none })).toBe(`finished`);
        expect(laneOf({ status: `idle`, attention: none })).toBe(`finished`);
    });

    it("routes ready (held for a deliberate land) to finished, not attention", () => {
        // The user chose to hold work for review: an offer, never a warning, so it must not route to Attention.
        expect(laneOf({ status: `ready`, attention: none })).toBe(`finished`);
    });

    // An agent with an armed watch ended its turn and files idle, but it will run again by itself: active, not
    // attention, since nothing is owed by the user here.
    // The daemon reads an armed watch as a wake to come, and says so (awaitingWake).
    it("keeps an idle agent with an armed watch in active: it will run again by itself", () => {
        expect(laneOf({ status: `idle`, attention: none, watches: [watch()], awaitingWake: true })).toBe(`active`);
        expect(laneOf({ status: `landed`, attention: none, watches: [watch()], awaitingWake: true })).toBe(`active`);
    });

    // The daemon's own reading decides where it says: a wake waiting in the queue keeps a card active with no watch at
    // all, and a daemon that says nothing wakes it is not second-guessed from the list it still shows.
    it("reads the daemon's awaitingWake before its watch list", () => {
        expect(laneOf({ status: `idle`, attention: none, awaitingWake: true })).toBe(`active`);
        expect(laneOf({ status: `idle`, attention: none, awaitingWake: false, watches: [watch()] })).toBe(`finished`);
    });

    // An empty watch list is the same as no list: the daemon clears the projection when the last watch ends.
    it("treats a conversation whose watches have all ended as finished again", () => {
        expect(laneOf({ status: `idle`, attention: none, watches: [] })).toBe(`finished`);
        expect(laneOf({ status: `idle`, attention: none })).toBe(`finished`);
    });

    // A watch never outranks a question: blocked-on-the-user is read first, so the lane still means what it says.
    it("still routes a watching agent that needs the user to attention", () => {
        expect(laneOf({ status: `awaiting`, attention: { ...none, question: true }, watches: [watch()] })).toBe(`attention`);
    });

    // 2026-11-25: an orchestrator whose turn ended beside a workflow run with three children waiting to start was filed
    // Finished, its tray reading "3 at work". Their reports wake it, as a watch does, so it is not over.
    it("keeps a parent whose own turn ended in active while what it started still works", () => {
        const run = { id: `wfr-1`, name: `flatten-dom`, calls: 11, working: 3, failed: 0, startedAt: 1 };
        expect(laneOf({ status: `landed`, attention: none, scriptRuns: [run] })).toBe(`active`);
        expect(laneOf({ status: `idle`, attention: none, subagents: { running: 2 } })).toBe(`active`);
        expect(laneOf({ status: `landed`, attention: none, scriptRuns: [], subagents: { running: 0 } })).toBe(`finished`);
        // Its Land now pressed meanwhile ends in the lane it was pressed in, rather than hopping to Finished and back.
        expect(laneOf({ status: `ready`, attention: none, subagents: { running: 1 } })).toBe(`active`);
        expect(laneOf({ status: `landing`, attention: none, subagents: { running: 1 } })).toBe(`active`);
        // Its own trouble is still the reader's first.
        expect(laneOf({ status: `awaiting`, attention: { ...none, question: true }, scriptRuns: [run] })).toBe(`attention`);
        // And a chat tab's copied standing places it the same way.
        expect(laneOf(standingFrom({ status: `landed`, attention: none, scriptRuns: [run], subagents: { running: 3 } }))).toBe(`active`);
    });
});

// Only the pair that must be told apart is pinned here: an ending by the user's hand and one stopped mid-flight by
// something the daemon is repairing look identical as a spinner.
describe("agentStatusMeta", () => {
    it("names a turn that is coming back apart from one that is going away", () => {
        expect(agentStatusMeta(`resuming`)).toMatchObject({ label: `Resuming…`, icon: `spinner`, spin: true });
        expect(agentStatusMeta(`stopping`)).toMatchObject({ label: `Stopping…` });
    });

    // A sent turn apart from a filed one: same spinner and hue, since the difference is about the record, not how busy
    // the agent is.
    it("names a sent turn the daemon has not filed yet", () => {
        expect(agentStatusMeta(`starting`)).toMatchObject({ label: `Starting…`, icon: `spinner`, spin: true });
    });
});

// The one gate every fleet verb is refused through (archive, review, land, drop, prefetch), and the one that decides
// whether opening a card latches its tab as registered.
describe("unregistered", () => {
    it("names every client-only standing and nothing the daemon assigns", () => {
        expect(([`draft`, `starting`, `failed`, `resumed`] as ClientAgentStatus[]).map(unregistered)).toEqual([true, true, true, true]);
        expect(
            (
                [
                    `idle`,
                    `running`,
                    `awaiting`,
                    `ready`,
                    `landed`,
                    `conflict`,
                    `error`,
                    `interrupted`,
                    `stopping`,
                    `stopped`,
                    `resuming`,
                ] as AgentStatus[]
            ).map(unregistered),
        ).not.toContain(true);
    });

    // The elapsed on a starting card runs from the send, so live readouts treat it as a live turn even while other
    // guards refuse it one status earlier.
    it("counts a sent turn as in flight, so its card ticks like the work it is", () => {
        expect(turnInFlight({ status: `starting`, attention: none })).toBe(true);
        expect(blocked({ status: `starting`, attention: none })).toBe(false);
        expect(awaitingUser({ status: `starting`, attention: none })).toBe(false);
    });
});

// The Changes legend's mark says more of the session's work is to come, so it follows the board's lane, except for a card
// in Attention only over a follow-up, whose landed work is whole.
describe("unfinishedMark", () => {
    const STATUSES: readonly (AgentStatus | ClientAgentStatus)[] = [
        `idle`,
        `running`,
        `awaiting`,
        `ready`,
        `landed`,
        `conflict`,
        `error`,
        `interrupted`,
        `stopping`,
        `stopped`,
        `resuming`,
        `draft`,
        `starting`,
        `failed`,
    ];
    const FLAGS: readonly AgentStanding[`attention`][] = [
        none,
        { ...none, plan: true },
        { ...none, question: true },
        { ...none, permission: true },
        { ...none, conflict: true },
    ];

    it("marks exactly what the board does not call finished, across every state", () => {
        for (const status of STATUSES) {
            for (const attention of FLAGS) {
                const agent = { status, attention };
                expect({ status, attention, marked: unfinishedMark(agent) !== undefined }).toEqual({
                    status,
                    attention,
                    marked: laneOf(agent) !== `finished`,
                });
            }
        }
    });

    it("leaves a landed session unmarked when only a follow-up keeps it in Attention", () => {
        for (const attention of [
            { ...none, leftOpen: true },
            { ...none, need: true },
        ]) {
            const agent: AgentStanding = { status: `landed`, attention, board: { lane: `attention` } };
            expect(laneOf(agent)).toBe(`attention`);
            expect(unfinishedMark(agent)).toBeUndefined();
        }
        // A child's stop lifts its parent's card, and says nothing of what the parent landed.
        expect(unfinishedMark({ status: `landed`, attention: none, board: { lane: `attention` } })).toBeUndefined();
    });

    it("still marks a follow-up card whose own work is not all in", () => {
        const open = { ...none, leftOpen: true };
        expect(unfinishedMark({ status: `conflict`, attention: open, board: { lane: `attention` } })?.label).toBe(`Land conflict`);
        expect(unfinishedMark({ status: `stopped`, attention: open, board: { lane: `attention` } })?.label).toBe(`Stopped`);
        expect(unfinishedMark({ status: `running`, attention: open, board: { lane: `active` } })?.label).toBe(`Still working`);
    });

    // One of these draws per contributing session, so a busy review does it four times at once; the ring, not a pulse,
    // tells it apart from a chip's flat identity tint while standing still.
    it("stands still: a per-chip mark may not animate", () => {
        for (const status of STATUSES) {
            for (const attention of FLAGS) {
                expect(unfinishedMark({ status, attention })?.dot ?? ``).not.toMatch(/\banimate-/);
            }
        }
        expect(unfinishedMark({ status: `running`, attention: none })?.dot).toContain(`ring-2`);
    });

    it("names why, in the board's own words", () => {
        expect(unfinishedMark({ status: `running`, attention: none })?.label).toBe(`Still working`);
        expect(unfinishedMark({ status: `running`, attention: { ...none, question: true } })?.label).toBe(`Question`);
        expect(unfinishedMark({ status: `conflict`, attention: none })?.label).toBe(`Land conflict`);
        expect(unfinishedMark({ status: `error`, attention: none })?.label).toBe(`Error`);
        expect(unfinishedMark({ status: `interrupted`, attention: none })?.label).toBe(`Interrupted`);
        expect(unfinishedMark({ status: `stopped`, attention: none })?.label).toBe(`Stopped`);
        // Not "failed" and not "error": nothing ran to fail and there's no agent to have erred, only that this card
        // isn't an agent at all.
        expect(unfinishedMark({ status: `failed`, attention: none })?.label).toBe(`Didn't start`);
        // Not "Still working": the user pressed Stop, and saying so would be the same contradiction the board's lane
        // used to show.
        expect(unfinishedMark({ status: `stopping`, attention: none })?.label).toBe(`Stopping`);
        // A dismissal has left this legend entirely: nothing is unfinished about a card the user waved away.
        expect(unfinishedMark({ status: `dismissing`, attention: none })).toBeUndefined();
        // On its way back in, the blocker is the daemon's to clear, so nothing about this chip is the user's business
        // beyond "not done yet".
        expect(unfinishedMark({ status: `resuming`, attention: none })?.label).toBe(`Still working`);
        // A turn parked before any flag went up has nothing more specific to say than that it stopped.
        expect(unfinishedMark({ status: `awaiting`, attention: none })?.label).toBe(`Waiting on you`);
    });

    // An id the roster no longer carries: archived or retired. Leaving the board is what a finished session does, so
    // absence is itself an answer.
    it("says nothing for an agent the roster has dropped", () => {
        expect(unfinishedMark(undefined)).toBeUndefined();
    });

    // The one active card that isn't working: "Still working" would be false for an agent waiting on someone else's CI,
    // so the mark names which kind of unfinished it is.
    it("tells a card waiting on a condition apart from one still working", () => {
        const waiting = unfinishedMark({ status: `idle`, attention: none, watches: [watch()], awaitingWake: true });
        const working = unfinishedMark({ status: `running`, attention: none, watches: [watch()], awaitingWake: true });
        expect(waiting?.label).toContain(`condition`);
        expect(working?.label).toContain(`working`);
        expect(waiting?.label).not.toEqual(working?.label);
    });
});

// Every way a card can be parked on a person must say so in words: `permission` had a verb in one ranked list and no
// chip word in the other, so it fell back to a bare glyph.
describe("attentionReason · every park names itself", () => {
    const FLAGS = [`plan`, `question`, `permission`, `service`, `capability`, `conflict`, `leftOpen`] as const;

    // The reported bug, pinned as itself: not "some chip appears" but the word, since the complaint was that a glyph is
    // not one.
    it("names a tool permission instead of drawing a bare glyph", () => {
        const parked: AgentStanding = { status: `awaiting`, attention: { ...none, permission: true } };
        expect(attentionReason(parked)).toBe(`Permission`);
        expect(laneOf(parked)).toBe(`attention`);
    });

    // Held to the same measured width the limit chip is pinned at below: this chip is shrink-0 beside a title that
    // isn't, so its characters come off the agent's own name.
    it("keeps the new word inside the width the card was measured at", () => {
        expect(attentionReason({ status: `awaiting`, attention: { ...none, permission: true } })?.length).toBeLessThanOrEqual(12);
    });

    // And not the plan's word: two chips reading the same words over two different asks teaches the reader that a chip
    // doesn't repay a glance.
    it("tells a permission apart from a plan", () => {
        const words = {
            permission: attentionReason({ status: `awaiting`, attention: { ...none, permission: true } }),
            plan: attentionReason({ status: `awaiting`, attention: { ...none, plan: true } }),
        };
        expect(words).toEqual({ permission: `Permission`, plan: `Approval needed` });
    });

    // Asserted over the whole flag set so a flag added later can't ship with nothing to say; `satisfies` in the source
    // makes a missing key a build error, and this catches one with no words behind it.
    it("gives every attention flag both a word and a verb", () => {
        const said = FLAGS.map((flag) => {
            const agent = { status: `awaiting` as const, attention: { ...none, [flag]: true }, branch: `agent/x` };
            return { flag, chip: attentionReason(agent), verb: reviewAction(agent) };
        });
        expect(said).toEqual(FLAGS.map((flag) => ({ flag, chip: expect.stringMatching(/\S/u), verb: expect.stringMatching(/\S/u) })));
    });

    // "Land conflict" beside a press only the reader can make reads as the agent's problem, so the chip names whose
    // problem it is. Same width budget as every other chip, and only when every cause left is the reader's own.
    it("names a refusal the reader has to clear as theirs, not as the agent's", () => {
        const mine: AgentStanding = { status: `conflict`, attention: none, conflictCauses: [`workspace`] };
        expect(attentionReason(mine)).toBe(`Your edits`);
        // No wider than the word it replaces: the chip is shrink-0 beside a title that isn't.
        const generic = attentionReason({ status: `conflict`, attention: none }) ?? ``;
        expect(attentionReason(mine)?.length).toBeLessThanOrEqual(generic.length);
        expect(conflictIsYours(mine)).toBe(true);
    });

    // Anything the agent can still rebase keeps the generic word: its press is the one on offer, and a chip promising
    // the reader work they needn't do is as wrong as one hiding work they must.
    it("keeps the agent's word while any cause is the agent's, and for a refusal with no causes named", () => {
        const mixed: AgentStanding = { status: `conflict`, attention: none, conflictCauses: [`workspace`, `diverged`] };
        expect(attentionReason(mixed)).toBe(`Land conflict`);
        expect(conflictIsYours(mixed)).toBe(false);
        // No causes at all is a daemon that could not attribute the refusal; the board falls back as it always did.
        expect(attentionReason({ status: `conflict`, attention: none })).toBe(`Land conflict`);
        expect(conflictIsYours({ status: `conflict`, attention: none, conflictCauses: [] })).toBe(false);
    });

    // The chip and the press must rank the same flags the same way: two hand-kept lists once disagreed on setup vs. a
    // plain question, leaving a card with both wearing contradictory instructions.
    it("leads the chip and the press with the same park", () => {
        const both = { status: `awaiting` as const, attention: { ...none, question: true, capability: true }, branch: `agent/x` };
        expect({ chip: attentionReason(both), verb: reviewAction(both) }).toEqual({ chip: `Setup needed`, verb: `Set up` });
    });

    // (2026-12-21) The card's corner goes quiet where its press already says why: "Answer" is a question's. Not where the
    // verb leaves the reason out, nor where a word that outranks the park holds the corner.
    it("lets the press stand for the corner only where its verb names the park", () => {
        const parked = (flag: string, over: Partial<AgentStanding> = {}): AgentStanding => ({ status: `awaiting`, attention: { ...none, [flag]: true }, ...over });
        expect([`question`, `leftOpen`, `plan`, `capability`, `need`, `permission`].map((flag) => verbNamesReason(parked(flag)))).toEqual(Array.from({ length: 6 }, () => true));
        expect(verbNamesReason(parked(`credential`))).toBe(false);
        expect(verbNamesReason({ status: `conflict`, attention: none })).toBe(false);
        // A spent allowance says "Limit" in the corner while the press still answers the question behind it.
        const limitedAsk = parked(`question`, { status: `error`, ...SHUT });
        expect(attentionReason(limitedAsk)).toBe(`Limit`);
        expect(verbNamesReason(limitedAsk)).toBe(false);
        // No park, nothing to stand for.
        expect(verbNamesReason({ status: `stopped`, attention: none })).toBe(false);
    });

    // `awaiting` can hold a park the attention schema has no flag for (a browser or terminal hand-off); "Waiting on
    // you" is the floor, bounded so it never shadows a word that knows the real reason nor leaks onto settled cards.
    it("says the plainest true thing for a park that raises no flag, and nothing at all for no park", () => {
        expect(attentionReason({ status: `awaiting`, attention: none })).toBe(`Waiting on you`);
        expect(attentionReason({ status: `awaiting`, attention: { ...none, capability: true } })).toBe(`Setup needed`);
        const settled: readonly (AgentStatus | ClientAgentStatus)[] = [`running`, `idle`, `landed`, `ready`];
        expect(settled.map((status) => attentionReason({ status, attention: none }))).toEqual(settled.map(() => undefined));
    });
});

// The card's compact readout for an armed watch: glyph, phrase and clock, the same grammar the running card's tool line
// uses since a board is scanned down one column.
describe("watchLine", () => {
    it("says nothing at all for the conversations that are not watching anything", () => {
        expect(watchLine({ status: `idle`, attention: none }, NOW)).toBeUndefined();
        expect(watchLine({ status: `idle`, attention: none, watches: [] }, NOW)).toBeUndefined();
        expect(watching({ status: `idle`, attention: none, watches: [] })).toBe(false);
    });

    // The note is the phrase: the agent wrote what it's waiting for so someone could read it here, since the glyph
    // alone tells nothing actionable.
    it("leads with the agent's own note and counts down to the deadline", () => {
        const armed = watch();
        const line = watchLine({ status: `idle`, attention: none, watches: [armed] }, NOW);
        expect(line?.text).toBe(armed.note);
        // Said as time left: "42m" alone beside a running card's elapsed readout read as time spent.
        expect(line?.countdown).toBe(`42m left`);
    });

    // Several notes truncated into a narrow column read as noise, so they collapse to a count; the clock still names
    // the soonest deadline, the next time this conversation comes back to life.
    it("collapses several watches to a count and counts down to the first of them", () => {
        const watches = [watch({ deadlineAt: NOW + 3 * 60 * 60 * 1000 }), watch({ id: `watch-2`, note: `deploy`, deadlineAt: NOW + 5 * 60 * 1000 })];
        const line = watchLine({ status: `idle`, attention: none, watches }, NOW);
        expect(line?.text).toContain(String(watches.length));
        expect(line?.countdown).toBe(`5m left`);
    });

    // The hint carries what the line can't: every note in full with its pacing, and that the end of the wait is the
    // agent working again, not a notification, which is what decides whether a user leaves it armed.
    it("spells the pacing, every note in full, and what happens when it ends", () => {
        const first = watch();
        const second = watch({ id: `watch-2`, note: `deploy` });
        const hint = watchLine({ status: `idle`, attention: none, watches: [first, second] }, NOW)?.hint;
        expect(hint?.rows?.map((row) => row.label)).toEqual([first.note, second.note]);
        expect(hint?.rows?.[0]?.value).toContain(`1m`);
        expect(hint?.note).toBe(`First one wakes it`);
    });

    // One watch: its note is the line itself, so the card is just the pacing and the deadline.
    it("gives one watch its pacing and deadline as two rows, and says it wakes the chat", () => {
        expect(watchLine({ status: `idle`, attention: none, watches: [watch()] }, NOW)?.hint).toEqual({
            title: `Watching`,
            tone: `info`,
            rows: [
                { label: `Checks every`, value: `1m` },
                { label: `Gives up in`, value: `42m` },
            ],
            note: `Wakes this chat`,
        });
    });

    // Pacing in the fewest characters that stay true: a half-hourly check reads as minutes, not seconds.
    it("says a slow cadence in minutes", () => {
        expect(watchLine({ status: `idle`, attention: none, watches: [watch({ intervalSeconds: 1800 })] }, NOW)?.hint.rows?.[0]?.value).toBe(`30m`);
    });
});

// A job its turn left running, whose exit the watch `watch-1` waits on; `inputWait` while it sits at a prompt.
const job = (over: Partial<AgentJob> = {}): AgentJob => ({
    id: `job-9672`,
    label: `npx eslint src/components/RailCard.vue`,
    session: `agent-f8b7ed13`,
    startedAt: NOW - 60 * 60 * 1000,
    watch: `watch-1`,
    ...over,
});
const AT_PROMPT = { since: NOW - 58 * 60 * 1000, program: `npm exec eslint src/components/RailCard.vue` };

// 2026-10-04: an `npx eslint` asked "Ok to proceed? (y)" as its turn ended. The card sat in Active under a six-hour
// countdown, its Land press hidden behind a wake that only the command's exit could bring.
describe("a watch held by a command at a prompt", () => {
    const held = { status: `idle` as const, attention: none, watches: [watch()], awaitingWake: true, jobs: [job({ inputWait: AT_PROMPT })] };

    it("is the reader's to end: Attention, chipped as needing input", () => {
        expect(laneOf(held)).toBe(`attention`);
        expect(blocked(held)).toBe(true);
        expect(attentionReason(held)).toBe(`Needs input`);
    });

    it("is a wake to come like any other while the job runs on, or once it has ended", () => {
        expect(laneOf({ ...held, jobs: [job()] })).toBe(`active`);
        expect(laneOf({ ...held, jobs: [job({ inputWait: AT_PROMPT, endedAt: NOW })] })).toBe(`active`);
        expect(promptHeldJob({ ...held, jobs: [job()] })).toBeUndefined();
    });

    it("is not held while another watch can still wake it, nor while a turn is running", () => {
        expect(laneOf({ ...held, watches: [watch(), watch({ id: `watch-ci`, note: `CI run 316` })] })).toBe(`active`);
        expect(laneOf({ ...held, status: `running` })).toBe(`active`);
    });

    it("reads on the card as what waits and for how long, with the job its Stop ends", () => {
        expect(promptLine(held, NOW)).toEqual({
            jobId: `job-9672`,
            program: AT_PROMPT.program,
            elapsed: `58m`,
            hint: {
                title: `Waiting for input`,
                tone: `warning`,
                rows: [
                    { label: `Process`, value: AT_PROMPT.program },
                    { label: `Waiting for`, value: `58m` },
                ],
                note: `Nothing in the sandbox will answer it. Stop ends the command, so the work can land.`,
            },
        });
        expect(promptLine({ ...held, jobs: [job()] }, NOW)).toBeUndefined();
    });
});

// A spent allowance arrives as `status: "error"` and is a wait rather than a fault, a stall the reader is shown until
// something is booked to carry it on.
const SHUT = { failureCode: `rate_limit`, limitResetsAt: (NOW + 4 * 60 * 60 * 1000) / 1000 };
const OPEN = { failureCode: `rate_limit`, limitResetsAt: (NOW - 60 * 60 * 1000) / 1000 };
describe("a spent allowance", () => {
    // The lane, in both halves of the wait: shut or open makes no difference to whether a person is needed, since the
    // turn goes nowhere until somebody sends it.
    it("stays in attention for the whole wait, shut window or open", () => {
        expect(laneOf({ status: `error`, attention: none, ...SHUT })).toBe(`attention`);
        expect(laneOf({ status: `error`, attention: none, ...OPEN })).toBe(`attention`);
        expect(blocked({ status: `error`, attention: none, ...SHUT })).toBe(true);
    });

    // Booked to go again at the reset, nothing is owed: counted as a call, it held the badge and the tab title up for
    // hours over a question the reader had already answered. Active, as an armed watch is, and the card keeps its
    // "Limit" chip, so the stall is still in sight.
    it("leaves attention once a resend is booked at the reset", () => {
        const booked: AgentStanding = { status: `error`, attention: none, ...SHUT, next: { kind: `rerun`, at: SHUT.limitResetsAt * 1000 } };
        expect(blocked(booked)).toBe(false);
        expect(laneOf(booked)).toBe(`active`);
        expect(unfinishedMark(booked)?.label).toBe(`Resend booked`);
        expect(attentionReason(booked)).toBe(`Limit`);
        expect(laneOf({ ...booked, awaitingWake: true })).toBe(`active`);
        // With nothing carrying it on, the same card is the reader's again.
        expect(laneOf({ ...booked, next: undefined })).toBe(`attention`);
    });

    // The one spent allowance already under way: the policy is carrying the held turn to another account on the resume
    // pass's next beat, seconds out, so filing it in Attention would flash a card nobody needs to touch.
    it("leaves attention only while a move to another account is booked", () => {
        const moving: AgentStanding = { status: `error`, attention: none, ...SHUT, next: { kind: `rerun`, at: NOW, onto: `acct-2` } };
        expect(blocked(moving)).toBe(false);
        expect(laneOf(moving)).toBe(`active`);
        const unread = providerAccounts.value;
        providerAccounts.value = { ...unread, claude: [{ id: `acct-2`, label: `Work`, connectedAt: 1 }] };
        expect(unfinishedMark({ ...moving, provider: `claude` })?.label).toBe(`Moving to Work`);
        providerAccounts.value = unread;
        // An account this window has no name for is said in words, never by its id.
        expect(unfinishedMark({ ...moving, provider: `claude` })?.label).toBe(`Moving to another account`);
    });

    // The chip does the work: the card carries no other sentence about the wall, and both halves of the wait name the
    // same condition since the reader's question has the same answer either side of the reset.
    it("names the condition in the corner instead of calling it an error", () => {
        expect(attentionReason({ status: `error`, attention: none, ...SHUT })).toBe(`Limit`);
        expect(attentionReason({ status: `error`, attention: none, ...OPEN })).toBe(`Limit`);
    });

    // A layout constraint, not taste: the chip is shrink-0 beside a title that isn't, so every character it grows comes
    // off the agent's own name. Pinned for these labels only; longer siblings on the same chip are unmeasured.
    it("keeps the chip short enough that the card can still say which agent it is", () => {
        expect(attentionReason({ status: `error`, attention: none, ...SHUT })?.length).toBeLessThanOrEqual(5);
        expect(attentionReason({ status: `running`, attention: { ...none, question: true } })?.length).toBeLessThanOrEqual(8);
    });

    // "View error" points at a transcript ending in a polite refusal; there's nothing to diagnose, so the label names
    // the destination.
    it("does not offer to view an error", () => {
        expect(reviewAction({ status: `error`, attention: none, branch: `agent/x`, ...SHUT })).toBe(`Open chat`);
    });

    // The clock corner: minutes while that's a number a person can hold, the day and hour once it isn't, since a weekly
    // pool measured in hours is arithmetic, not information. Whole minutes rounded up, never seconds: the instant is
    // the provider's guess, and "26m 26s" ticking on a card claimed a precision nobody had.
    it("counts down in whole minutes while that is a wait, and names the instant once it is not", () => {
        const at = NOW + 39 * 60 * 1000 + 20_000;
        expect(limitCountdown({ status: `error`, attention: none, failureCode: `rate_limit`, limitResetsAt: at / 1000 }, NOW)).toEqual({
            at,
            text: `40m`,
            wait: true,
        });
        // Seconds from the reset still read as a minute, never "0m".
        expect(limitCountdown({ status: `error`, attention: none, failureCode: `rate_limit`, limitResetsAt: (NOW + 5_000) / 1000 }, NOW)?.text).toBe(
            `1m`,
        );
        // Four hours out: a clock time, not a count. The exact string is the locale's; this pins the shape.
        const far = limitCountdown({ status: `error`, attention: none, ...SHUT }, NOW);
        expect(far?.wait).toBe(false);
        expect(far?.text).toMatch(/\d{2}:\d{2}/u);
    });

    // A wait takes "in", an instant stands bare: "back 26m 26s" read as a sentence missing its word.
    it("says a wait with its preposition and an instant without one", () => {
        expect(limitBack({ at: NOW, text: `40m`, wait: true })).toBe(`back in 40m`);
        expect(limitBack({ at: NOW, text: `Thu 14:05`, wait: false })).toBe(`back Thu 14:05`);
    });

    // The card's corner for each shape of the wait. Booked, it says what goes by itself and when, which is why a card
    // that isn't running rests in Active; a booked move goes on the resume pass's next beat whatever the refused
    // account's reset says, so it names where, not when.
    it("names what goes by itself, and when, in the card's corner", () => {
        const in40 = NOW + 40 * 60 * 1000;
        const soon: AgentStanding = { status: `error`, attention: none, failureCode: `rate_limit`, limitResetsAt: in40 / 1000 };
        expect(selfStart(soon, NOW)?.text).toBe(`back in 40m`);
        expect(selfStart({ ...soon, next: { kind: `rerun`, at: in40 } }, NOW)?.text).toBe(`in 40m`);
        // The instant it states is the re-run's own, which waits behind a still-spent account past the reset.
        expect(selfStart({ ...soon, next: { kind: `rerun`, at: NOW + 4 * 60 * 60 * 1000 } }, NOW)?.text).toMatch(/^(?:\S.* )?\d{2}:\d{2}$/u);
        // Past its instant a booked resend goes on the pass's next beat: said so, not dropped for a date that makes a
        // card resting in Active look stuck.
        expect(selfStart({ status: `error`, attention: none, ...OPEN, next: { kind: `rerun`, at: NOW - 1_000 } }, NOW)?.text).toBe(`in a moment`);
        const moving: AgentStanding = { ...soon, next: { kind: `rerun`, at: NOW, onto: `acct-2` } };
        expect(selfStart(moving, NOW, { accountOf: () => `Work` })).toEqual({ kind: `moving`, account: `Work`, text: `moving to Work` });
        expect(selfStart(moving, NOW)).toEqual({ kind: `moving`, account: undefined, text: `moving to another account` });
    });

    // Nothing carrying it on and the window open: the corner is the ordinary date's again. And a real failure never gets one.
    it("leaves the corner to the date once nothing is waited on", () => {
        expect(selfStart({ status: `error`, attention: none, ...OPEN }, NOW)).toBeUndefined();
        expect(selfStart({ status: `error`, attention: none }, NOW)).toBeUndefined();
    });

    // Once the window is open there's no instant left to count to, and a provider that published none (Grok, Cursor)
    // never had one; either way the corner keeps its ordinary date.
    it("shows no clock once the window is open, or when nobody named one", () => {
        expect(limitCountdown({ status: `error`, attention: none, ...OPEN }, NOW)).toBeUndefined();
        expect(limitCountdown({ status: `error`, attention: none, failureCode: `rate_limit` }, NOW)).toBeUndefined();
    });

    // The guard that keeps all of the above honest: none of it may reach a failure that is a real failure, which keeps
    // its red line, amber chip and report.
    it("changes nothing about a failure nobody classified", () => {
        const crashed: AgentStanding = { status: `error`, attention: none };
        expect(laneOf(crashed)).toBe(`attention`);
        expect(blocked(crashed)).toBe(true);
        expect(attentionReason(crashed)).toBe(`Error`);
        expect(limitCountdown(crashed, NOW)).toBeUndefined();
    });
});

// The same two-level fold for what happens when a turn breaks now lives in models/conversations/endings/turnBreak.ts, one question per
// ending rather than a boolean per switch; turnBreak.test.ts covers its precedence.

// The identity tile's rim: how far round, and in what ink. One function, because the board card and the rail card
// render from it and may not disagree.
describe(`tileRim`, () => {
    const at = (over: Partial<RimAgent> = {}): RimAgent => ({ status: `idle`, attention: none, ...over });
    const ring = (over: Partial<RimAgent> = {}) => tileRim(at(over), { quiet: false }).ring;

    // THE COMPLAINT THIS ANSWERS: a finished session that kept no list wore a context arc, half-empty, and read as
    // unfinished in a lane of finished work. No list is one item, the work itself, lit once the card is finished.
    it(`closes a finished session's rim whole when it kept no list`, () => {
        expect(tileRim(at(), { quiet: false })).toEqual({
            ring: { segments: 1, filled: 1, active: 0, asking: false, seal: `closed` },
            tone: `text-accent`,
        });
    });

    it(`holds a listless session's work in hand while a turn works on it, and nothing before it starts`, () => {
        expect(ring({ status: `running` })).toMatchObject({ segments: 1, filled: 0, active: 1, seal: `open` });
        expect(ring({ status: `draft` })).toMatchObject({ segments: 1, filled: 0, active: 0, seal: `open` });
    });

    // A card that broke, was stopped or waits for its time is not at work: a part-lit rim there read as running. The
    // daemon keeps the list's last marks, so `doing` is still set on such a card and must be ignored.
    it(`holds nothing in hand on a card no turn is working on`, () => {
        for (const status of [`error`, `stopped`, `interrupted`] as const) {
            expect(ring({ status })).toMatchObject({ active: 0, seal: `open` });
            expect(ring({ status, checklist: { done: 2, total: 5, doing: 1 } })).toMatchObject({ filled: 2, active: 0 });
            expect(ring({ status, checklist: { done: 2, total: 2 } })).toMatchObject({ filled: 2, seal: `open` });
        }
    });

    it(`draws a receipt's rim in quiet ink`, () => {
        expect(tileRim(at(), { quiet: true }).tone).toBe(`text-subtle`);
    });

    // ONE SEGMENT PER ITEM: five items are five ticks, and the session's ending is the seal, not a sixth.
    it(`keeps one segment per item, the item in hand part-lit`, () => {
        expect(ring({ status: `running`, checklist: { done: 2, total: 5, doing: 1 } })).toEqual({
            segments: 5,
            filled: 2,
            active: 1,
            asking: false,
            seal: `open`,
        });
    });

    // An older daemon sends no `doing`, and a list between items has nothing marked: no item reads as in hand.
    it(`marks nothing in hand that the agent did not mark`, () => {
        expect(ring({ status: `running`, checklist: { done: 2, total: 5 } })).toMatchObject({ active: 0 });
    });

    // WORKING AND ASKED READ APART: the same item, in the info ink while the session waits on an answer.
    it(`says when the item in hand waits on the reader`, () => {
        expect(ring({ status: `awaiting`, checklist: { done: 2, total: 5, doing: 1 } })).toMatchObject({ active: 1, asking: true });
        expect(ring({ status: `running`, attention: { ...none, permission: true }, checklist: { done: 2, total: 5, doing: 1 } })).toMatchObject({
            asking: true,
        });
    });

    // Asked between items, the next one is what the answer holds up.
    it(`holds the next item in hand while it asks with nothing marked`, () => {
        expect(ring({ status: `awaiting`, checklist: { done: 2, total: 5 } })).toMatchObject({ filled: 2, active: 1, asking: true });
    });

    // A rim seals on the card filing in Finished, not on the turn merely resting: a parked question, a stop and a
    // break all rest, and none of them is finished work.
    it(`leaves the seal open on a card that is not finished`, () => {
        expect(ring({ status: `awaiting` })).toMatchObject({ filled: 0, seal: `open` });
        expect(ring({ status: `stopped` })).toMatchObject({ filled: 0, seal: `open` });
        expect(ring({ status: `error`, checklist: { done: 2, total: 2 } })).toMatchObject({ segments: 2, filled: 2, seal: `open` });
    });

    // A list emptied by a turn still running is wrap-up: the seal is what is in hand, in the info ink if it asks.
    it(`holds the seal in hand once the list is done and the session is not`, () => {
        const whole = { checklist: { done: 3, total: 3 } };
        expect(ring({ ...whole, status: `running` })).toEqual({ segments: 3, filled: 3, active: 0, asking: false, seal: `active` });
        expect(ring({ ...whole, status: `awaiting` })).toMatchObject({ seal: `active`, asking: true });
        expect(ring({ ...whole, status: `idle` })).toMatchObject({ segments: 3, filled: 3, seal: `closed` });
    });

    // A land spends no model and has no list left to move, and files in Finished from the press (laneOf).
    it(`counts a landing card as finished`, () => {
        expect(ring({ checklist: { done: 2, total: 2 }, status: `landing` })).toMatchObject({ segments: 2, filled: 2, seal: `closed` });
    });

    // A partly-done list on a finished card: the session ended, so the seal closes, and the open ticks say the list was
    // left short. Nothing is in hand on finished work, whatever the list was last marked.
    it(`seals a finished card whose list was left short, showing what was left`, () => {
        expect(ring({ checklist: { done: 2, total: 3, doing: 1 } })).toEqual({ segments: 3, filled: 2, active: 0, asking: false, seal: `closed` });
    });

    // The daemon promises done <= total and doing <= what is left; a frame that broke either would light more than exists.
    it(`cannot light more segments than the list has`, () => {
        expect(ring({ checklist: { done: 9, total: 3 } })).toMatchObject({ segments: 3, filled: 3 });
        expect(ring({ status: `running`, checklist: { done: 2, total: 3, doing: 4 } })).toMatchObject({ filled: 2, active: 1 });
    });
});

// A child agent's stop is its parent's news while the parent supervises; only what the owner alone can answer reaches
// the reader whatever the parent does.
describe("what a child agent asks of the reader", () => {
    const standing = (over: Partial<AgentStanding> = {}): AgentStanding => ({ status: `idle`, attention: none, ...over });

    it("names the asks only the owner can answer, and leaves a question to the parent", () => {
        expect(onlyOwnerCanAnswer(standing({ status: `awaiting`, attention: { ...none, permission: true } }))).toBe(true);
        expect(onlyOwnerCanAnswer(standing({ status: `awaiting`, attention: { ...none, plan: true } }))).toBe(true);
        expect(onlyOwnerCanAnswer(standing({ status: `awaiting` }))).toBe(true);
        expect(onlyOwnerCanAnswer(standing({ status: `conflict`, attention: { ...none, conflict: true }, conflictCauses: [`workspace`] }))).toBe(
            true,
        );
        expect(onlyOwnerCanAnswer(standing({ status: `awaiting`, attention: { ...none, question: true } }))).toBe(false);
        expect(onlyOwnerCanAnswer(standing({ status: `error`, failureCode: `rate_limit` }))).toBe(false);
    });

    it("hands a stop to the reader only once its parent stops supervising", () => {
        const spent = { ...standing({ status: `error`, failureCode: `rate_limit` }), updatedAt: 2_000 };
        expect(callsOwner(spent, { child: `attention`, parent: `active`, parentAt: 1_000 })).toBe(false);
        expect(callsOwner(spent, { child: `attention`, parent: `finished`, parentAt: 1_000 })).toBe(true);
        expect(callsOwner(spent, { child: `attention`, parent: `attention`, parentAt: 1_000 })).toBe(true);
    });

    // Every ending of a child's turn is reported to its parent, so a parent that ran or landed after the stop heard it,
    // and its own ending is the account the reader gets: an orchestrator that landed is done, not stuck.
    it("stops handing a turn's ending to the reader once the parent has moved past it", () => {
        const at = (over: Partial<AgentStanding>) => ({ ...standing(over), updatedAt: 1_000 });
        for (const ended of [
            at({ status: `error`, failureCode: `rate_limit` }),
            at({ status: `error` }),
            at({ status: `stopped` }),
            at({ status: `interrupted` }),
        ]) {
            expect(heardByParent(ended, 2_000)).toBe(true);
            expect(callsOwner(ended, { child: `attention`, parent: `finished`, parentAt: 2_000 })).toBe(false);
            // The same instant is no proof the parent was told.
            expect(heardByParent(ended, 1_000)).toBe(false);
        }
    });

    it("keeps calling for what no report settles, however far the parent has moved", () => {
        const at = (over: Partial<AgentStanding>) => ({ ...standing(over), updatedAt: 1_000 });
        const family = { child: `attention`, parent: `finished`, parentAt: 9_000 } as const;
        // A question still parked waits for an answer, and a refused or broken land leaves work stuck on the branch.
        expect(callsOwner(at({ status: `awaiting`, attention: { ...none, question: true } }), family)).toBe(true);
        expect(callsOwner(at({ status: `conflict`, attention: { ...none, conflict: true }, conflictCauses: [`diverged`] }), family)).toBe(true);
        expect(callsOwner(at({ status: `error`, landFailure: { reason: `fatal: refused`, at: 1_000 } }), family)).toBe(true);
        // What only the owner can answer, whatever the parent did.
        expect(callsOwner(at({ status: `awaiting`, attention: { ...none, permission: true } }), family)).toBe(true);
        // Not yet an ending anyone was told, and a pause booked to run again is not over.
        expect(heardByParent(at({ status: `stopping` }), 9_000)).toBe(false);
        expect(heardByParent(at({ status: `error`, failureCode: `rate_limit`, next: { kind: `rerun`, at: 1 } }), 9_000)).toBe(false);
    });

    // A fresh session is the person's review or test of the parent's work: nothing it does is reported to the parent, so
    // the parent neither supervises it while busy nor hears its stop by moving on.
    it("hands a fresh session's stop to the reader at once, whatever its parent is doing or has done", () => {
        const fresh = { ...standing({ status: `error`, fresh: { of: `p` } }), updatedAt: 1_000 };
        expect(callsOwner(fresh, { child: `attention`, parent: `active`, parentAt: 500 })).toBe(true);
        expect(heardByParent(fresh, 9_000)).toBe(false);
        expect(callsOwner(fresh, { child: `attention`, parent: `finished`, parentAt: 9_000 })).toBe(true);
        // Running or settled, it asks nothing.
        expect(callsOwner({ ...fresh, status: `running` }, { child: `active`, parent: `active`, parentAt: 500 })).toBe(false);
    });

    // A review an orchestrator opened with `freshOf` reports to that orchestrator, which supervises it like any child.
    it("weighs an agent-opened fresh session's stop like any child's: its supervisor's while busy, heard once it moved", () => {
        const review = { ...standing({ status: `stopped`, fresh: { of: `p`, by: `o` } }), updatedAt: 1_000 };
        expect(callsOwner(review, { child: `attention`, parent: `active`, parentAt: 500 })).toBe(false);
        expect(heardByParent(review, 9_000)).toBe(true);
        expect(callsOwner(review, { child: `attention`, parent: `finished`, parentAt: 9_000 })).toBe(false);
        expect(callsOwner(review, { child: `attention`, parent: `finished`, parentAt: 500 })).toBe(true);
    });
});

// The rail badge names the Attention lane as the board draws it, children folded under their parents.
describe("attentionCards", () => {
    const agent = (id: string, over: Partial<AgentStanding> & { startedBy?: string; unsent?: boolean; updatedAt?: number } = {}) => ({
        id,
        status: `landed` as AgentStatus,
        attention: none,
        updatedAt: 0,
        ...over,
    });
    const child = (id: string, parent: string, over: Partial<AgentStanding> & { unsent?: boolean; updatedAt?: number } = {}) =>
        agent(id, { startedBy: `agent:${parent}`, ...over });
    const spent = { status: `error`, failureCode: `rate_limit` } as const;

    it("counts nothing for children stopped under a parent still at work, however many", () => {
        const fleet = [agent(`p`, { status: `running` }), ...Array.from({ length: 15 }, (_unused, index) => child(`c${index}`, `p`, spent))];
        expect(attentionCards(fleet)).toBe(0);
    });

    it("counts a family once however many of its children ask what only the reader can give", () => {
        const fleet = [
            agent(`p`, { status: `running` }),
            child(`a`, `p`, { status: `awaiting`, attention: { ...none, permission: true } }),
            child(`b`, `p`, { status: `awaiting`, attention: { ...none, plan: true } }),
            child(`g`, `a`, { status: `awaiting`, attention: { ...none, capability: true } }),
        ];
        expect(attentionCards(fleet)).toBe(1);
    });

    it("counts a stopped parent's stuck children as its one card, and not again for its own stop", () => {
        expect(attentionCards([agent(`p`, spent), child(`a`, `p`, spent), child(`b`, `p`, { status: `stopped` })])).toBe(1);
        expect(attentionCards([agent(`p`), child(`a`, `p`, spent)])).toBe(1);
    });

    it("counts nothing for a finished parent that moved past its children's stops: it heard them, and landed anyway", () => {
        const landed = agent(`p`, { updatedAt: 9_000 });
        expect(
            attentionCards([landed, child(`a`, `p`, { ...spent, updatedAt: 1_000 }), child(`b`, `p`, { status: `error`, updatedAt: 1_000 })]),
        ).toBe(0);
        // A stop after the parent's last move is news nobody has had.
        expect(attentionCards([landed, child(`late`, `p`, { ...spent, updatedAt: 9_500 })])).toBe(1);
    });

    it("counts a child as a card of its own when its parent is not here, or its composer holds words", () => {
        expect(attentionCards([child(`orphan`, `gone`, spent), agent(`else`, { status: `awaiting` }), agent(`done`)])).toBe(2);
        expect(attentionCards([agent(`p`, { status: `running` }), child(`words`, `p`, { ...spent, unsent: true })])).toBe(1);
    });

    // What the daemon counts for the status bar: a fresh session that stopped, with the person's words back in its
    // composer, calls through the card of the work it was opened on, even while that work's agent is still running.
    it("counts a stopped fresh session on its origin's card, words in its composer or not", () => {
        const fresh = { status: `error`, fresh: { of: `p` }, unsent: true } as const;
        const fleet = [agent(`p`, { status: `running` }), child(`review`, `p`, fresh)];
        expect(attentionCalls(fleet)).toEqual([{ id: `review`, card: `p` }]);
        expect(attentionCards(fleet)).toBe(1);
    });
    // An orchestrator cancelled a review it opened on its finished child's work and is still at work: its news, not the
    // reader's, though the origin the review rides under finished before the review even started.
    it("counts nothing for an agent-opened review stopped under an orchestrator still at work", () => {
        const fleet = [
            agent(`o`, { status: `running` }),
            child(`p`, `o`, { updatedAt: 1_000 }),
            child(`review`, `p`, { status: `stopped`, fresh: { of: `p`, by: `o` }, updatedAt: 2_000 }),
        ];
        expect(attentionCalls(fleet)).toEqual([]);
        // The same review a person opened is theirs to look at.
        expect(attentionCards([...fleet.slice(0, 2), child(`review`, `p`, { status: `stopped`, fresh: { of: `p` }, updatedAt: 2_000 })])).toBe(1);
    });
    // The browser tab rings for a new caller, so it reads the callers the count folds away: a second child asking
    // under a family already in Attention moves no count but is news.
    it("names every caller with the card it rides, which the count folds to one", () => {
        const fleet = [
            agent(`p`, { status: `running` }),
            child(`a`, `p`, { status: `awaiting`, attention: { ...none, permission: true } }),
            child(`g`, `a`, { status: `awaiting`, attention: { ...none, capability: true } }),
            child(`quiet`, `p`, spent),
            agent(`solo`, { status: `awaiting` }),
        ];
        expect(attentionCalls(fleet)).toEqual([
            { id: `a`, card: `p` },
            { id: `g`, card: `p` },
            { id: `solo`, card: `solo` },
        ]);
        expect(attentionCards(fleet)).toBe(2);
    });
});

// A land git refused is its own ending: the card says it could not land, in plain words, and never reads as finished.
describe("a land that broke", () => {
    const broke = (reason: string, code?: string): AgentStanding => ({ status: `ready`, attention: none, landFailure: { reason, at: 1, ...(code === undefined ? {} : { code }) } });

    // The sandbox keeps a broken land on the card until one goes through: the next turn clears the turn's failure, and the
    // card used to go back to Finished with a check mark while the work stayed stuck.
    it("stands on a card whose turn since ended cleanly, in plain words, until a turn or land is under way", () => {
        const lost = broke(`This agent's copy of the workspace lost its link`, `unlinked`);
        expect(landFailure(lost)).toBe(`this agent's copy lost its link to your workspace's history`);
        expect(attentionReason(lost)).toBe(`Couldn't land`);
        expect(laneOf(lost)).toBe(`attention`);
        expect(laneOf({ ...lost, status: `landed` })).toBe(`attention`);
        // A turn or a land under way ends in a land of its own: nothing to say until it does.
        expect(landFailure({ ...lost, status: `running` })).toBeUndefined();
        expect(laneOf({ ...lost, status: `running` })).toBe(`active`);
        expect(landFailure({ ...lost, status: `landing` })).toBeUndefined();
        expect(laneOf({ ...lost, status: `landing` })).toBe(`finished`);
        expect(standingFrom(lost).landFailure).toEqual(lost.landFailure);
    });

    // The card used to quote git's last line ("corrupt patch at line 7"), which is no instruction to anybody.
    it("never says git's own words, and says the sandbox's as they came", () => {
        const refused = `git refused to carry its work into your files`;
        expect(landFailure(broke(CORRUPT_PATCH, `git_refused`))).toBe(refused);
        // A sandbox from before the code sends the words alone.
        expect([CORRUPT_PATCH, PATCH_CLASH, MISSING_PATCH, BAD_OBJECT].map((words) => landFailure(broke(words)))).toEqual([refused, refused, refused, refused]);
        expect(cardFailure(broke(CORRUPT_PATCH, `git_refused`))?.gist).toBe(`Git refused to carry its work into your files`);
        const moved = "The workspace is on `side`, not `main`: this work waits until it is back on `main`.";
        expect(landFailure(broke(moved, `off_main_line`))).toBe(moved);
        expect(landFailure(broke(`ENOSPC: no space left on device`))).toBe(`ENOSPC: no space left on device`);
    });

    it("leaves a turn's own failure to read as one, a git the turn died on without quoting it", () => {
        const died = { status: `error`, attention: none } as const;
        expect(landFailure({ ...died, failure: `The model is overloaded.` })).toBeUndefined();
        expect(attentionReason({ ...died, failure: `The model is overloaded.` })).toBe(`Error`);
        expect(landFailure({ ...died, failure: BAD_OBJECT })).toBeUndefined();
        expect(cardFailure({ ...died, failure: BAD_OBJECT })?.gist).toBe(`The agent stopped on an error this app does not recognize`);
    });
});

// The drill-in goes where its label says: an ask answered on its card leads to the chat, never the review page.
describe("drillTarget", () => {
    it("sends every ask answered in the chat, and a spent allowance, to the chat", () => {
        for (const park of [`plan`, `question`, `permission`, `capability`, `credential`, `need`] as const) {
            expect(drillTarget({ status: `awaiting`, attention: { ...none, [park]: true } })).toBe(`chat`);
        }
        expect(drillTarget({ status: `awaiting`, attention: none })).toBe(`chat`);
        expect(drillTarget({ status: `error`, attention: none, failureCode: `rate_limit` })).toBe(`chat`);
    });

    // The review page draws the diff and the land's reports, never an error or where a turn stopped (2026-11-04).
    it("sends an error and a stop to the chat, whose transcript is the report", () => {
        expect(drillTarget({ status: `error`, attention: none })).toBe(`chat`);
        expect(drillTarget({ status: `stopped`, attention: none })).toBe(`chat`);
        expect(drillTarget({ status: `interrupted`, attention: none })).toBe(`chat`);
    });

    it("keeps a refused land and a finished diff on the review page", () => {
        expect(drillTarget({ status: `conflict`, attention: { ...none, conflict: true } })).toBe(`review`);
        expect(drillTarget({ status: `error`, attention: none, landFailure: { reason: CORRUPT_PATCH, code: `git_refused`, at: 1 } })).toBe(`review`);
        expect(drillTarget({ status: `landed`, attention: none })).toBe(`review`);
    });

    it("offers the review page only with something on it, under one name", () => {
        const branch = { branch: `agent/x` };
        expect(changesToRead({ status: `ready`, attention: none, ...branch, diff: { files: 2 } })).toBe(true);
        expect(changesToRead({ status: `conflict`, attention: { ...none, conflict: true }, ...branch })).toBe(true);
        // Finished having written nothing: no "Details" to a page that only says so.
        expect(reviewAction({ status: `landed`, attention: none, ...branch, diff: { files: 0 } })).toBeUndefined();
        expect(changesToRead({ status: `landed`, attention: none, ...branch, diff: { files: 0 } })).toBe(false);
        expect(changesToRead({ status: `error`, attention: none, ...branch })).toBe(false);
        expect(changesToRead({ status: `landed`, attention: none, diff: { files: 2 } })).toBe(false);
        // A working turn's diff is the last land's, not what it is writing now, which the page streams.
        expect(changesToRead({ status: `running`, attention: none, ...branch, diff: { files: 0 } })).toBe(true);
        expect(changesToRead({ status: `running`, attention: none })).toBe(false);
    });

    it("agrees with the label: an Approve leads to the chat", () => {
        const asking = { status: `awaiting` as const, attention: { ...none, permission: true }, branch: `agent/x` };
        expect([reviewAction(asking), drillTarget(asking)]).toEqual([`Approve`, `chat`]);
        // A bare park on a browser or terminal hand-off: named for the chat it opens, not "Review".
        const parked = { status: `awaiting` as const, attention: none, branch: `agent/x` };
        expect([reviewAction(parked), drillTarget(parked)]).toEqual([`Open chat`, `chat`]);
    });
});

describe("landedAway", () => {
    it("says the files may have been taken out on purpose, by the reader or another agent", () => {
        const away = landedAway({ landedPresence: { landed: 4, present: 0 } });
        expect(away?.offerReland).toBe(true);
        expect(away?.tip).toEqual({
            title: `Removed after it landed`,
            rows: [{ label: `In workspace`, value: `0/4` }],
            note: `Still on its branch. Taken out after it landed, by you or by another agent tidying up. Put them back only if you want them.`,
        });
        expect(landedAway({ landedPresence: { landed: 4, present: 1 } })?.tip.note).toBe(
            `Rest on its branch. Taken out after it landed, by you or by another agent tidying up. Put them back only if you want them.`,
        );
    });
});

// Who took it out, when the sandbox could tell: an agent's own tidying offers no Land again, a person's does.
describe("landedAway, named", () => {
    const took = (removedBy: NonNullable<Parameters<typeof landedAway>[0]["landedPresence"]>["removedBy"], present = 0) =>
        landedAway({ landedPresence: { landed: 4, present, removedBy } }, `me@example.com`);

    it("names the agent that took them out, and offers nothing to put them back", () => {
        const away = took({ kind: `agent`, id: `orch`, title: `Orchestrator` });
        expect(away?.text).toBe(`Removed by Orchestrator`);
        expect(away?.offerReland).toBe(false);
        expect(away?.tip.note).toBe(`Still on its branch. Orchestrator took them out after it landed, so this card doesn't offer to put them back.`);
        expect(took({ kind: `agent`, id: `gone` })?.text).toBe(`Removed by another agent`);
        expect(took({ kind: `agent`, id: `orch`, title: `Orchestrator` }, 1)).toMatchObject({ text: `3 of 4 files removed`, offerReland: false });
    });

    it("names the reader as you, another person by name, and an unnamed discard by where it happened; each offers Land again", () => {
        expect(took({ kind: `person`, email: `me@example.com` })).toMatchObject({ text: `Removed by you`, offerReland: true });
        expect(took({ kind: `person`, email: `me@example.com` })?.tip.note).toBe(`Still on its branch. You took them out after it landed.`);
        expect(took({ kind: `person`, email: `ana@example.com`, name: `Ana` })).toMatchObject({ text: `Removed by Ana`, offerReland: true });
        expect(took({ kind: `person` })).toMatchObject({ text: `Removed`, offerReland: true });
        expect(took({ kind: `person` })?.tip.note).toBe(`Still on its branch. Thrown away in the Changes panel after it landed.`);
    });
});

// What a land did in the folder on the owner's computer: a line for each outcome, warm only where the owner has
// something to look at or to do.
describe("landedDelivery", () => {
    const base = { at: 1, project: `my-app`, folder: `~/code/my-app`, applied: 0, conflicts: [] };

    it("says nothing for a land that was not delivered anywhere", () => {
        expect(landedDelivery({})).toBeUndefined();
    });

    it("names the folder it was delivered to, quietly, with the restore point in the hover", () => {
        const line = landedDelivery({ delivery: { ...base, state: `delivered`, applied: 3, point: `20261005-1` } });
        expect(line).toMatchObject({ text: `Delivered to ~/code/my-app`, icon: `folder`, warm: false });
        expect(line?.tip).toEqual({ title: `Delivered`, rows: [{ label: `Files written`, value: 3 }], note: `Undo point 20261005-1` });
    });

    it("counts the files it kept out because the owner edited them too, and names each in the hover", () => {
        const one = landedDelivery({ delivery: { ...base, state: `partial`, conflicts: [{ path: `src/app.ts`, reason: `edited` }] } });
        expect(one).toMatchObject({ text: `1 file kept out of ~/code/my-app: you edited it too`, icon: `file-edit`, warm: true });
        const two = landedDelivery({
            delivery: {
                ...base,
                state: `partial`,
                conflicts: [
                    { path: `src/app.ts`, reason: `edited` },
                    { path: `README.md`, reason: `edited` },
                ],
            },
        });
        expect(two?.text).toBe(`2 files kept out of ~/code/my-app: you edited them too`);
        expect(two?.tip?.rows).toEqual([
            { label: `src/app.ts`, value: `you edited it` },
            { label: `README.md`, value: `you edited it` },
        ]);
    });

    it("does not blame the owner's edits for a path kept out for another reason", () => {
        const line = landedDelivery({ delivery: { ...base, state: `partial`, conflicts: [{ path: `current`, reason: `link` }] } });
        expect(line?.text).toBe(`1 file kept out of ~/code/my-app`);
        expect(line?.tip?.rows).toEqual([{ label: `current`, value: `a link` }]);
    });

    it("counts the paths past the ones the hover names", () => {
        const conflicts = Array.from({ length: 8 }, (_, index) => ({ path: `f${index}.ts`, reason: `edited` as const }));
        const line = landedDelivery({ delivery: { ...base, state: `partial`, conflicts } });
        expect(line?.tip?.rows).toHaveLength(6);
        expect(line?.tip?.note).toBe(`and 2 more`);
    });

    it("says it waits for the computer, refused in the machine's words, and sends a large one to Bring back", () => {
        expect(landedDelivery({ delivery: { ...base, state: `waiting`, reason: `ada-laptop is not connected.` } })).toMatchObject({
            text: `Waiting for your computer to deliver to ~/code/my-app`,
            warm: false,
        });
        expect(landedDelivery({ delivery: { ...base, state: `waiting`, folder: undefined } })?.text).toBe(
            `Waiting for your computer to deliver to your folder`,
        );
        expect(landedDelivery({ delivery: { ...base, state: `failed`, reason: `That folder does not take deliveries.` } })).toMatchObject({
            text: `Couldn't deliver to your folder: That folder does not take deliveries.`,
            warm: true,
        });
        expect(landedDelivery({ delivery: { ...base, state: `too-large` } })?.text).toBe(
            `Too large to deliver by itself: press "Bring back changes" in the folder's window`,
        );
    });
});

// A message held because the sandbox ran short of memory reached the board as a red "Error" with the daemon's English
// sentence, and was rage-clicked: it is a hold waiting on "send anyway", in Attention, worded and tinted as held.
describe("a message held for low memory", () => {
    const held: AgentStanding = {
        status: `error`,
        attention: none,
        failureCode: `sandbox-memory-low`,
        failure: `Sandbox memory is low: 4.9 GiB resident`,
    };

    it("reads as held, not as an error, and still asks the reader in Attention", () => {
        expect(memoryHeld(held)).toBe(true);
        expect(attentionReason(held)).toBe(`Held`);
        expect(agentStandingMeta(held)).toEqual({ icon: `pause`, label: `Held: sandbox memory is low`, class: `text-warning` });
        expect(reviewAction({ ...held, branch: `agent/x` })).toBe(`Open chat`);
        // ...and the label's promise is kept: "send anyway" is in the chat, which the review page does not draw.
        expect(drillTarget(held)).toBe(`chat`);
        expect(laneOf(held)).toBe(`attention`);
    });

    it("leaves every other error, and a card that is not an error, as it was", () => {
        const broken: AgentStanding = { status: `error`, attention: none, failureCode: `harness-crash` };
        expect(memoryHeld(broken)).toBe(false);
        expect(attentionReason(broken)).toBe(`Error`);
        expect(agentStandingMeta(broken)).toEqual(agentStatusMeta(`error`));
        expect(memoryHeld({ status: `idle`, failureCode: `sandbox-memory-low` })).toBe(false);
    });

    // The limit's twin, and the same rule for the lane: a hold the sandbox sends by itself once memory frees up says so
    // in its corner and stands in Active, rather than "sends when memory frees" over a card waiting in Attention for a
    // press nobody owed (2026-10-08, 10-19).
    it("says in its corner that the words go by themselves, and leaves attention for active while they do", () => {
        const sending: AgentStanding = { ...held, next: { kind: `room` } };
        expect(selfStart(sending, NOW)).toEqual({ kind: `room`, text: `sends when memory frees` });
        expect(laneOf(sending)).toBe(`active`);
        expect(attentionReason(sending)).toBeUndefined();
        // Left for a press: the sandbox derives no `next`, and the card is the reader's.
        expect(selfStart(held, NOW)).toBeUndefined();
        expect(laneOf(held)).toBe(`attention`);
        expect(attentionReason(held)).toBe(`Held`);
    });
});

// EVERY FAILURE USED TO READ "ERROR". The daemon codes what it can classify, and the corner names that kind, so an
// organization switching Claude Code off, a provider that would not answer and a crash no longer wear one word.
describe("a failure the daemon classified", () => {
    const failed = (failureCode: string | undefined, failure = `Something went wrong.`): AgentStanding => {
        const standing: AgentStanding = { status: `error`, attention: none, failure };
        return failureCode === undefined ? standing : { ...standing, failureCode };
    };
    const REFUSAL = `Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access`;

    it("names the kind in the corner, and leaves an unclassified one the plain word it was", () => {
        expect(attentionReason(failed(`claude-not-entitled`, REFUSAL))).toBe(`No access`);
        expect(attentionReason(failed(`account-not-entitled`))).toBe(`No access`);
        expect(attentionReason(failed(`claude-reauth`))).toBe(`Signed out`);
        expect(attentionReason(failed(`provider-outage`))).toBe(`Provider down`);
        expect(attentionReason(failed(`model-unavailable`))).toBe(`Model unavailable`);
        expect(attentionReason(failed(`context-window-too-small`))).toBe(`Context full`);
        expect(attentionReason(failed(`engine-version-floor`))).toBe(`Update needed`);
        expect(attentionReason(failed(`safeguard-flagged`))).toBe(`Flagged`);
        expect(attentionReason(failed(`turn-cap`))).toBe(`Cut short`);
        expect(attentionReason(failed(`harness-crash`))).toBe(`Error`);
        expect(attentionReason(failed(undefined))).toBe(`Error`);
        // Only an error's code names it: a refused start says it did not start, whatever refused it.
        expect(attentionReason({ status: `failed`, attention: none, failureCode: `claude-not-entitled` })).toBe(`Didn't start`);
    });

    // An ask outranks the failure it rides on, as it outranks every ending: the ask is what the card's presses answer.
    it("gives the corner to an ask over the failure", () => {
        expect(attentionReason({ ...failed(`provider-outage`), attention: { ...none, question: true } })).toBe(`Question`);
    });

    // The way on for a refusal is a choice the conversation offers (another account or model, sending again): the chat,
    // as for a spent allowance. A turn cut short is a report of how far it got, and an unclassified error the transcript's:
    // both read in the chat too.
    it("leads to where the way on is", () => {
        const branch = { branch: `agent/x` };
        expect(reviewAction({ ...failed(`claude-not-entitled`), ...branch })).toBe(`Open chat`);
        expect(drillTarget(failed(`claude-not-entitled`))).toBe(`chat`);
        expect(drillTarget(failed(`provider-outage`))).toBe(`chat`);
        expect(reviewAction({ ...failed(`turn-cap`), ...branch })).toBe(`Where it stopped`);
        expect(drillTarget(failed(`turn-cap`))).toBe(`chat`);
        expect(reviewAction({ ...failed(undefined), ...branch })).toBe(`View error`);
        expect(drillTarget(failed(undefined))).toBe(`chat`);
    });

    // One line at rest, the words whole in the hover, which the corner's chip opens too. The line is the chat's for the
    // same failure (failureView): never the provider's words, which only the hover quotes (2026-10-20: the card still led
    // with their first sentence after the chat had stopped doing so).
    it("says the chat's line for the failure on the card and the provider's words whole in the hover the chip shares", () => {
        const refused = failed(`claude-not-entitled`, REFUSAL);
        expect(cardFailure(refused)).toEqual({
            title: `No access`,
            gist: `The provider refused this account: its plan or organization does not allow it`,
            tone: `warning`,
            tip: { title: `No access`, tone: `warning`, quote: REFUSAL },
        });
        // The sandbox's own sentence is the line, as it is in the chat.
        const own = `The protected execution-domain policy could not be read, so nothing ran.`;
        expect(cardFailure({ ...failed(`agent-domain-refused`, own), failureOwn: true })?.gist).toBe(own.replace(/\.$/u, ``));
        // An ending recorded before authorship was kept reads as the provider's: its kind's line, the words in the hover.
        expect(cardFailure(failed(`agent-domain-refused`, own))?.gist).toBe(`The sandbox held this turn back`);
        // Nothing coded: the chat's unclassified line, never the raw words.
        expect(cardFailure(failed(undefined, `API Error: 500 {"type":"error"}`))?.gist).toBe(`The agent stopped on an error this app does not recognize`);
        expect(standingChip({ ...refused, unread: false })?.hint).toEqual(cardFailure(refused)?.tip);
        // A crash is a fault, and says so in its glyph's ink.
        expect(cardFailure(failed(undefined, `Claude Code process exited with code 143`))).toMatchObject({ title: `Error`, tone: `danger` });
        // Nothing failed on a spent allowance or a memory hold: the corner and the clock say all there is.
        expect(cardFailure(failed(`rate_limit`, `Claude usage limit reached.`))).toBeUndefined();
        expect(cardFailure(failed(`sandbox-memory-low`, `Sandbox memory is low.`))).toBeUndefined();
        expect(cardFailure({ status: `idle`, attention: none })).toBeUndefined();
    });

    it("keeps a chip that names something else from opening the failure", () => {
        const asked = { ...failed(`provider-outage`), attention: { ...none, question: true }, unread: false };
        expect(standingChip(asked)?.hint).toBeUndefined();
    });

    // A refusal for access the conversation has moved past is answered: the line says where it went, the hover what it
    // moved past (2026-10-28). Still on the refused account, or on one that cannot serve either, the refusal stands.
    it("says where a refused conversation moved once it runs on an account that can serve", () => {
        const work = { id: `work`, label: `Work`, connectedAt: 1, seatRefusal: REFUSAL };
        const home = { id: `home`, label: `radarsu@gmail.com`, connectedAt: 2 };
        const refused = { ...failed(`claude-not-entitled`, REFUSAL), provider: `claude` as const };
        const line = (agent: Parameters<typeof cardLine>[0] & { account: string }, accounts: Parameters<typeof cardServingAccount>[2]) =>
            cardLine(agent, cardServingAccount(agent.provider, agent.account, accounts));
        expect(line({ ...refused, account: `home` }, [work, home])).toEqual({
            gist: `Moved to radarsu@gmail.com`,
            tip: { title: `No access`, quote: REFUSAL },
            icon: `arrow-right`,
            ink: `text-subtle`,
            moved: true,
        });
        expect(line({ ...refused, account: `work` }, [work, home])).toMatchObject({ gist: cardFailure(refused)?.gist, icon: `exclamation-triangle`, ink: `text-warning` });
        expect(line({ ...refused, account: `home` }, [work, { ...home, seatRefusal: REFUSAL }])?.moved).toBeUndefined();
        // Only a refusal for access is answered by a move: a crash on another account is still a crash.
        const crashed = { ...failed(undefined, `Claude Code process exited with code 143`), provider: `claude` as const, account: `home` };
        expect(line(crashed, [work, home])).toMatchObject({ icon: `exclamation-circle`, ink: `text-danger` });
    });
});

// Messages booked to go by themselves (a time, or another agent's land): the conversation starts again with nobody
// pressing anything, so it is not finished, and its corner says when it goes. Read off the card's `next` alone, which
// the sandbox derives from each message's own booking (conversation-next.ts): never from the queue a surface reads.
describe("a conversation with messages booked for later", () => {
    const at = NOW + 3 * 60 * 60 * 1000;
    const timed: AgentStanding = { status: `idle`, attention: none, next: { kind: `send`, at, count: 1 } };
    const waiting: AgentStanding = { status: `ready`, attention: none, next: { kind: `land`, after: `brave-otter`, count: 1 } };

    it("is Active, not Finished, whatever its last turn left; a call on the reader still outranks it", () => {
        expect(goesBySelf(timed)).toBe(true);
        expect(laneOf(timed)).toBe(`active`);
        expect(laneOf(waiting)).toBe(`active`);
        expect(laneOf({ ...timed, status: `awaiting` })).toBe(`attention`);
        // Nothing carrying it on: a held queue is a person's to lift, never a schedule.
        expect(laneOf({ status: `idle`, attention: none })).toBe(`finished`);
    });

    // The person's booking is their answer to a turn that ended badly (an expired account, a stop, a crash): the next move
    // is the sandbox's, at the booking, so the card leaves Attention as a booked resend after a spent allowance does. Only
    // the ending is answered: an ask still calls the reader, and an ending still unwinding stays where it rests.
    it("leaves Attention once something is booked after a dead end, and says Scheduled rather than Error", () => {
        const failed: AgentStanding = { ...timed, status: `error`, failureCode: `claude-not-entitled`, failure: `Your organization has disabled Claude` };
        expect(blocked(failed)).toBe(false);
        expect(laneOf(failed)).toBe(`active`);
        expect(attentionReason(failed)).toBeUndefined();
        expect(standingChip({ ...failed, unread: false })?.label).toBe(`Scheduled`);
        expect(unfinishedMark(failed)?.label).toBe(`Scheduled`);
        expect(laneOf({ ...timed, status: `stopped` })).toBe(`active`);
        expect(laneOf({ ...timed, status: `interrupted` })).toBe(`active`);
        // Nothing carrying it on, the same card is the reader's.
        expect(laneOf({ ...failed, next: undefined })).toBe(`attention`);
        // Words held for memory, re-timed to go later: answered, and the corner stops saying held.
        const memory: AgentStanding = { status: `error`, attention: none, failureCode: `sandbox-memory-low`, next: { kind: `send`, at, count: 1 } };
        expect(laneOf(memory)).toBe(`active`);
        expect(attentionReason(memory)).toBeUndefined();
        // An ask outranks the booking, and so does an ending still unwinding, which keeps its own word.
        expect(laneOf({ ...failed, attention: { ...none, question: true } })).toBe(`attention`);
        expect(laneOf({ ...timed, status: `stopping` })).toBe(`attention`);
        expect(attentionReason({ ...timed, status: `stopping` })).toBe(`Stopping`);
        expect(laneOf({ ...failed, landFailure: { reason: `git refused`, at: NOW } })).toBe(`attention`);
    });

    // One word in the corner, which the title shares a row with; when it goes is that word's hover.
    it("says Scheduled in its corner, and when it goes on hover, ahead of news and behind a call", () => {
        const titleOf = (id: string): string | undefined => (id === `brave-otter` ? `Fix the login bug` : undefined);
        expect(standingChip({ ...timed, unread: true }, titleOf)).toEqual({
            label: `Scheduled`,
            variant: `neutral`,
            loud: false,
            icon: `clock`,
            hint: { title: `Scheduled`, rows: [{ label: `Sends`, value: formatWhen(at) }] },
        });
        expect(standingChip({ ...waiting, unread: false }, titleOf)?.hint).toEqual({
            title: `Scheduled`,
            rows: [{ label: `Sends`, value: `After Fix the login bug lands` }],
        });
        expect(standingChip({ ...waiting, unread: false })?.hint?.rows?.[0]?.value).toBe(`After another agent lands`);
        expect(standingChip({ ...waiting, status: `conflict`, unread: false }, titleOf)?.label).toBe(attentionReason({ ...waiting, status: `conflict` }));
    });

    // The date's corner says when it goes, in the words and the countdown a spent allowance's resend uses ("resends
    // 02:00"): one corner, one grammar, for everything that goes by itself.
    it("says in the card's corner when it goes, as a resend says it, and how many wait", () => {
        const titleOf = (id: string): string | undefined => (id === `brave-otter` ? `Fix the login bug in the settings page` : undefined);
        expect(selfStart(timed, NOW)).toMatchObject({ kind: `send`, count: 1, clock: { at, wait: false } });
        expect(selfStart(timed, NOW)?.text).toMatch(/^sends (?:\S.* )?\d{2}:\d{2}$/u);
        expect(selfStart(timed, at - 12 * 60 * 1000)?.text).toBe(`sends in 12m`);
        // The instant was chosen, not guessed: the hour booked a few seconds ago reads as the hour, not "61m".
        expect(selfStart(timed, at - 60 * 60 * 1000 - 8_000)?.text).toBe(`sends in 60m`);
        expect(selfStart(timed, at - 5_000)?.text).toBe(`sends in 1m`);
        // Past its instant the sandbox's deadline is due: said so, never the date it was last active.
        expect(selfStart(timed, at + 1_000)).toEqual({ kind: `send`, count: 1, text: `sends in a moment` });
        // Waiting on a land names the agent, clipped to the corner; the hover carries the whole title.
        expect(selfStart(waiting, NOW, { titleOf })).toEqual({
            kind: `send`,
            count: 1,
            after: `Fix the login bug in the settings page`,
            text: `sends after Fix the login bug in th… lands`,
        });
        expect(selfStart(waiting, NOW)?.text).toBe(`sends after another agent lands`);
        expect(selfStart({ ...timed, next: { kind: `send`, at, count: 2 } }, NOW)).toMatchObject({ count: 2, clock: { at } });
        // Its clock ticks only while it counts to an instant.
        expect(selfStartTicks(timed, NOW)).toBe(true);
        expect(selfStartTicks(waiting, NOW)).toBe(false);
        expect(selfStartTicks({ status: `error`, attention: none, ...OPEN, next: { kind: `rerun`, at } }, NOW)).toBe(true);
        expect(selfStart({ status: `idle`, attention: none }, NOW)).toBeUndefined();
    });

    // A standing that outlives its card (a tab, a summons to another window) carries the one reading the lane takes.
    it("keeps what carries it on, and only that, on a standing that outlives its card", () => {
        expect(standingFrom(timed).next).toEqual({ kind: `send`, at, count: 1 });
        expect(laneOf(standingFrom(waiting))).toBe(`active`);
        expect(standingFrom({ status: `idle`, attention: none })).not.toHaveProperty(`next`);
    });
});

describe(`what the agent is doing, in the reader's words`, () => {
    const activity = { tool: `Bash`, target: `cd /work && rg -n "size=" src` };
    afterEach(() => adoptSandboxMode(`hands-on`));

    it(`names the tool and what it reached for, for a developer`, () => {
        expect(currentAction(activity)).toBe(`Bash cd /work && rg -n "size=" src`);
        expect(activityLine({ activity })).toBe(`Bash`);
    });

    it(`says the act, and never the tool or the shell line, for a maker`, () => {
        adoptSandboxMode(`hands-off`);
        expect(currentAction(activity)).toBe(`Looking through the project`);
        expect(activityLine({ activity })).toBe(`Running a task`);
        expect(currentAction({ tool: `Read`, target: `/work/a/main.ts` })).toBe(`Reading main.ts`);
        // Its own list item is already prose.
        expect(currentAction({ todo: `Fix the badge` })).toBe(`Fix the badge`);
    });
});

// Internal process names and OS limits cannot tell a person how to recover their finished work.
it(`localizes land infrastructure failures and offers retry only for a stopped Git process or damaged storage`, () => {
    const stopped: AgentStanding = { status: `error`, attention: none, landFailure: { reason: `the forker exited`, code: `forker_exited`, at: 1 } };
    expect(landFailure(stopped)).toBe(`The workspace's Git process stopped. Retry to land this agent's work.`);
    expect(retryLand(stopped)).toBe(true);
    expect(landFailure({ ...stopped, status: `landing` })).toBeUndefined();
    expect(retryLand({ ...stopped, status: `landing` })).toBe(false);
    const large = { ...stopped, landFailure: { reason: `spawn E2BIG`, code: `too_many_paths`, at: 1 } };
    expect(landFailure(large)).toBe(`This change includes too many file paths to land at once. Reduce the overlap in your workspace, then land again.`);
    expect(retryLand(large)).toBe(false);
    expect(landFailure({ ...stopped, landFailure: { reason: `stdout maxBuffer length exceeded`, code: `output_limit`, at: 1 } })).toBe(`Git returned more information than the workspace could handle. Reduce the size of this change, then land again.`);
    // The land on 10-31 06:00 quoted three lines of inflate errors; the code says what it means, and land again is offered.
    const corrupt = {
        ...stopped,
        landFailure: { reason: `Command failed: git diff\nerror: inflate: data stream error (unknown compression method)\nfatal: loose object ff5612cb (stored in /history/gits/root/objects/ff/5612cb) is corrupt`, code: `repo_corrupt`, at: 1 },
    };
    expect(landFailure(corrupt)).toBe(`Git's own storage for this repository was damaged, most likely by an unclean stop. The sandbox is checking and repairing it now; land again in a minute, and if a card on the Sandbox overview says objects were lost, read it first.`);
    expect(retryLand(corrupt)).toBe(true);
    expect(workspaceOverlap(12_621)).toBe(`12,621 files in your workspace overlap this agent's work. Commit or discard them, then land again.`);
    expect(workspaceOverlap(3_000)).toBeUndefined();
});
