import "@intentic/testing/dom";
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
    startFresh: jest.fn(),
    share: jest.fn(),
    copySessionName: jest.fn(),
    exportBundle: jest.fn(),
    claim: jest.fn(),
    notify: jest.fn(),
    tellWhenDone: jest.fn(),
    sendBooked: jest.fn(),
    stopAll: jest.fn(),
    stopWatching: jest.fn(),
    setProceed: jest.fn(),
    avoidAccount: jest.fn(),
    setAutoApprove: jest.fn(),
    restore: jest.fn(),
    archive: jest.fn(),
    viewChanges: jest.fn(),
    rename: jest.fn(),
    react: jest.fn(),
    handOver: jest.fn(),
    discard: jest.fn(),
    close: jest.fn(),
}) satisfies Required<AgentMenuActions>;
const rows = (items: readonly MenuItem[]): string[] => items.map((item) => (item.separator === true ? `—` : String(item.label)));
const find = (items: readonly MenuItem[], label: string): MenuItem | undefined => items.find((item) => item.label === label);
const press = (item: MenuItem | undefined): void => void item?.command?.({ originalEvent: new Event(`click`), item });

const PROCEED = t(`agents.agentSessionMenu.proceedWithoutAsking`);
const ASK_FIRST = t(`agents.agentSessionMenu.askBeforeGoingAhead`);
const NOTIFY = t(`agents.agentSessionMenu.notifyLabel`);
const DISCARD = t(`ui.action.discard`);
const labels = (over: Partial<FleetAgent>, given: Partial<AgentMenuFacts>, act: AgentMenuActions = actions()): string[] => rows(agentMenuItems(card(over), facts(given), act));

// Reaching a route the reader is refused, or another box's fleet through this one's store, is a press that only fails.
it(`offers no row the reader may not press`, () => {
    const all = { me: ME, shared: true };
    expect(labels({}, all)).toEqual(expect.arrayContaining([NOTIFY, PROCEED, t(`agents.autoApprove.mark`), t(`agents.agentSessionMenu.claim`), t(`agents.agentsView.archive`), DISCARD]));
    expect(labels({}, { ...all, canShip: false, may: () => false })).toEqual([
        t(`ui.action.rename`),
        t(`agents.agentReactions.addReaction`),
        t(`chat.chatTabList.share`),
        t(`agents.agentsView.copySessionName`),
    ]);
    const elsewhere = labels({}, { ...all, here: false });
    for (const label of [NOTIFY, PROCEED, t(`agents.agentSessionMenu.claim`), t(`agents.agentsView.archive`), DISCARD]) {
        expect(elsewhere).not.toContain(label);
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

// Choosing the default clears the answer rather than freezing a copy of it, and the current one writes nothing.
it(`writes what reaches the reader only as a departure from their default`, () => {
    const act = actions();
    const choices = (over: Partial<FleetAgent>) => find(agentMenuItems(card(over), facts({ me: ME }), act), NOTIFY)?.items ?? [];
    const took = choices({ startedBy: ME });
    expect(took.map((choice) => choice[`checked`])).toEqual([true, false, false]);
    press(took[2]);
    press(took[0]);
    const quiet = choices({});
    expect(quiet.map((choice) => choice[`checked`])).toEqual([false, false, true]);
    press(quiet[0]);
    expect(act.notify.mock.calls.map(([, level]) => level)).toEqual([`none`, `all`]);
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

it(`checks each account the agent may use, and turns one off or on, only where there is a choice`, () => {
    const act = actions();
    const accounts = [{ key: `claude:main`, label: `main` }, { key: `claude:spare`, label: `spare` }];
    const label = t(`agents.agentSessionMenu.accountsLabel`);
    const listed = (over: Partial<FleetAgent>, given = accounts) => find(agentMenuItems(card(over), facts({ accounts: () => given }), act), label)?.items;
    const rowsOf = listed({ avoidAccounts: [`claude:spare`] }) ?? [];
    expect(rowsOf.map((row) => [row.label, row[`checked`]])).toEqual([[`main`, true], [`spare`, false]]);
    rowsOf.forEach(press);
    expect(act.avoidAccount.mock.calls.map(([, account, avoid]) => [account, avoid])).toEqual([[`claude:main`, true], [`claude:spare`, false]]);
    expect(listed({}, accounts.slice(0, 1))).toBeUndefined();
    expect(listed({ avoidAccounts: [`claude:main`] }, accounts.slice(0, 1))).toHaveLength(1);
});

// Its own answer flips the sandbox's; choosing the sandbox's again clears its own rather than freezing a copy.
it(`turns going ahead without asking either way, clearing back to the sandbox's answer`, () => {
    const act = actions();
    press(find(agentMenuItems(card(), facts(), act), PROCEED));
    press(find(agentMenuItems(card({ proceedWithoutAsking: true }), facts(), act), ASK_FIRST));
    press(find(agentMenuItems(card(), facts({ proceedsByDefault: true }), act), ASK_FIRST));
    expect(act.setProceed.mock.calls.map(([, answer]) => answer)).toEqual([true, null, false]);
});

// The card's own mark says which way the press goes, and every card selected with it goes along.
it(`marks the cards selected with the one pressed, and that one alone from outside the selection`, () => {
    const act = actions();
    const [other, marked] = [fleetAgent(`a2`), card({ autoApprove: `own` })];
    press(find(agentMenuItems(card(), facts({ selected: [card(), other] }), act), t(`agents.autoApprove.markSelected`, { count: 2 })));
    press(find(agentMenuItems(marked, facts({ selected: [marked, other] }), act), t(`agents.autoApprove.unmarkSelected`, { count: 2 })));
    press(find(agentMenuItems(card(), facts({ selected: [other, fleetAgent(`a3`)] }), act), t(`agents.autoApprove.mark`)));
    expect(act.setAutoApprove.mock.calls).toEqual([
        [[`a1`, `a2`], true],
        [[`a1`, `a2`], false],
        [[`a1`], true],
    ]);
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
