import "@intentic/testing/dom";
import { menuPresses, quickOf, QUICK_MOST } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { fleetAgent } from "../../../testing/fleetAgent";
import type { FleetAgent } from "../useAgents-fleet";
import { useVocabulary } from "../../../workbench/views/vocabulary";
import { type AgentMenuActions, type AgentMenuFacts, agentMenuItems } from "./agentMenu";

// The one menu every surface draws for an agent: which rows the reader may press, and what each press answers.

const ME = `ada@acme.dev`;
const card = (over: Partial<FleetAgent> = {}): FleetAgent => fleetAgent(`a1`, { branch: `agent/a1`, ...over });
const facts = (over: Partial<AgentMenuFacts> = {}): AgentMenuFacts => ({ here: true, canShip: true, may: () => true, ...over });
const actions = () => ({
    land: jest.fn(),
    undo: jest.fn(),
    followUp: jest.fn(),
    startFresh: jest.fn(),
    share: jest.fn(),
    copySessionName: jest.fn(),
    settings: jest.fn(),
    claim: jest.fn(),
    tellWhenDone: jest.fn(),
    follow: jest.fn(),
    sendBooked: jest.fn(),
    stopAll: jest.fn(),
    stopWatching: jest.fn(),
    restore: jest.fn(),
    archive: jest.fn(),
    viewChanges: jest.fn(),
    rename: jest.fn(),
    react: jest.fn(),
    handOver: jest.fn(),
    discard: jest.fn(),
    close: jest.fn(),
}) satisfies Required<AgentMenuActions>;
const rows = (items: readonly MenuItem[]): string[] => menuPresses(items).map((item) => String(item.label));
const find = (items: readonly MenuItem[], label: string): MenuItem | undefined => menuPresses(items).find((item) => item.label === label);
const press = (item: MenuItem | undefined): void => void item?.command?.({ originalEvent: new Event(`click`), item });

const SETTINGS = t(`agents.conversationSettings.open`);
const DISCARD = t(`ui.action.discard`);
const labels = (over: Partial<FleetAgent>, given: Partial<AgentMenuFacts>, act: AgentMenuActions = actions()): string[] => rows(agentMenuItems(card(over), facts(given), act));

// Reaching a route the reader is refused, or another box's fleet through this one's store, is a press that only fails.
it(`offers no row the reader may not press`, () => {
    const all = { me: ME, shared: true };
    expect(labels({}, all)).toEqual(expect.arrayContaining([SETTINGS, t(`agents.agentSessionMenu.claim`), t(`agents.agentsView.archive`), DISCARD]));
    expect(labels({}, { ...all, canShip: false, may: () => false })).toEqual([
        t(`ui.action.rename`),
        t(`agents.agentReactions.react`),
        t(`shared.share`),
        t(`agents.agentSessionMenu.copyName`),
    ]);
    const elsewhere = labels({}, { ...all, here: false });
    for (const label of [SETTINGS, t(`agents.agentSessionMenu.claim`), t(`agents.agentsView.archive`), DISCARD]) {
        expect(elsewhere).not.toContain(label);
    }
});

// 2026-12-29: sixteen rows on a working card, "too large, bloated and hard to use". The strip is one line of it, and what
// grows with accounts, checks and owners is behind a row.
it(`stays within a glance on the card with the most to offer`, () => {
    const everything: Partial<FleetAgent> = {
        status: `running`,
        diff: { files: 2, insertions: 4, deletions: 1 },
        subagents: { running: 2, total: 5 },
        watches: [{ id: `w`, note: `CI on main passes`, intervalSeconds: 60, deadlineAt: 9_999 }],
        next: { kind: `room` },
        owner: { email: `ola@acme.dev`, since: 1 },
    };
    const items = agentMenuItems(card(everything), facts({ me: ME, shared: true, accounts: () => [{ key: `a`, label: `a` }, { key: `b`, label: `b` }] }), actions(), {
        lead: [{ label: `Open chat` }],
    });
    expect(items.filter((item) => item.separator !== true).length).toBeLessThanOrEqual(10);
    expect(quickOf(items[0]!)!.length).toBeLessThanOrEqual(QUICK_MOST);
});

// 2026-12-29: `wheel-ewwg`, made on another machine, had no fresh session to offer and was the very chat to follow up.
it(`offers a follow-up on work filed away or made elsewhere, where no fresh session can start`, () => {
    const followUp = t(`agents.agentSessionMenu.followUp`);
    for (const over of [{ archivedAt: 1 }, { runner: `omen` }, { status: `running` }] satisfies Partial<FleetAgent>[]) {
        expect(labels(over, {})).toContain(followUp);
    }
    for (const [over, given] of [[{ status: `draft` }, {}], [{}, { here: false }], [{}, { computer: true }], [{}, { may: () => false }]] satisfies [Partial<FleetAgent>, Partial<AgentMenuFacts>][]) {
        expect(labels(over, given)).not.toContain(followUp);
    }
});

// The worktree a discard drops is the running turn's.
it(`offers no discard while the turn runs, nor a land of filed or unready work`, () => {
    const { land } = useVocabulary().value;
    expect(labels({}, { streaming: true })).not.toContain(DISCARD);
    expect(labels({ status: `ready` }, {})).toContain(land);
    expect(labels({ status: `ready` }, { canShip: false })).not.toContain(land);
    expect(labels({ status: `ready` }, { landDrawn: true })).not.toContain(land);
    expect(labels({ status: `ready`, archivedAt: 1 }, {})).not.toContain(land);
});

// 2026-12-25: a resting orchestrator asked for a land its own next turn was about to make. No card offers that press now,
// so this row is where a reader who wants the work in sooner finds it.
it(`offers to land now what its next turn lands by itself, saying so`, () => {
    const act = actions();
    const { land, landsWithNextTurn } = useVocabulary().value;
    const row = find(agentMenuItems(card({ status: `idle`, landsWithNextTurn: true }), facts(), act), land);
    expect(row?.[`hint`]).toBe(landsWithNextTurn);
    press(row);
    expect(act.land.mock.calls.map(([, chosen]) => chosen)).toEqual([`land`]);
    expect(labels({ status: `idle` }, {})).not.toContain(land);
});

it(`lands again where work left the workspace, and plainly for a retry`, () => {
    const act = actions();
    press(find(agentMenuItems(card({ status: `conflict` }), facts({ landDrawn: true, landRetry: true }), act), t(`agents.agentSessionMenu.tryLandAgain`)));
    press(find(agentMenuItems(card({ landedPresence: { landed: 2, present: 0 } }), facts({ landDrawn: true }), act), useVocabulary().value.landAgain));
    expect(act.land.mock.calls.map(([, chosen]) => chosen)).toEqual([`land`, `reland`]);
});

it(`offers to undo what landed once nothing is at work on it, and still beside Land again when part of it is undone`, () => {
    const undo = t(`agents.undoLanded.menu`);
    const { land, landAgain } = useVocabulary().value;
    const done = { status: `landed`, undoable: true } as const;
    const act = actions();
    press(find(agentMenuItems(card(done), facts(), act), undo));
    expect(act.undo).toHaveBeenCalledTimes(1);
    const undone = { ...done, landedPresence: { landed: 3, present: 2, undone: true } } as const;
    expect(labels(undone, {})).toEqual(expect.arrayContaining([landAgain, undo]));
    // Undone, then asked for differently: what is new is what a land carries, never what was undone with it.
    expect(labels({ ...undone, status: `ready` }, {})).toEqual(expect.arrayContaining([land]));
    expect(labels({ ...undone, status: `ready` }, {})).not.toContain(landAgain);
    for (const never of [{ status: `landed` }, { ...done, status: `running` }, { ...done, status: `landing` }, { ...done, archivedAt: 1 }] as const) {
        expect(labels(never, {})).not.toContain(undo);
    }
    expect(labels(done, { canShip: false })).not.toContain(undo);
});

it(`offers claiming only where it changes whose the session is`, () => {
    const claim = t(`agents.agentSessionMenu.claim`);
    const takeOver = t(`agents.agentSessionMenu.takeOver`);
    const offered = (over: Partial<FleetAgent>, shared: boolean) => labels(over, { me: ME, shared }).filter((label) => label === claim || label === takeOver);
    expect(offered({}, false)).toEqual([]);
    expect(offered({}, true)).toEqual([claim]);
    expect(offered({ owner: { email: `ola@acme.dev`, since: 1 } }, true)).toEqual([takeOver]);
    expect(offered({ owner: { email: ME, since: 1 } }, true)).toEqual([]);
});

it(`offers a press only on a card it can act on`, () => {
    const run = { id: `wfr-1`, name: `spaces`, calls: 13, working: 3, failed: 2, startedAt: 1 };
    const label = { view: t(`agents.agentStatus.viewChanges`), send: t(`chat.chatQueue.sendNow`), stop: t(`agents.cardMenu.stopAll`), archive: t(`agents.agentsView.archive`), restore: t(`ui.action.restore`), close: t(`ui.action.close`) };
    const offered = (over: Partial<FleetAgent>): string[] => {
        const drawn = labels(over, {});
        return Object.entries(label).flatMap(([name, text]) => (drawn.includes(text) ? [name] : []));
    };
    expect(offered({ diff: { files: 1, insertions: 3, deletions: 0 } })).toEqual([`view`, `archive`]);
    expect(offered({})).toEqual([`archive`]);
    // A workflow run starts the next agent as each one stops, with its card at rest.
    expect(offered({ status: `stopped`, scriptRuns: [run] })).toEqual([`stop`, `archive`]);
    expect(offered({ status: `running`, subagents: { running: 2, total: 5 } })).toEqual([`view`, `stop`]);
    expect(offered({ status: `running`, subagents: { running: 0, total: 5 } })).toEqual([`view`]);
    expect(offered({ archivedAt: 9, scriptRuns: [run] })).toEqual([`restore`]);
    expect(offered({ status: `draft` })).toEqual([`close`]);
    // What is booked goes now, unless a turn is already running it past.
    const next = { kind: `send`, at: 9, count: 1 } as const;
    expect(offered({ next })).toEqual([`send`, `archive`]);
    expect(offered({ next: { kind: `land`, after: `b1`, count: 1 } })).toEqual([`send`, `archive`]);
    expect(offered({ next, status: `running` })).toEqual([`view`]);
    expect(offered({ next: { kind: `room` } })).toEqual([`archive`]);
});

// Asked of the one chat somebody waits for, so it is there while an ending is to come, and to take back while it stands.
it(`offers to say when it is done while it is at work, and to take that back`, () => {
    const act = actions();
    const TELL = t(`agents.agentSessionMenu.tellWhenDone`);
    const row = (over: Partial<FleetAgent>, given: Partial<AgentMenuFacts> = { me: ME }): MenuItem | undefined => find(agentMenuItems(card(over), facts(given), act), TELL);
    expect(row({ status: `idle` })).toBeUndefined();
    expect(row({ status: `running` }, {})).toBeUndefined();
    expect(row({ status: `running` }, { me: ME, may: (route) => route !== `agents.tellWhenDone` })).toBeUndefined();
    const going = row({ status: `running` });
    const asked = row({ status: `idle`, tellWhenDone: [ME] });
    expect([going?.[`checked`], asked?.[`checked`]]).toEqual([false, true]);
    press(going);
    press(asked);
    expect(act.tellWhenDone.mock.calls.map(([, on]) => on)).toEqual([true, false]);
});

// The contacts are the reader's own things, so they are one row however many there are, and none where there are none.
it(`offers the contacts a chat can follow behind one row, each checked while it does`, () => {
    const act = actions();
    const FOLLOWS = t(`agents.agentSessionMenu.contacts`);
    const follow = { id: `f-1`, contact: `c-desk`, chat: `a-1`, by: { kind: `person`, email: ME }, createdAt: 1 } as const;
    const contacts = () => [{ id: `c-desk`, name: `desk`, follow }, { id: `c-lab`, name: `lab` }];
    const menu = (over: Partial<FleetAgent>, given: Partial<AgentMenuFacts> = { contacts }) => agentMenuItems(card(over), facts(given), act);
    expect(menu({}, {}).some((item) => item.label === FOLLOWS)).toBe(false);
    expect(menu({}, { contacts: () => [] }).some((item) => item.label === FOLLOWS)).toBe(false);
    expect(menu({ archivedAt: 9 }).some((item) => item.label === FOLLOWS)).toBe(false);
    const row = menu({}).find((item) => item.label === FOLLOWS);
    expect(row?.items?.map((item) => [item.label, item[`checked`]])).toEqual([[`desk`, true], [`lab`, false]]);
    press(row?.items?.[1]);
    expect(act.follow.mock.calls[0]?.[1]).toMatchObject({ id: `c-lab` });
});
