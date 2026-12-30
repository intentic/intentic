import { alternativeOf, FOLLOW_UP_MS, lastSaidAt, routeWake, type WakeSituation, type WakeTarget } from "./wakeRoute";

// Where words said to the agent by name go: on into a conversation only on a clear sign of an exchange under way, a new
// session otherwise, and the switch offered while they wait points at the other of the two. `a` is the last wake's
// conversation, `b` the chat on screen.
const NOW = 1_800_000_000_000;
const target = (id: string, minutesAgo?: number, facts: Partial<WakeTarget> = {}): WakeTarget => ({
    id,
    asking: false,
    running: false,
    lastSaidAt: minutesAgo === undefined ? undefined : NOW - minutesAgo * 6e4,
    answers: true,
    ...facts,
});
const NEW = { kind: `new`, why: `nothing-recent` };
const inThread = (kind: string) => ({ kind, id: `a`, why: `thread` });
const onScreen = (kind: string) => ({ kind, id: `b`, why: `screen` });

test.each<[string, Partial<WakeSituation>, object]>([
    [
        `a new session when asked for one, whatever is under way`,
        { askedForNew: true, thread: target(`a`, 1, { asking: true }) },
        { kind: `new`, why: `asked` },
    ],
    [
        `a card waiting in the last wake's conversation first`,
        { thread: target(`a`, 2, { asking: true }), onScreen: target(`b`, 1, { asking: true }) },
        inThread(`answer`),
    ],
    [`a card waiting on screen`, { onScreen: target(`b`, 3, { asking: true }) }, onScreen(`answer`)],
    // Not to be answered by a call across the room.
    [`not a card asked long ago`, { onScreen: target(`b`, 45, { asking: true }) }, NEW],
    [`the last wake's conversation while recent, whatever is on screen`, { thread: target(`a`, 9), onScreen: target(`b`, 1) }, inThread(`continue`)],
    [`the chat on screen once that one is old`, { thread: target(`a`, 30), onScreen: target(`b`, 4) }, onScreen(`continue`)],
    [`a chat on screen that is working, however old`, { onScreen: target(`b`, 90, { running: true }) }, onScreen(`continue`)],
    [`not a chat just past the follow-up time`, { onScreen: target(`b`, FOLLOW_UP_MS / 60_000) }, NEW],
    [`not an empty one`, { onScreen: target(`b`) }, NEW],
    [
        `the assistant on Home, whatever else is under way`,
        { askedForNew: true, thread: target(`a`, 1), onScreen: target(`b`, 1), assistant: target(`home`) },
        { kind: `continue`, id: `home`, why: `home` },
    ],
    [`the card the assistant waits on, however long`, { assistant: target(`home`, 400, { asking: true }) }, { kind: `answer`, id: `home`, why: `home` }],
    [
        `a new session for another role's name, whatever is under way with this one`,
        { thread: target(`a`, 1, { answers: false }), onScreen: target(`b`, 1, { asking: true, answers: false }) },
        NEW,
    ],
    [`the chat on screen when it is the one called, past the last wake's`, { thread: target(`a`, 1, { answers: false }), onScreen: target(`b`, 4) }, onScreen(`continue`)],
    [`a new session on Home, when it is not the assistant who was called`, { assistant: target(`home`, 1, { answers: false }) }, NEW],
])(`goes to %s`, (_name, facts, route) => {
    expect(routeWake({ now: NOW, askedForNew: false, thread: undefined, onScreen: undefined, assistant: undefined, ...facts })).toEqual(route as never);
});

test.each<[string, Partial<WakeSituation>, object | undefined]>([
    [`a new session for words bound for a conversation`, { onScreen: target(`b`, 1) }, { kind: `new`, why: `asked` }],
    [`the last wake's conversation for words bound for a new one`, { thread: target(`a`, 50), onScreen: target(`b`, 40) }, inThread(`continue`)],
    [`else the chat on screen`, { onScreen: target(`b`, 40) }, onScreen(`continue`)],
    [
        `the assistant on Home, for words bound for another role`,
        { assistant: target(`home`, 1, { answers: false }), thread: target(`a`, 1, { answers: false }) },
        { kind: `continue`, id: `home`, why: `home` },
    ],
    [`nothing where there is no chat`, {}, undefined],
])(`offers %s`, (_name, facts, route) => {
    const situation: WakeSituation = { now: NOW, askedForNew: false, thread: undefined, onScreen: undefined, assistant: undefined, ...facts };
    expect(alternativeOf(routeWake(situation), situation)).toEqual(route as never);
});

test(`reads the newest stamp of either side, skipping unstamped rows`, () => {
    expect([[{ sentAt: 10 }, { openedAt: 30 }, {}], [{ openedAt: 5 }, {}, {}, {}, {}, {}, {}], [{}]].map((rows) => lastSaidAt(rows))).toEqual([
        30,
        5,
        undefined,
    ]);
});
