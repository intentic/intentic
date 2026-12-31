import type { ChatMessage, ChatTurn } from "../../../../models/conversations/transcript/transcript";
import { type BandsHost, bandsOf, stepGroupsOf, stepsFold } from "./stepGroups";

const job = (id: number): ChatMessage => ({
    id, role: `notice`, text: `Background job ${id}`,
    backgroundJob: { id: `job-${id}`, label: `Check ${id}`, command: `check ${id}`, startedAt: id * 1000 },
});
const calls = (id: number, text = ``): ChatMessage => ({
    id, role: `assistant`, text,
    tools: [{ id: `tool-${id}`, name: `Bash`, category: `execute`, status: `completed` }],
});
const turn = (...messages: ChatMessage[]): ChatTurn => ({ id: messages[0]!.id, messages, folded: [] });
const groups = (
    turns: readonly ChatTurn[],
    cuts = new Map<number, number>(),
    doomed = new Set<number>(),
    live?: number,
    unseen?: (message: ChatMessage) => boolean,
) => {
    const result = stepGroupsOf(turns, cuts, doomed, live, unseen);
    return {
        heads: [...result.heads].map(([id, group]) => [id, group.members.map((member) => member.id), group.tail?.id]),
        folded: [...result.folded],
    };
};

it(`combines adjacent starts in transcript order without changing their records`, () => {
    const rows = [job(1), job(2), job(3)];
    const result = stepGroupsOf([turn(...rows)], new Map(), new Set());
    expect(result.heads.get(1)!.members).toEqual(rows);
    expect(result.heads.get(1)!.members[1]).toBe(rows[1]);
    expect([...result.folded]).toEqual([2, 3]);
});

it(`stands jobs and the rows of calls between them as one group, with the reply they led to as its tail`, () => {
    const result = stepGroupsOf([turn(job(1), calls(2), job(3), calls(4), calls(5, `Done.`))], new Map(), new Set());
    expect(groups([turn(job(1), calls(2), job(3), calls(4), calls(5, `Done.`))])).toEqual({ heads: [[1, [1, 2, 3, 4], 5]], folded: [2, 3, 4] });
    expect(result.tails.get(5)).toBe(result.heads.get(1));
});

it(`merges one step into the reply after it, and leaves a reply with no run of its own alone`, () => {
    expect(groups([turn(job(1), calls(2, `Done.`))])).toEqual({ heads: [[1, [1], 2]], folded: [] });
    expect(groups([turn(job(1), { id: 2, role: `assistant`, text: `Done.` })])).toEqual({ heads: [], folded: [] });
    expect(groups([turn(calls(1, `First.`), calls(2, `Second.`))])).toEqual({ heads: [], folded: [] });
});

it(`leaves a lone job alone and never groups across prose, notices, or prompts`, () => {
    for (const role of [`assistant`, `notice`, `user`] as const) {
        expect(groups([turn(job(1), { id: 2, role, text: `Interruption` }, job(3), job(4))])).toEqual({
            heads: [[3, [3, 4], undefined]], folded: [4],
        });
    }
    expect(groups([turn(job(1))])).toEqual({ heads: [], folded: [] });
});

it(`keeps the row still being written out of every group`, () => {
    expect(groups([turn(job(1), calls(2), calls(3))], new Map(), new Set(), 3)).toEqual({ heads: [[1, [1, 2], undefined]], folded: [2] });
    expect(groups([turn(job(1), calls(2, `Writing…`))], new Map(), new Set(), 2)).toEqual({ heads: [], folded: [] });
});

it(`keeps turns, fork cuts, and edit strikeouts separate`, () => {
    expect(groups([turn(job(1), job(2)), turn(job(3), job(4))])).toEqual({
        heads: [[1, [1, 2], undefined], [3, [3, 4], undefined]], folded: [2, 4],
    });
    const rows = [turn(job(1), job(2), job(3), job(4))];
    const separated = { heads: [[1, [1, 2], undefined], [3, [3, 4], undefined]], folded: [2, 4] };
    expect(groups(rows, new Map([[3, 2]]))).toEqual(separated);
    expect(groups(rows, new Map(), new Set([3, 4]))).toEqual(separated);
    expect(groups([turn(job(1), calls(2, `Done.`))], new Map([[2, 1]]))).toEqual({ heads: [], folded: [] });
});

it(`steps over rows the column does not draw, so a run compacted between its rows stands as one band`, () => {
    // A thought and its calls, with no words, between each compaction a long run makes (the record of cub-qzma).
    const thought = (id: number): ChatMessage => ({ ...calls(id), thinking: `Looking at ${id}` });
    const compacted = (id: number): ChatMessage => ({ id, role: `notice`, text: `Context compacted to free up space.`, noticeCode: { code: `compacted` } });
    const rows = [turn(thought(1), compacted(2), thought(3), compacted(4), thought(5), compacted(6), calls(7, `Found it.`))];
    const onReceipt = (message: ChatMessage): boolean => message.noticeCode?.code === `compacted`;
    // Counted as rows, each compaction keeps the bands on either side apart: four bands, back to back.
    expect(groups(rows)).toEqual({ heads: [], folded: [] });
    expect(groups(rows, new Map(), new Set(), undefined, onReceipt)).toEqual({ heads: [[1, [1, 3, 5], 7]], folded: [3, 5] });
    // A fork mark keeps the unseen row's place in the column, so it still splits there.
    expect(groups(rows, new Map([[4, 3]]), new Set(), undefined, onReceipt)).toEqual({
        heads: [[1, [1, 3], undefined], [5, [5], 7]], folded: [3],
    });
});

describe(`bandsOf`, () => {
    const NEVER = (): boolean => false;
    const ALWAYS = (): boolean => true;
    // Rows with a moment to say, a minute apart by their ids, as the sandbox stamps them.
    const stamped = (row: ChatMessage): ChatMessage => ({ ...row, openedAt: row.id * 60_000 });
    const words = (id: number): ChatMessage => ({ id, role: `assistant`, text: `Done.` });
    const sent = (id: number): ChatMessage => ({ id, role: `user`, text: `Main's CI failed` });
    // Each band as the row that draws it and the row it leads to, `!` where it may say no time at rest.
    const bands = (rows: readonly ChatMessage[], host: Partial<BandsHost> = {}, cuts = new Map<number, number>()): string[] => {
        const turns = [turn(...rows.map(stamped))];
        const { live, unseen = NEVER, folds = ALWAYS } = host;
        return bandsOf(turns, stepGroupsOf(turns, cuts, new Set(), live, unseen), { live, unseen, folds }).map(
            (band) => `${band.on}>${band.ledTo.id}${band.crowded ? `!` : ``}`,
        );
    };

    it(`leads a row of calls to the words in the row under it, as it does to words of its own`, () => {
        expect(bands([calls(1), words(2), calls(3), words(4), calls(5, `Third.`), words(6)])).toEqual([`1>2`, `3>4`, `5>5`]);
        expect(bands([job(1), words(2), job(3), calls(4), words(5)])).toEqual([`1>2`, `3>5`]);
        expect(bands([job(1), calls(2, `Done.`), words(3)])).toEqual([`1>2`]);
    });

    it(`leads through what is not drawn, and to nothing past a line that is`, () => {
        const synced: ChatMessage = { id: 2, role: `notice`, text: `Rebased mid-turn` };
        expect(bands([calls(1), synced, words(3)], { unseen: (message) => message.id === 2 })).toEqual([`1>3`]);
        expect(bands([calls(1), synced, words(3)])).toEqual([`1>1`]);
        expect(bands([job(1), calls(2)])).toEqual([`1>2`]);
    });

    it(`leads to a row still being written from its first word, never to an empty one`, () => {
        expect(bands([calls(1), { ...words(2), text: `` }], { live: 2 })).toEqual([`1>1`]);
        expect(bands([calls(1), words(2)], { live: 2 })).toEqual([`1>2`]);
        // Its own steps so far shimmer and say no time, so the band above them keeps its own.
        expect(bands([calls(1), calls(2)], { live: 2 })).toEqual([`1>1`, `2>2`]);
    });

    it(`keeps a band quiet where a time it did not lead to may stand right under it`, () => {
        expect(bands([calls(1), sent(2), words(3)])).toEqual([`1>1!`]);
        expect(bands([calls(1), calls(2, `Done.`)], {}, new Map([[2, 1]]))).toEqual([`1>1!`, `2>2`]);
    });

    it(`leaves the rows of a group that does not stand as its band to themselves`, () => {
        expect(bands([job(1), calls(2), calls(3, `Done.`)], { folds: NEVER })).toEqual([`3>3`]);
    });
});

it(`preserves a job's context notes as their own row`, () => {
    const withNotes = { ...job(2), notes: [{ title: `Context`, text: `Read this first` }] };
    expect(groups([turn(job(1), withNotes, job(3), job(4))])).toEqual({
        heads: [[3, [3, 4], undefined]], folded: [4],
    });
});

it(`folds only with tool calls hidden and every job over`, () => {
    const group = stepGroupsOf([turn(job(1), calls(2))], new Map(), new Set()).heads.get(1)!;
    const over = [{ id: `job-1`, label: `Check 1`, session: `s`, startedAt: 1000, endedAt: 2000, exitCode: 0 }];
    expect(stepsFold(group, over, false)).toBe(true);
    expect(stepsFold(group, undefined, false)).toBe(true);
    expect(stepsFold(group, over, true)).toBe(false);
    expect(stepsFold(group, [{ id: `job-1`, label: `Check 1`, session: `s`, startedAt: 1000 }], false)).toBe(false);
});

// An agent on this computer asks about every call, and each yes stood in the chat as a card of its own (2026-12-22).
it(`groups the calls allowed on a card with the steps around them, and leaves a refused or waiting one standing`, () => {
    const asked = (id: number, status: `allowed` | `everything` | `denied` | `pending`, call: string | undefined = `tool-${id}`): ChatMessage => ({
        ...calls(id), permission: { requestId: `ask-${id}`, toolName: `Bash`, status, ...(call === undefined ? {} : { call }) },
    });
    const folds = (row: ChatMessage) => groups([turn(job(1), row, job(3))]).folded;

    expect(folds(asked(2, `allowed`))).toEqual([2, 3]);
    expect(folds(asked(2, `everything`))).toEqual([2, 3]);
    expect(folds(asked(2, `denied`))).toEqual([]);
    expect(folds(asked(2, `pending`))).toEqual([]);
    // One that names no call, or a call whose step is not in the row, has nothing else to say it was made.
    expect(folds({ ...asked(2, `allowed`), permission: { requestId: `ask-2`, toolName: `Bash`, status: `allowed` } })).toEqual([]);
    expect(folds(asked(2, `allowed`, `tool-9`))).toEqual([]);
});
