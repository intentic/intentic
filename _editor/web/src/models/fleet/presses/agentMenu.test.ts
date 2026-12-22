import "@intentic/testing/dom";
import { t } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { NO_ATTENTION } from "../../agent-status/agentStatus-lanes";
import type { FleetAgent } from "../useAgents-fleet";
import { useVocabulary } from "../../../workbench/views/vocabulary";
import { type AgentMenuActions, type AgentMenuFacts, agentMenuItems, AUTO_APPROVE_ROUTE, NOTIFY_ROUTE, PROCEED_ROUTE } from "./agentMenu";

// Pins the one agent menu every surface draws (the board card, the chat row, the agent page): the agent's rows are the
// same wherever it is drawn, and what a surface hands over or already draws is all that tells them apart.

const ME = `ada@acme.dev`;
const card = (over: Partial<FleetAgent> = {}): FleetAgent => ({
    id: `a1`,
    title: `agent a1`,
    status: `landed`,
    provider: `claude`,
    harness: `native`,
    updatedAt: 1_000,
    attention: NO_ATTENTION,
    open: false,
    unread: false,
    unsent: false,
    branch: `agent/a1`,
    ...over,
});
const facts = (over: Partial<AgentMenuFacts> = {}): AgentMenuFacts => ({ here: true, canShip: true, may: () => true, ...over });
const actions = () => ({
    land: jest.fn(),
    startFresh: jest.fn(),
    share: jest.fn(),
    copySessionName: jest.fn(),
    exportBundle: jest.fn(),
    claim: jest.fn(),
    notify: jest.fn(),
    stopAll: jest.fn(),
    stopWatching: jest.fn(),
    setProceed: jest.fn(),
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
const COPY = t(`agents.agentsView.copySessionName`);

describe(`the one agent menu`, () => {
    // Every row the agent offers, in its groups: the two answers about how it asks stand together, ahead of filing.
    it(`draws the agent's rows in one order, the two answers about asking side by side`, () => {
        const items = agentMenuItems(card(), facts({ me: ME }), actions());
        expect(rows(items)).toEqual([
            t(`ui.action.rename`),
            t(`agents.agentReactions.addReaction`),
            t(`chat.chatTabList.share`),
            COPY,
            t(`agents.agentSessionMenu.bundle`),
            `—`,
            NOTIFY,
            `—`,
            PROCEED,
            t(`agents.autoApprove.mark`),
            `—`,
            t(`agents.agentsView.archive`),
            t(`ui.action.discard`),
        ]);
    });

    // A row whose press opens what only one surface draws (a field, a picker, a dialog, a confirm) is drawn only there.
    it(`leaves out every press the surface does not hand over`, () => {
        const { rename, react, handOver, discard, close, viewChanges, ...shared } = actions();
        const items = agentMenuItems(card({ diff: { files: 1, insertions: 1, deletions: 0 } }), facts({ me: ME, shared: true }), shared);
        for (const label of [t(`ui.action.rename`), t(`agents.agentReactions.addReaction`), t(`agents.agentSessionMenu.handOver`), t(`ui.action.discard`), t(`agents.agentStatus.viewChanges`)]) {
            expect(rows(items)).not.toContain(label);
        }
        expect([rename, react, handOver, discard, close, viewChanges].every((unused) => unused.mock.calls.length === 0)).toBe(true);
    });

    // The agent page draws Land in its header and its name in a chip: the menu says neither again, except a land its own
    // press stood down for (Land again, or a retry once the press became the conflicts' fix).
    it(`leaves the page's own Land and name to the page`, () => {
        const words = useVocabulary().value;
        const ready = card({ status: `ready` });
        expect(rows(agentMenuItems(ready, facts(), actions()))).toContain(words.land);
        expect(rows(agentMenuItems(ready, facts({ landDrawn: true, nameDrawn: true }), actions()))).not.toContain(words.land);
        expect(rows(agentMenuItems(ready, facts({ landDrawn: true, nameDrawn: true }), actions()))).not.toContain(COPY);
        const act = actions();
        const retry = agentMenuItems(card({ status: `conflict` }), facts({ landDrawn: true, landRetry: true }), act);
        press(find(retry, t(`agents.agentSessionMenu.tryLandAgain`)));
        const away = agentMenuItems(card({ landedPresence: { landed: 2, present: 0 } }), facts({ landDrawn: true }), act);
        press(find(away, words.landAgain));
        expect(act.land.mock.calls.map(([, chosen]) => chosen)).toEqual([`land`, `reland`]);
    });

    // What reaches the reader: one row opening onto three answers, the current one checked; the default clears the answer.
    it(`asks what reaches the reader in one row, and clears the answer back to its default`, () => {
        const act = actions();
        const items = agentMenuItems(card({ startedBy: ME }), facts({ me: ME }), act);
        const notify = find(items, NOTIFY);
        expect(notify?.items?.map((choice) => [choice.label, choice[`checked`]])).toEqual([
            [t(`agents.agentSessionMenu.notifyAll`), true],
            [t(`agents.agentSessionMenu.notifyAsks`), false],
            [t(`agents.agentSessionMenu.notifyNone`), false],
        ]);
        press(notify?.items?.[2]);
        press(notify?.items?.[0]);
        expect(act.notify.mock.calls.map(([, level]) => level)).toEqual([`none`]);
        expect(rows(agentMenuItems(card(), facts(), actions()))).not.toContain(NOTIFY);
        expect(rows(agentMenuItems(card(), facts({ me: ME, may: (route) => route !== NOTIFY_ROUTE }), actions()))).not.toContain(NOTIFY);
    });

    // Whose a session is matters only with somebody else on the sandbox (the board's Everyone / Mine rule).
    it(`offers claiming and handing over only on a shared sandbox`, () => {
        const act = actions();
        expect(rows(agentMenuItems(card(), facts({ me: ME }), act))).not.toContain(t(`agents.agentSessionMenu.claim`));
        const shared = agentMenuItems(card(), facts({ me: ME, shared: true }), act);
        expect(rows(shared)).toEqual(expect.arrayContaining([t(`agents.agentSessionMenu.claim`), t(`agents.agentSessionMenu.handOver`)]));
        press(find(shared, t(`agents.agentSessionMenu.claim`)));
        expect(act.claim).toHaveBeenCalledTimes(1);
        const theirs = agentMenuItems(card({ owner: { email: `ola@acme.dev`, name: `Ola`, since: 1 } }), facts({ me: ME, shared: true }), act);
        expect(find(theirs, t(`agents.agentSessionMenu.takeOver`))?.[`hint`]).toBe(t(`agents.agentSessionMenu.takeOverHint`, { name: `Ola` }));
        expect(rows(agentMenuItems(card({ owner: { email: ME, since: 1 } }), facts({ me: ME, shared: true }), act))).not.toContain(t(`agents.agentSessionMenu.takeOver`));
    });

    // Its own answer flips the sandbox's; choosing the sandbox's again clears its own rather than freezing a copy.
    it(`turns going ahead without asking either way, clearing back to the sandbox's answer`, () => {
        const act = actions();
        press(find(agentMenuItems(card(), facts(), act), PROCEED));
        press(find(agentMenuItems(card({ proceedWithoutAsking: true }), facts(), act), ASK_FIRST));
        press(find(agentMenuItems(card(), facts({ proceedsByDefault: true }), act), ASK_FIRST));
        expect(act.setProceed.mock.calls.map(([, answer]) => answer)).toEqual([true, null, false]);
        // Which answer it follows now: the guardrails' for every conversation, or its own.
        expect(find(agentMenuItems(card(), facts(), act), PROCEED)?.[`hint`]).toBe(t(`agents.agentSessionMenu.proceedFollows`));
        expect(find(agentMenuItems(card({ proceedWithoutAsking: true }), facts(), act), ASK_FIRST)?.[`hint`]).toBe(t(`agents.agentSessionMenu.proceedApart`));
        const refused = agentMenuItems(card(), facts({ may: (route) => route !== PROCEED_ROUTE && route !== AUTO_APPROVE_ROUTE }), actions());
        expect(rows(refused)).not.toContain(PROCEED);
        expect(rows(refused)).not.toContain(t(`agents.autoApprove.mark`));
    });

    // A discard drops the worktree the turn writes in, so it waits for the turn; a collaborator is never offered it.
    // Nothing publishes a chat held on this computer, and it has no hard rules or subagents of a sandbox's to speak of.
    it(`offers no Share for an agent on this computer, and says what going ahead means there`, () => {
        const items = agentMenuItems(card(), facts({ computer: true }), actions());
        const hints = items.map((item) => (item as { readonly hint?: string }).hint);

        expect(rows(items)).not.toContain(t(`chat.chatTabList.share`));
        expect(hints).toContain(t(`agents.autoApprove.markHintComputer`));
        expect(hints).not.toContain(t(`agents.autoApprove.markHint`));
    });

    it(`offers a discard only to a maintainer, and not while the turn runs`, () => {
        const discard = t(`ui.action.discard`);
        expect(find(agentMenuItems(card(), facts(), actions()), discard)).toMatchObject({ danger: true });
        expect(rows(agentMenuItems(card(), facts({ streaming: true }), actions()))).not.toContain(discard);
        expect(rows(agentMenuItems(card(), facts({ canShip: false }), actions()))).not.toContain(discard);
    });

    // The surface's own rows go in their places: what opens the agent first, the chat's closes last.
    it(`places a surface's own rows around the agent's`, () => {
        const { rename, react, handOver, discard, ...shared } = actions();
        const items = agentMenuItems(card(), facts({ may: () => false }), shared, {
            lead: [{ label: `Open chat` }],
            place: [{ label: `Open beside` }],
            close: [{ label: `Close` }],
            tail: [[{ label: `Close all` }]],
        });
        expect(rows(items)).toEqual([`Open chat`, `—`, t(`chat.chatTabList.share`), COPY, `—`, `Open beside`, `—`, `Close`, `—`, `Close all`]);
    });
});
