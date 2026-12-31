import type { AgentJob, AgentStatus, AgentWatch } from "@intentic/sandbox-contract/schemas/agents";
import { adoptSandboxMode } from "../../../../app/useAudience";
import { attentionReason, changesToRead, drillTarget, landFailure, parkVerb, retryLand, verbNamesReason } from "../../../../models/agent-status/agentStatus-attention";
import { cardFailure, cardLine, standingChip } from "../../../../models/agent-status/agentStatus-chips";
import { unfinishedMark } from "../../../../models/changes/unfinishedMark";
import { cardServingAccount } from "../../board/cards/cardServingAccount";
import { laneOf, type RimAgent, tileRim } from "../../../../models/agent-status/agentStatus-lanes";
import { activityLine, agentStandingMeta, currentAction, keptSeparate } from "../../../../models/agent-status/agentStatus-meta";
import { type AgentStanding, type ClientAgentStatus, conflictIsYours, standingFrom, turnInFlight, unregistered } from "../../../../models/agent-status/agentStatus-standing";
import { limitCountdown, promptLine, selfStart, selfStartTicks, watchLine } from "../../../../models/agent-status/agentStatus-clock";
import { landedAway, landedDelivery } from "../agentStatus-land";

const none = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
const NOW = 1_700_000_000_000;
const MIN = 60_000;
const watch = (over: Partial<AgentWatch> = {}): AgentWatch => ({ id: `watch-1`, note: `CI run 316`, intervalSeconds: 60, deadlineAt: NOW + 42 * MIN, ...over });
const card = (status: AgentStanding["status"], over: Partial<AgentStanding> = {}): AgentStanding => ({ status, attention: none, ...over });
const parked = (flag: string, status: AgentStanding["status"] = `awaiting`): AgentStanding => card(status, { attention: { ...none, [flag]: true } });

// A spent allowance whose window reopens in four hours, and one whose window is open again.
const SHUT = { failureCode: `rate_limit`, limitResetsAt: (NOW + 240 * MIN) / 1000 };
const OPEN = { failureCode: `rate_limit`, limitResetsAt: (NOW - 60 * MIN) / 1000 };
const MEMORY = { failureCode: `sandbox-memory-low`, failure: `Sandbox memory is low: 4.9 GiB resident` };
const OFFLINE = {
    failureCode: `provider-outage`,
    failure: `The sandbox lost its internet connection.`,
    failureOwn: true,
    press: { kind: `continue`, ending: { reason: `outage`, offline: true, held: { ran: true } } },
} as const;
const booked = { kind: `send`, at: NOW + 180 * MIN, count: 1 } as const;
const afterLand = { kind: `land`, after: `brave-otter`, count: 1 } as const;
const landFailed = { landFailure: { reason: `Command failed: git apply --check\nerror: corrupt patch at line 7\n`, code: `git_refused`, at: 1 } };

// An idle turn whose one armed watch waits on a job; the job at a prompt nobody in the sandbox will answer (2026-10-04).
const job = (over: Partial<AgentJob> = {}): AgentJob => ({ id: `job-9672`, label: `npx eslint`, session: `s`, startedAt: NOW - 60 * MIN, watch: `watch-1`, ...over });
const AT_PROMPT = { since: NOW - 58 * MIN, program: `npm exec eslint` };
const atPrompt = card(`idle`, { watches: [watch()], awaitingWake: true, jobs: [job({ inputWait: AT_PROMPT })] });
const run = { id: `wfr-1`, name: `flatten-dom`, calls: 11, working: 3, failed: 0, startedAt: 1 };

describe(`laneOf`, () => {
    const lanes: Record<ReturnType<typeof laneOf>, Record<string, AgentStanding>> = {
        attention: {
            "a parked plan": parked(`plan`, `running`),
            "a bare park": card(`awaiting`),
            "a conflict": card(`conflict`),
            "an error": card(`error`),
            "a daemon that died under the turn": card(`interrupted`),
            "a refused send": card(`failed`),
            "a stop, from the press": card(`stopping`),
            "a stop, settled": card(`stopped`),
            "work left open": parked(`leftOpen`, `idle`),
            "a question over an armed watch": { ...parked(`question`), watches: [watch()] },
            "a question over what it started": { ...parked(`question`), scriptRuns: [run] },
            "a spent allowance": card(`error`, SHUT),
            "a spent allowance, its window open again": card(`error`, OPEN),
            "a message held for memory": card(`error`, MEMORY),
            "a watched job at a prompt": atPrompt,
            "a broken land under a clean turn": card(`landed`, landFailed),
            "a broken land under a booking": card(`error`, { ...landFailed, next: booked }),
            "a question under a booking": { ...parked(`question`, `error`), next: booked },
            "a stop unwinding under a booking": card(`stopping`, { next: booked }),
        },
        active: {
            "a running turn": card(`running`),
            "a sent turn not filed yet": card(`starting`),
            "a draft": card(`draft`),
            "a turn coming back": card(`resuming`),
            "a turn that took up its open work": parked(`leftOpen`, `running`),
            "an armed watch": card(`idle`, { watches: [watch()], awaitingWake: true }),
            "a queued wake with no watch": card(`idle`, { awaitingWake: true }),
            "a watched job that runs on": { ...atPrompt, jobs: [job()] },
            "a prompt whose job ended": { ...atPrompt, jobs: [job({ inputWait: AT_PROMPT, endedAt: NOW })] },
            "a prompt beside a watch that can still wake it": { ...atPrompt, watches: [watch(), watch({ id: `watch-ci` })] },
            "a parent whose run works on": card(`landed`, { scriptRuns: [run] }),
            "a parent landing while its child works": card(`landing`, { subagents: { running: 1 } }),
            "a re-run booked at the reset": card(`error`, { ...SHUT, next: { kind: `rerun`, at: SHUT.limitResetsAt * 1000 } }),
            "a move to another account": card(`error`, { ...SHUT, next: { kind: `rerun`, at: NOW, onto: `acct-2` } }),
            "a memory hold that sends itself": card(`error`, { ...MEMORY, next: { kind: `room` } }),
            "a message booked for a time": card(`idle`, { next: booked }),
            "a message booked for a land": card(`ready`, { next: afterLand }),
            "a booking after a crash": card(`error`, { failureCode: `claude-not-entitled`, next: booked }),
            "a booking after a stop": card(`stopped`, { next: booked }),
            "a turn running after a broken land": card(`running`, landFailed),
        },
        finished: {
            "an idle turn": card(`idle`),
            "landed work": card(`landed`),
            "work held for a deliberate land": card(`ready`),
            "a land in progress": card(`landing`),
            "a land retried": card(`landing`, landFailed),
            "a dismissal, from the press": card(`dismissing`),
            "watches the daemon says will not wake it": card(`idle`, { awaitingWake: false, watches: [watch()] }),
            "a parent whose children are done": card(`landed`, { scriptRuns: [], subagents: { running: 0 } }),
        },
    };
    it.each(Object.entries(lanes))(`files in %s`, (lane, cards) => {
        expect(Object.entries(cards).filter(([, agent]) => laneOf(agent) !== lane).map(([name]) => name)).toEqual([]);
    });

    // A chat tab and a summons to another window place the card from this copy alone.
    it(`places a card's copied standing in the card's own lane`, () => {
        const moved = Object.entries(lanes).flatMap(([lane, cards]) => Object.entries(cards).filter(([, agent]) => laneOf(standingFrom(agent)) !== lane).map(([name]) => name));
        expect(moved).toEqual([]);
        expect(standingFrom(card(`idle`))).toEqual(card(`idle`));
    });
});

// The gates every fleet verb is refused through: a client-only card has nothing on the daemon to act on, and a turn, an
// unwind or a land holds the worktree.
it(`refuses fleet verbs on cards the daemon never filed, and holds hands off a worktree something is using`, () => {
    const statuses: readonly (AgentStatus | ClientAgentStatus)[] = [
        `draft`, `starting`, `failed`, `resumed`, `idle`, `running`, `awaiting`, `ready`, `landed`, `conflict`, `error`, `interrupted`, `stopping`, `stopped`, `resuming`, `landing`, `dismissing`,
    ];
    expect(statuses.filter(unregistered)).toEqual([`draft`, `starting`, `failed`, `resumed`]);
    expect([`stopping`, `dismissing`, `landing`, `resuming`, `starting`].every((status) => turnInFlight(card(status as AgentStatus)))).toBe(true);
});

// The Changes legend's mark: more of the session's work is to come.
describe(`unfinishedMark`, () => {
    it(`marks what the board does not call finished, but not landed work a follow-up alone keeps in Attention`, () => {
        for (const status of [`idle`, `running`, `awaiting`, `ready`, `landed`, `conflict`, `error`, `stopping`, `failed`] as const) {
            for (const agent of [card(status), parked(`question`, status)]) {
                expect({ agent, marked: unfinishedMark(agent) !== undefined }).toEqual({ agent, marked: laneOf(agent) !== `finished` });
            }
        }
        const lifted = { board: { lane: `attention` } } as const;
        expect([{ ...parked(`leftOpen`, `landed`), ...lifted }, { ...parked(`need`, `landed`), ...lifted }, card(`landed`, lifted), undefined].map(unfinishedMark)).toEqual(
            Array.from({ length: 4 }, () => undefined),
        );
        expect(unfinishedMark({ ...parked(`leftOpen`, `stopped`), ...lifted })?.label).toBe(`Stopped`);
    });

    it(`does not claim work for a card that only waits`, () => {
        const working = unfinishedMark(card(`running`))?.label;
        const waits = [card(`idle`, { awaitingWake: true, watches: [watch()] }), card(`idle`, { next: booked }), card(`error`, { ...SHUT, next: { kind: `rerun`, at: NOW } })];
        expect(waits.map((agent) => unfinishedMark(agent)?.label === working)).toEqual([false, false, false]);
    });
});

describe(`why a card needs the reader`, () => {
    it(`gives every park a word and a verb, and ranks both the same way`, () => {
        for (const flag of [`plan`, `question`, `permission`, `capability`, `credential`, `need`, `leftOpen`]) {
            expect([flag, attentionReason(parked(flag)), parkVerb(parked(flag))]).toEqual([flag, expect.stringMatching(/\S/u), expect.stringMatching(/\S/u)]);
        }
        const both = card(`awaiting`, { attention: { ...none, question: true, capability: true } });
        expect([attentionReason(both), parkVerb(both)]).toEqual([attentionReason(parked(`capability`)), parkVerb(parked(`capability`))]);
        // A park with no flag (a browser hand-off) still says something, and a settled card nothing.
        expect(attentionReason(card(`awaiting`))).toBe(`Waiting on you`);
        expect(([`running`, `idle`, `landed`, `ready`] as const).map((status) => attentionReason(card(status)))).toEqual([undefined, undefined, undefined, undefined]);
    });

    it(`says whose a refused land is: the reader's only when every cause is their own edits`, () => {
        const mine = card(`conflict`, { conflictCauses: [`workspace`] });
        const mixed = card(`conflict`, { conflictCauses: [`workspace`, `diverged`] });
        expect([mine, mixed, card(`conflict`, { conflictCauses: [] })].map(conflictIsYours)).toEqual([true, false, false]);
        expect([mine, mixed, card(`conflict`)].map(attentionReason)).toEqual([`Your edits`, `Merge conflict`, `Merge conflict`]);
    });

    it(`names a wait and a classified failure instead of an error, and an ask over either`, () => {
        const reasons: [AgentStanding, string | undefined][] = [
            [card(`error`), `Error`],
            [card(`error`, { failureCode: `harness-crash` }), `Error`],
            [card(`error`, SHUT), `Limit`],
            [card(`error`, { ...SHUT, next: { kind: `rerun`, at: NOW } }), `Limit`],
            [card(`error`, MEMORY), `Held`],
            [card(`error`, { ...MEMORY, next: { kind: `room` } }), undefined],
            [card(`error`, { failureCode: `claude-not-entitled` }), `No access`],
            [card(`error`, { failureCode: `claude-not-entitled`, next: booked }), undefined],
            [card(`failed`, { failureCode: `claude-not-entitled` }), `Didn't start`],
            [{ ...parked(`question`, `error`), failureCode: `provider-outage` }, `Question`],
            [card(`error`, { failureCode: `provider-outage` }), `Provider down`],
            [card(`error`, OFFLINE), `No internet`],
            [atPrompt, `Needs input`],
        ];
        expect(reasons.map(([agent]) => attentionReason(agent))).toEqual(reasons.map(([, reason]) => reason));
    });

    it(`lets the press stand for the corner only where its verb names the park`, () => {
        expect([`question`, `plan`, `permission`, `credential`].map((flag) => verbNamesReason(parked(flag)))).toEqual([true, true, true, false]);
        // "Limit" outranks the question in the corner while the press still answers the question.
        expect(verbNamesReason({ ...parked(`question`, `error`), ...SHUT })).toBe(false);
        expect(verbNamesReason(card(`stopped`))).toBe(false);
    });
});

describe(`what a card counts to`, () => {
    it(`counts a watch down to its first deadline, and names the job a Stop would end at a prompt`, () => {
        const watches = [watch({ deadlineAt: NOW + 180 * MIN }), watch({ id: `watch-2`, note: `deploy`, deadlineAt: NOW + 5 * MIN })];
        expect(watchLine(card(`idle`, { watches }), NOW)?.countdown).toBe(`5m left`);
        expect(watchLine(card(`idle`, { watches: [watch()] }), NOW)).toMatchObject({ text: `CI run 316`, countdown: `42m left` });
        expect(watchLine(card(`idle`, { watches: [] }), NOW)).toBeUndefined();
        expect(promptLine(atPrompt, NOW)).toMatchObject({ jobId: `job-9672`, program: AT_PROMPT.program, elapsed: `58m` });
        expect(promptLine({ ...atPrompt, jobs: [job()] }, NOW)).toBeUndefined();
    });

    it(`counts a guessed reset up to whole minutes, names a far one, and has no clock once the window is open`, () => {
        const reopens = (ms: number) => limitCountdown(card(`error`, { failureCode: `rate_limit`, limitResetsAt: (NOW + ms) / 1000 }), NOW);
        expect([reopens(39 * MIN + 20_000)?.text, reopens(5_000)?.text]).toEqual([`40m`, `1m`]);
        expect(reopens(240 * MIN)).toMatchObject({ wait: false, text: expect.stringMatching(/\d{2}:\d{2}/u) });
        expect([reopens(-1), limitCountdown(card(`error`, { failureCode: `rate_limit` }), NOW), limitCountdown(card(`error`), NOW)]).toEqual([undefined, undefined, undefined]);
    });

    it(`says what goes by itself and when`, () => {
        const spent = card(`error`, { failureCode: `rate_limit`, limitResetsAt: (NOW + 40 * MIN) / 1000 });
        const names = { titleOf: () => `Fix the login bug in the settings page`, accountOf: () => `Work` };
        const says = (agent: AgentStanding, now = NOW, named = {}) => selfStart(agent, now, named)?.text;
        expect(says(spent)).toBe(`back in 40m`);
        expect(says({ ...spent, next: { kind: `rerun`, at: NOW + 40 * MIN } })).toBe(`in 40m`);
        expect(says({ ...spent, next: { kind: `rerun`, at: NOW - 1 } })).toBe(`in a moment`);
        const moving = { ...spent, next: { kind: `rerun`, at: NOW, onto: `acct-2` } } as const;
        expect([says(moving, NOW, names), says(moving)]).toEqual([`moving to Work`, `moving to another account`]);
        expect(says(card(`error`, { ...MEMORY, next: { kind: `room` } }))).toBe(`sends when memory frees`);
        // Its instant is when the wait began, which is no time to say: it goes once the connection is back.
        expect(says(card(`idle`, { next: { kind: `rerun`, at: NOW - 60 * MIN, offline: true } }))).toBe(`sends when online`);
        const timed = card(`idle`, { next: booked });
        // An instant somebody chose is counted to the nearest minute, so the hour just booked never reads "61m".
        expect([says(timed, booked.at - 60 * MIN - 8_000), says(timed, booked.at - 5_000), says(timed, booked.at + 1)]).toEqual([`sends in 60m`, `sends in 1m`, `sends in a moment`]);
        const waiting = card(`ready`, { next: afterLand });
        expect([says(waiting, NOW, names), says(waiting)]).toEqual([`sends after Fix the login bug in th… is applied`, `sends after another agent is applied`]);
        expect(says(card(`error`))).toBeUndefined();
        expect([timed, waiting, moving].map((agent) => selfStartTicks(agent, NOW))).toEqual([true, false, true]);
    });

    it(`says Scheduled ahead of news and behind a call`, () => {
        expect(standingChip({ ...card(`idle`, { next: booked }), unread: true })?.label).toBe(`Scheduled`);
        expect(standingChip({ ...card(`conflict`, { next: booked }), unread: true })?.label).toBe(`Merge conflict`);
    });
});

// How far round the tile's rim goes: one segment per checklist item, the seal the session's own ending.
describe(`tileRim`, () => {
    const list = (done: number, total: number, doing?: number) => ({ checklist: { done, total, ...(doing === undefined ? {} : { doing }) } });
    it.each<[string, Partial<RimAgent>, { segments?: number; filled: number; active: number; asking?: boolean; seal: string }]>([
        [`a finished session with no list`, {}, { segments: 1, filled: 1, active: 0, seal: `closed` }],
        [`a listless turn at work`, { status: `running` }, { segments: 1, filled: 0, active: 1, seal: `open` }],
        [`a draft`, { status: `draft` }, { filled: 0, active: 0, seal: `open` }],
        [`an item in hand`, { status: `running`, ...list(2, 5, 1) }, { segments: 5, filled: 2, active: 1, asking: false, seal: `open` }],
        [`a turn between items`, { status: `running`, ...list(2, 5) }, { filled: 2, active: 0, seal: `open` }],
        [`an ask between items`, { status: `awaiting`, ...list(2, 5) }, { filled: 2, active: 1, asking: true, seal: `open` }],
        [`a stop whose list still marks an item`, { status: `stopped`, ...list(2, 5, 1) }, { filled: 2, active: 0, seal: `open` }],
        [`a crash with the list done`, { status: `error`, ...list(2, 2) }, { filled: 2, active: 0, seal: `open` }],
        [`the wrap-up of a done list`, { status: `running`, ...list(3, 3) }, { filled: 3, active: 0, seal: `active` }],
        [`a finished card whose list was left short`, list(2, 3, 1), { segments: 3, filled: 2, active: 0, seal: `closed` }],
        [`a count past its total`, list(9, 3), { segments: 3, filled: 3, active: 0, seal: `closed` }],
        [`more in hand than is left`, { status: `running`, ...list(2, 3, 4) }, { filled: 2, active: 1, seal: `open` }],
    ])(`draws %s`, (_name, over, ring) => {
        expect(tileRim({ status: `idle`, attention: none, ...over }, { quiet: false }).ring).toMatchObject(ring);
    });
});

describe(`a land that broke`, () => {
    it(`says so in the reader's words until a turn or a land is under way`, () => {
        const said = landFailure(card(`landed`, landFailed));
        expect(said).toBe(`git refused to carry its work into your files`);
        expect(([`running`, `landing`] as const).map((status) => landFailure(card(status, landFailed)))).toEqual([undefined, undefined]);
        // A sandbox from before the code sends git's words alone; its own sentence is said as it came.
        expect(landFailure(card(`error`, { landFailure: { reason: landFailed.landFailure.reason, at: 1 } }))).toBe(said);
        expect(landFailure(card(`error`, { landFailure: { reason: `ENOSPC: no space left on device`, at: 1 } }))).toBe(`ENOSPC: no space left on device`);
    });

    it(`offers a retry only for a stopped git process and storage under repair`, () => {
        const broke = (code: string, status: AgentStatus = `error`) => retryLand(card(status, { landFailure: { reason: `x`, code, at: 1 } }));
        expect([broke(`forker_exited`), broke(`repo_corrupt`), broke(`too_many_paths`), broke(`git_refused`), broke(`forker_exited`, `landing`)]).toEqual([true, true, false, false, false]);
    });
});

// The review page draws the diff and the land's reports; every ask, error and stop is read in the chat.
describe(`where the drill-in leads`, () => {
    it(`opens the page that shows what the label names`, () => {
        const chat = [parked(`plan`), parked(`credential`), card(`awaiting`), card(`error`), card(`stopped`), card(`interrupted`), card(`error`, SHUT), card(`error`, MEMORY), card(`error`, { failureCode: `turn-cap` })];
        const review = [card(`conflict`, { attention: { ...none, conflict: true } }), card(`error`, landFailed), card(`landed`)];
        expect(chat.map(drillTarget)).toEqual(chat.map(() => `chat`));
        expect(review.map(drillTarget)).toEqual(review.map(() => `review`));
    });

    it(`offers the review page only with something on it, a turn still writing included`, () => {
        const branch = { branch: `agent/x` };
        const reads = (agent: AgentStanding, over: object = {}) => changesToRead({ ...agent, ...branch, ...over });
        expect([reads(card(`ready`), { diff: { files: 2 } }), reads(parked(`conflict`, `conflict`)), reads(card(`running`), { diff: { files: 0 } })]).toEqual([true, true, true]);
        expect([reads(card(`landed`), { diff: { files: 0 } }), reads(card(`error`)), changesToRead(card(`running`))]).toEqual([false, false, false]);
    });
});

// Work a hands-off reader told a chat to keep asks nothing of them; hands-on, held work is how every land works.
describe(`work kept separate`, () => {
    afterEach(() => adoptSandboxMode(`hands-on`));
    const held = { ...card(`ready`), autoLand: false, branch: `agent/x`, diff: { files: 2 } };

    it(`says so instead of asking to be accepted, in a hands-off sandbox alone`, () => {
        const said = () => [keptSeparate(held), agentStandingMeta(held).label];
        expect(said()).toEqual([false, `Ready to apply`]);
        adoptSandboxMode(`hands-off`);
        expect(said()).toEqual([true, `Kept separate`]);
    });

    it(`is only work that ended ready on this chat's own hold, with nobody asking for it`, () => {
        adoptSandboxMode(`hands-off`);
        const asked = { email: `ana@example.com`, at: 1 };
        const others = [{ ...held, autoLand: undefined }, { ...held, autoLand: true }, { ...held, landRequested: asked }, { ...held, status: `running` as const }, { ...held, status: `conflict` as const }];
        expect(others.map(keptSeparate)).toEqual(others.map(() => false));
    });
});

describe(`landed work and where it went`, () => {
    const took = (removedBy: NonNullable<Parameters<typeof landedAway>[0][`landedPresence`]>[`removedBy`], present = 0) =>
        landedAway({ landedPresence: { landed: 4, present, removedBy } }, `me@example.com`);

    it(`offers to put back what a person took out, never what an agent did`, () => {
        expect(took(undefined)?.offerReland).toBe(true);
        expect(took({ kind: `person`, email: `me@example.com` })).toMatchObject({ text: `Removed by you`, offerReland: true });
        expect(took({ kind: `person`, email: `ana@example.com`, name: `Ana` })).toMatchObject({ text: `Removed by Ana`, offerReland: true });
        expect(took({ kind: `agent`, id: `orch`, title: `Orchestrator` })).toMatchObject({ text: `Removed by Orchestrator`, offerReland: false });
        expect(took({ kind: `agent`, id: `orch` }, 1)).toMatchObject({ text: `3 of 4 files removed`, offerReland: false });
    });

    it(`says work was undone rather than lost, and lets new work waiting land alone`, () => {
        const undone = (over: object = {}, status = `landed`) =>
            landedAway({ status, landedPresence: { landed: 4, present: 0, undone: true, removedBy: { kind: `person`, email: `me@example.com` }, ...over } }, `me@example.com`);
        expect(undone()).toMatchObject({ text: `Undone by you`, undone: true, offerReland: true });
        expect(undone()?.hint).toBeUndefined();
        expect(undone({ removedBy: { kind: `person`, email: `ana@example.com`, name: `Ana` } })?.text).toBe(`Undone by Ana`);
        expect(undone({ removedBy: undefined })?.text).toBe(`Undone`);
        expect(undone({ present: 1 })).toMatchObject({ text: `3 of 4 files undone`, tip: { title: `Undone by you` } });
        expect(undone({}, `ready`)?.offerReland).toBe(false);
    });

    it(`calls the owner's eye to a delivery only where files were kept out or it failed, blaming their edits only for edits`, () => {
        const deliver = (over: object) => landedDelivery({ delivery: { at: 1, project: `my-app`, folder: `~/app`, applied: 0, conflicts: [], state: `delivered`, ...over } });
        const kept = (count: number, reason: string) => ({ state: `partial`, conflicts: Array.from({ length: count }, (_, index) => ({ path: `f${index}`, reason })) });
        expect([deliver({}), deliver({ state: `waiting` }), deliver({ state: `failed` }), deliver({ state: `too-large` }), deliver(kept(1, `link`))].map((line) => line?.warm)).toEqual([false, false, true, true, true]);
        expect(deliver(kept(2, `edited`))?.text).toBe(`2 files kept out of ~/app: you edited them too`);
        expect(deliver(kept(1, `link`))?.text).toBe(`1 file kept out of ~/app`);
        expect(deliver(kept(8, `edited`))?.tip).toMatchObject({ rows: { length: 6 }, note: `and 2 more` });
    });
});

describe(`the failure on a card`, () => {
    const REFUSAL = `Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead`;
    const refused = card(`error`, { failureCode: `claude-not-entitled`, failure: REFUSAL });

    it(`leads with the chat's line, the provider's words only in the hover the chip shares`, () => {
        const said = cardFailure(refused);
        expect(said).toMatchObject({ title: `No access`, tone: `warning`, tip: { quote: REFUSAL } });
        expect(said?.gist).not.toContain(`organization has disabled`);
        expect(standingChip({ ...refused, unread: false })?.hint).toEqual(said!.tip);
        expect(standingChip({ ...refused, ...parked(`question`, `error`), unread: false })?.hint).toBeUndefined();
        // The sandbox's own sentence is the line.
        expect(cardFailure(card(`error`, { failureCode: `agent-domain-refused`, failure: `Nothing ran.`, failureOwn: true }))?.gist).toBe(`Nothing ran`);
        expect(cardFailure(card(`error`, OFFLINE))).toMatchObject({ title: `No internet`, gist: `The sandbox lost its internet connection` });
        // A git the turn died on is the turn's failure, not a land's.
        expect(cardFailure(card(`error`, { failure: landFailed.landFailure.reason }))?.gist).toBe(`The agent stopped on an error this app does not recognize`);
        expect([card(`error`, { ...SHUT, failure: `Limit reached.` }), card(`error`, MEMORY), card(`idle`)].map(cardFailure)).toEqual([undefined, undefined, undefined]);
    });

    it(`says where a refused conversation moved once it runs on an account that can serve`, () => {
        const work = { id: `work`, label: `Work`, connectedAt: 1, seatRefusal: REFUSAL };
        const home = { id: `home`, label: `Home`, connectedAt: 2 };
        const moved = (agent: AgentStanding, account: string, accounts: Parameters<typeof cardServingAccount>[2]) =>
            cardLine({ ...agent, provider: `claude`, account }, cardServingAccount(`claude`, account, accounts));
        expect(moved(refused, `home`, [work, home])).toMatchObject({ gist: `Moved to Home`, moved: true });
        expect(moved(refused, `work`, [work, home])?.moved).toBeUndefined();
        expect(moved(refused, `home`, [work, { ...home, seatRefusal: REFUSAL }])?.moved).toBeUndefined();
        // Only a refusal for access is answered by a move.
        expect(moved(card(`error`, { failure: `exited with code 143` }), `home`, [work, home])?.moved).toBeUndefined();
    });
});

it(`says the act, never the tool or the shell line, to a maker`, () => {
    const activity = { tool: `Bash`, target: `cd /work && rg -n "size=" src` };
    expect(currentAction(activity)).toBe(`Bash ${activity.target}`);
    adoptSandboxMode(`hands-off`);
    try {
        expect([currentAction(activity), activityLine({ activity })]).toEqual([`Looking through the project`, `Running a task`]);
    } finally {
        adoptSandboxMode(`hands-on`);
    }
});
