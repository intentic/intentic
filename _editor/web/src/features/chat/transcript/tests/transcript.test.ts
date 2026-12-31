import { holdsRequest } from "@intentic/sandbox-contract/events/transcript";
import type { TodoItem } from "@intentic/sandbox-contract/events/requests";
import { asSandboxWords, sandboxFollowUpPrompt } from "@intentic/sandbox-contract/events/arrivals/sandbox-words";
import {
    askedWords,
    changedNothing,
    type ChatMessage,
    type ChecklistDelta,
    type ChecklistView,
    checklistViewsOf,
    CONTINUATIONS,
    continuationKind,
    currentChecklist,
    dayMarksOf,
    forkCutsOf,
    lastTurns,
    liveBubbleOf,
    recordedRows,
    repeatedChecklistIds,
    topicsOf,
    turnsOf,
} from "../../../../models/conversations/transcript/transcript";

const questions = [{ question: `Which?`, header: `Pick`, multiSelect: false, options: [{ label: `A`, description: `a` }] }];

describe(`recordedRows`, () => {
    // Must match the daemon's own fold: a bubble holding only a card counts, an empty bubble never does, and a notice
    // counts unless this window drew it itself.
    it(`counts a bubble holding nothing but a card, as the daemon's record does`, () => {
        const messages: ChatMessage[] = [
            { id: 1, role: `user`, text: `choose` },
            { id: 2, role: `assistant`, text: ``, question: { requestId: `q1`, questions, status: `answered` } },
            { id: 3, role: `assistant`, text: `` },
            { id: 4, role: `notice`, text: `Switched to Codex.`, local: true },
            { id: 5, role: `notice`, text: `The provider refused the turn.` },
            { id: 6, role: `assistant`, text: ``, permission: { requestId: `perm1`, toolName: `Bash`, status: `cancelled` } },
        ];
        expect(messages.map(holdsRequest)).toEqual([false, true, false, false, false, true]);
        expect(recordedRows(messages)).toBe(4);
    });
});

it(`hides a checklist repeated by a retry, and none that changed or stands beside something else`, () => {
    const todos = [task(`Build`, `pending`)];
    const messages: ChatMessage[] = [
        { id: 1, role: `assistant`, text: ``, todos },
        { id: 2, role: `notice`, text: `Usage limit reached` },
        { id: 3, role: `assistant`, text: ``, todos: [...todos] },
        { id: 4, role: `assistant`, text: ``, todos: [task(`Build`, `completed`)] },
        { id: 5, role: `user`, text: `Try again` },
        { id: 6, role: `assistant`, text: ``, todos },
        { id: 7, role: `assistant`, text: `Working`, todos },
        { id: 8, role: `assistant`, text: ``, todos, question: { requestId: `q1`, questions, status: `pending` } },
    ];
    expect(repeatedChecklistIds(messages)).toEqual(new Set([3]));
});

describe(`liveBubbleOf`, () => {
    it.each<[string, number | undefined, ChatMessage["role"][]]>([
        [`none before the turn has produced anything`, undefined, [`user`]],
        [`none where the last answer is the previous turn's`, undefined, [`user`, `assistant`, `user`]],
        [`the one the turn opened`, 4, [`user`, `assistant`, `user`, `assistant`]],
        [`the one above a notice drawn under it`, 2, [`user`, `assistant`, `notice`]],
    ])(`is %s`, (_what, id, roles) => {
        expect(liveBubbleOf(roles.map((role, index) => ({ id: index + 1, role, text: `` })))?.id).toBe(id);
    });

    it(`is the bubble a message landed under while it was being written, until the run opens one beneath`, () => {
        const messages: ChatMessage[] = [
            { id: 1, role: `user`, text: `go`, run: `r1` },
            { id: 2, role: `assistant`, text: `You`, run: `r1` },
            { id: 3, role: `user`, text: `I pushed`, run: `r1` },
        ];
        expect(liveBubbleOf(messages, 2)?.id).toBe(2);
        expect(liveBubbleOf([...messages, { id: 4, role: `assistant`, text: `Seen.`, run: `r1` }], 2)?.id).toBe(4);
        // An answer already given is not the one a new turn writes into, before or after that turn's rows arrive.
        expect(liveBubbleOf([...messages, { id: 4, role: `user`, text: `next` }], 2)).toBeUndefined();
        expect(liveBubbleOf([...messages, { id: 4, role: `user`, text: `next`, run: `r2` }], 2)).toBeUndefined();
    });
});

const task = (content: string, status: TodoItem["status"], activeForm?: string): TodoItem => ({
    content,
    status,
    ...(activeForm !== undefined ? { activeForm } : {}),
});

// One turn's worth of what the daemon actually emits: the whole list again on every status flip, so three tasks cost
// twelve rows to say four things.
const SNAPSHOTS: TodoItem[][] = [
    [task(`Share the skin`, `in_progress`, `Sharing the skin`), task(`Give the typefaces`, `pending`), task(`Redesign the face`, `pending`)],
    [task(`Share the skin`, `completed`), task(`Give the typefaces`, `in_progress`, `Giving the typefaces`), task(`Redesign the face`, `pending`)],
    [task(`Share the skin`, `completed`), task(`Give the typefaces`, `completed`), task(`Redesign the face`, `in_progress`, `Redesigning the face`)],
    [task(`Share the skin`, `completed`), task(`Give the typefaces`, `completed`), task(`Redesign the face`, `completed`)],
];

const TURN: ChatMessage[] = [
    { id: 1, role: `user`, text: `redo the setup window` },
    { id: 2, role: `assistant`, text: `Found it.`, todos: SNAPSHOTS[0] },
    { id: 3, role: `assistant`, text: `Now the scaffolding.`, todos: SNAPSHOTS[1] },
    { id: 4, role: `assistant`, text: `Now the stylesheet.`, todos: SNAPSHOTS[2] },
    { id: 5, role: `assistant`, text: `That is the face.`, todos: SNAPSHOTS[3] },
];

const viewsOf = (messages: readonly ChatMessage[], repeated: ReadonlySet<number> = new Set()): Map<number, ChecklistView> =>
    checklistViewsOf(turnsOf([...messages]), repeated);

describe(`checklistViewsOf`, () => {
    it(`draws the list at both ends of a turn and only what moved in between`, () => {
        const views = viewsOf(TURN);
        expect(views.get(2)).toEqual({ kind: `full` });

        const second = views.get(3)!;
        expect(second.kind).toBe(`delta`);
        const moved = second as ChecklistDelta;
        expect(moved.finished.map((item) => item.content)).toEqual([`Share the skin`]);
        expect(moved.started.map((item) => item.content)).toEqual([`Give the typefaces`]);
        expect([moved.doneBefore, moved.done, moved.total]).toEqual([0, 1, 3]);

        // Read top-down, the opener is the turn's most prominent row and its least true by the end, with everything
        // after it a one-liner. So the turn ends on the list as well: what is still standing, where the reader stops.
        expect(views.get(5)).toEqual({ kind: `full` });

        expect(changedNothing(views.get(2)!)).toBe(false);

        // The turn ends on the last snapshot that moved something, never on a resync that restated it.
        const resynced = viewsOf([...TURN, { id: 6, role: `assistant`, text: `Checking.`, todos: [...SNAPSHOTS[3]!] }]);
        expect(resynced.get(5)).toEqual({ kind: `full` });
        expect(changedNothing(resynced.get(6)!)).toBe(true);
    });

    it(`names the task a snapshot moved on from without finishing, which a count alone reads as progress stalling`, () => {
        const handover = [task(`Share the skin`, `completed`), task(`Give the typefaces`, `pending`), task(`Redesign the face`, `in_progress`)];
        const views = viewsOf([
            ...TURN.slice(0, 3),
            { id: 4, role: `assistant`, text: `Parking that one.`, todos: handover },
            { id: 5, role: `assistant`, text: `Done.`, todos: SNAPSHOTS[3] },
        ]);
        const moved = views.get(4) as ChecklistDelta;
        expect(moved.parked.map((item) => item.content)).toEqual([`Give the typefaces`]);
        expect(moved.finished).toEqual([]);
        expect([moved.doneBefore, moved.done]).toEqual([1, 1]);
    });

    it(`restates the whole list when a new prompt starts a turn`, () => {
        const views = viewsOf([
            ...TURN,
            { id: 6, role: `user`, text: `now the other states` },
            { id: 7, role: `assistant`, text: `Looking.`, todos: SNAPSHOTS[2] },
        ]);
        expect(views.get(7)).toEqual({ kind: `full` });
    });

    it(`counts a task that appears mid-turn, which no pair of moved rows can say`, () => {
        const grown = [...SNAPSHOTS[3]!, task(`Calm the card`, `pending`)];
        const views = viewsOf([
            ...TURN,
            { id: 6, role: `assistant`, text: `One more.`, todos: grown },
            { id: 7, role: `assistant`, text: `And that.`, todos: [...SNAPSHOTS[3]!, task(`Calm the card`, `completed`)] },
        ]);
        const moved = views.get(6) as ChecklistDelta;
        expect([moved.added, moved.dropped, moved.total]).toEqual([1, 0, 4]);
    });

    it(`skips a snapshot the transcript never draws, so the next delta measures against what was drawn`, () => {
        const views = viewsOf(TURN, new Set([3]));
        expect(views.has(3)).toBe(false);
        const moved = views.get(4) as ChecklistDelta;
        expect(moved.finished.map((item) => item.content)).toEqual([`Share the skin`, `Give the typefaces`]);
        expect(moved.started.map((item) => item.content)).toEqual([`Redesign the face`]);
    });
});

it(`pins the checklist of the turn in progress, past a bare nudge but not past a prompt that worked without one`, () => {
    const then = (text: string): ChatMessage[] => [...TURN, { id: 6, role: `user`, text }, { id: 7, role: `assistant`, text: `Looking.` }];
    expect(currentChecklist(TURN)).toBe(SNAPSHOTS[3]);
    expect(currentChecklist(then(`continue`))).toBe(SNAPSHOTS[3]);
    expect(currentChecklist(then(`what is in this file?`))).toBeUndefined();
});

// The press on Continue sends English the agent reads; the bubble shows it in the reader's language, so the transcript
// has to know the app's own words exactly, and never mistake a person's for them.
it(`names the app's own continuations word for word, and nothing a person typed`, () => {
    expect(continuationKind(CONTINUATIONS.plain)).toBe(`plain`);
    expect(continuationKind(CONTINUATIONS.afterDenial)).toBe(`afterDenial`);
    expect(continuationKind(`continue`)).toBe(undefined);
    expect(continuationKind(`Continue, but skip the tests`)).toBe(undefined);
});

// A streamed reply regroups the transcript on every frame: the turns it did not touch must come back as the same objects,
// or every settled row keyed on them redraws per frame.
describe(`turnsOf across frames`, () => {
    const asked: ChatMessage = { id: 1, role: `user`, text: `fix it` };
    const answered: ChatMessage = { id: 2, role: `assistant`, text: `done` };
    const again: ChatMessage = { id: 3, role: `user`, text: `and the test` };

    it(`hands back a turn whose rows are the very same objects, and rebuilds the one that grew`, () => {
        const writing: ChatMessage = { id: 4, role: `assistant`, text: `on it` };
        const first = turnsOf([asked, answered, again, writing]);
        const grown: ChatMessage = { ...writing, text: `on it, running` };
        const next = turnsOf([asked, answered, again, grown], first);

        expect(next[0]).toBe(first[0]);
        expect(next[1]).not.toBe(first[1]);
        expect(next[1]?.messages).toEqual([again, grown]);
    });

    // Every way a transcript changes between two groupings, against grouping from scratch: the reused turns must be the
    // grouping a fresh read would make, only kept as the same objects.
    it(`groups exactly as a fresh read does, whatever changed`, () => {
        let state = 7;
        const next = (): number => {
            state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
            return state / 2_147_483_648;
        };
        let id = 0;
        const row = (): ChatMessage => {
            id += 1;
            const pick = next();
            if (pick < 0.25) {
                return { id, role: `user`, text: `prompt ${id}` };
            }
            // Runs of a few rows each, so a new topic's mark finds what opened it, in the same turn or not.
            const run = `r${Math.floor(id / 4)}`;
            if (pick < 0.3) {
                return { id, role: `user`, text: `continue`, run };
            }
            if (pick < 0.35) {
                return { id, role: `notice`, text: `new topic`, run, noticeCode: { code: `freshStart`, params: { why: `topic`, summarized: false } } };
            }
            return pick < 0.45 ? { id, role: `notice`, text: `note ${id}`, run } : { id, role: `assistant`, text: `answer ${id}`, run };
        };
        let rows: ChatMessage[] = [];
        let turns = turnsOf(rows);
        const shape = (grouped: readonly { messages: readonly ChatMessage[]; folded: readonly ChatMessage[] }[]) =>
            grouped.map((turn) => [turn.messages.map((message) => message.id), turn.folded.map((message) => message.id)]);
        for (let step = 0; step < 500; step += 1) {
            const pick = next();
            const at = Math.floor(next() * rows.length);
            // A new array every step, as every change to a transcript is: the reuse is by row identity.
            if (pick < 0.5 || rows.length === 0) {
                rows = rows.concat([row()]);
            } else if (pick < 0.75) {
                rows = rows.map((message, index) => (index === rows.length - 1 ? { ...message, text: `${message.text}.` } : message));
            } else if (pick < 0.85) {
                rows = rows.map((message, index) => (index === at ? row() : message));
            } else if (pick < 0.92) {
                rows = rows.filter((_, index) => index !== at);
            } else {
                rows = [row(), row(), ...rows];
            }
            const fresh = turnsOf(rows);
            const reused = turnsOf(rows, turns);
            expect(shape(reused)).toEqual(shape(fresh));
            turns = reused;
        }
    });
});

describe(`a new topic`, () => {
    const said = (id: number, run: string): ChatMessage => ({ id, role: `user`, text: `prompt ${id}`, run });
    const answered = (id: number, run: string): ChatMessage => ({ id, role: `assistant`, text: `answer ${id}`, run });
    const mark = (id: number, run: string, why: `topic` | `budget` = `topic`): ChatMessage => ({
        id,
        role: `notice`,
        text: `started fresh`,
        run,
        noticeCode: { code: `freshStart`, params: { why, summarized: false } },
    });

    it(`leaves every turn above the message that opened it in the past, and none from there on`, () => {
        const opened = mark(4, `r2`);
        const turns = turnsOf([said(1, `r1`), answered(2, `r1`), said(3, `r2`), opened, answered(5, `r2`), said(6, `r3`), mark(7, `r3`, `budget`)]);
        const topics = topicsOf(turns);
        expect([...topics.past]).toEqual([1]);
        expect([...topics.marks]).toEqual([[3, opened]]);
    });

    it(`puts the topic before it in the past too, and keeps its line`, () => {
        const turns = turnsOf([said(1, `r1`), said(2, `r2`), mark(3, `r2`), said(4, `r3`), mark(5, `r3`)]);
        const topics = topicsOf(turns);
        expect([...topics.past]).toEqual([1, 2]);
        expect([...topics.marks.keys()]).toEqual([2, 4]);
    });

    it(`begins at a subagent's report where that opened it, out of the turn it was joining`, () => {
        const report: ChatMessage = { id: 3, role: `notice`, text: `the report`, run: `r2` };
        const before = turnsOf([said(1, `r1`), answered(2, `r1`), report]);
        expect(before.map((turn) => turn.id)).toEqual([1]);
        const turns = turnsOf([said(1, `r1`), answered(2, `r1`), report, mark(4, `r2`), answered(5, `r2`)], before);
        expect(turns.map((turn) => turn.messages.map((message) => message.id))).toEqual([
            [1, 2],
            [3, 4, 5],
        ]);
        expect([...topicsOf(turns).past]).toEqual([1]);
    });

    it(`has no past where nothing stands above it, and hands back the same answer while a reply streams`, () => {
        expect(topicsOf(turnsOf([said(1, `r1`), mark(2, `r1`)])).marks.size).toBe(0);
        const rows = [said(1, `r1`), said(2, `r2`), mark(3, `r2`), answered(4, `r2`)];
        const first = turnsOf(rows);
        const topics = topicsOf(first);
        expect(topicsOf(turnsOf([...rows.slice(0, 3), { ...rows[3]!, text: `more` }], first), topics)).toBe(topics);
    });
});

describe(`checklistViewsOf across frames`, () => {
    it(`keeps a delta equal to the one drawn last frame`, () => {
        const before: TodoItem[] = [{ content: `Build`, status: `in_progress` }];
        const after: TodoItem[] = [{ content: `Build`, status: `completed` }];
        const rows: ChatMessage[] = [
            { id: 1, role: `user`, text: `go` },
            { id: 2, role: `assistant`, text: ``, todos: before },
            { id: 3, role: `assistant`, text: ``, todos: after },
            { id: 4, role: `assistant`, text: ``, todos: [...after] },
        ];
        const first = checklistViewsOf(turnsOf(rows), new Set());
        const next = checklistViewsOf(turnsOf(rows.map((row) => ({ ...row }))), new Set(), first);

        expect([...next.keys()]).toEqual([...first.keys()]);
        expect([...next.entries()].filter(([id, view]) => view !== first.get(id))).toEqual([]);
    });
});

// A phone's first paint of a chat is its last few turns, not the mirror's whole tail.
it(`takes the last turns from a prompt on, and the whole of a transcript that holds no more`, () => {
    const rows: ChatMessage[] = [
        { id: 1, role: `user`, text: `one` },
        { id: 2, role: `assistant`, text: `a` },
        { id: 3, role: `user`, text: `two` },
        { id: 4, role: `assistant`, text: `b` },
        { id: 5, role: `user`, text: `three` },
        { id: 6, role: `assistant`, text: `c` },
    ];
    expect(lastTurns(rows, 2).map((row) => row.id)).toEqual([3, 4, 5, 6]);
    expect(lastTurns(rows, 3)).toBe(rows);
    expect(lastTurns(rows, 9)).toBe(rows);
});

// Drawn as what arrived, and still what the conversation was asked: a chat a contact drives keeps its turns.
describe(`another sandbox's words`, () => {
    const prompt = sandboxFollowUpPrompt({ label: `lab`, address: `lab.example.com` }, `Now the tests.`);
    const DAY = 86_400_000;
    const words = (id: number, sentAt: number): ChatMessage => ({ id, ...asSandboxWords({ role: `user`, text: prompt, sentAt }) });
    const rows: ChatMessage[] = [
        { id: 1, role: `user`, text: `one`, sentAt: DAY },
        { id: 2, role: `assistant`, text: `a`, todos: [task(`Build`, `pending`)] },
        words(3, 3 * DAY),
        { id: 4, role: `assistant`, text: `b` },
    ];

    it(`opens a turn, with the fork above it and the day it came on`, () => {
        const turns = turnsOf(rows);
        expect(turns.map((turn) => turn.messages.map((row) => row.id))).toEqual([[1, 2], [3, 4]]);
        expect(forkCutsOf(turns)).toEqual(new Map([[1, 2], [3, 4]]));
        expect([...dayMarksOf(turns).keys()]).toEqual([1, 3]);
        expect(lastTurns(rows, 1).map((row) => row.id)).toEqual([3, 4]);
    });

    it(`ends the turn before it: its checklist and its bubble are not the new turn's`, () => {
        expect(currentChecklist(rows)).toBeUndefined();
        expect(liveBubbleOf(rows.slice(0, 3))).toBeUndefined();
    });

    it(`quotes what was said, not the lines around it`, () => {
        expect(rows.map(askedWords)).toEqual([`one`, undefined, `Now the tests.`, undefined]);
    });
});
