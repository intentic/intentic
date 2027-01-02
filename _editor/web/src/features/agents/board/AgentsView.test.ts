// What only the board's own wiring can get wrong, through the real board: the rules behind each lane, menu and fold are
// tested as the modules they are (view/tests).
import { waitFor } from "@intentic/testing/bun";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { t } from "@intentic/ui/i18n";
import { openAgentConversation } from "../../../models/conversations/panel/useChat-reveal";
import { useChat } from "../../../models/conversations/run/useChat";
import { useAgents } from "../../../models/fleet/useAgents";
import { rosterHeard, setAgents } from "../../../models/fleet/useAgents-registry";
import { accountsLoaded } from "../../../models/providers/providerAccounts";
import { endpointsLoaded } from "../../../models/providers/providerCatalog";
import { buildIdeas, buildPrompt } from "../../../models/starters/buildIdeas";
import { NO_ATTENTION } from "../../../models/agent-status/agentStatus-lanes";
import { rpcKey } from "../../../lib/queryKeys";
import { queryClient } from "../../../lib/queryPersistence";
import { fleetAgent } from "../../../testing/fleetAgent";
import { cardPress, cardsIn, dealt, freshBoards, mountBoard, redrawn, scrolledTo, settle } from "../../../testing/mountedBoard";

beforeEach(() => localStorage.clear());
freshBoards();

const landed = (at: number, over: Partial<AgentSummary> = {}): AgentSummary => ({
    id: `a${at}`,
    title: `agent ${at}`,
    status: `landed`,
    provider: `claude`,
    harness: `native`,
    updatedAt: 10_000 - at,
    attention: NO_ATTENTION,
    ...over,
});
const seed = (count: number): void => setAgents(Array.from({ length: count }, (_, at) => landed(at)), 100);
const newest = (count: number): string[] => Array.from({ length: count }, (_, at) => `agent ${at}`);

// The Finished lane draws a window of its newest; without the pin a chat reading an older one has no ring anywhere.
it(`keeps the card the docked chat reads in sight however far down it is, and scrolls to it unless it was pressed here`, async () => {
    seed(10);
    const board = await mountBoard();
    // A tab click, a history row, a link: they all land here.
    const openFromOutside = async (at: number): Promise<void> => {
        openAgentConversation({ id: `a${at}`, provider: `claude`, harness: `native`, title: `agent ${at}` });
        await settle();
    };
    const window = cardsIn(board, `finished`);
    expect(window).toEqual(newest(window.length));
    expect(window).not.toContain(`agent 8`);

    await openFromOutside(8);
    expect(cardsIn(board, `finished`)).toEqual([...window, `agent 8`]);
    expect(scrolledTo.at(-1)).toBe(`agent 8`);

    // Clicking down the lane to skim is the board's cheapest gesture; scrolling under each press would fight it.
    scrolledTo.length = 0;
    cardPress(board, `agent 0`).click();
    await settle();
    expect([cardsIn(board, `finished`), scrolledTo]).toEqual([window, []]);

    // That press was one selection, not a claim forever.
    await openFromOutside(3);
    await openFromOutside(0);
    expect(scrolledTo).toEqual([`agent 3`, `agent 0`]);
});


it(`stands a running batch under Working and above Up next, folded to its counts until opened`, async () => {
    const roster = [
        landed(0, { status: `running`, title: `working agent` }),
        landed(1, { status: `landed`, title: `booked agent`, next: { kind: `send`, at: Date.now() + 3_600_000 } as never }),
    ];
    const batch = {
        id: `tracked`,
        title: `Tracked changes`,
        batch: 5,
        order: `oldest`,
        pace: { kind: `daily` as const, at: `08:40` },
        counts: { waiting: 738, working: 5, done: 52, nothing: 195, ask: 0 },
        groups: [{ name: `main`, waiting: 738 }],
        months: [],
        batchNow: [{ id: `b1`, title: `Fix shell on Windows`, state: `working` as const, at: 1, tries: 0 }],
        standing: { kind: `running` as const, settled: 0, of: 1, last: false },
    };
    setAgents(roster, 100);
    queryClient.setQueryData(rpcKey(`backlogs.list`), { backlogs: [batch] });
    const board = await mountBoard();
    const backlogBox = await waitFor(() => {
        const box = board.querySelector(`[data-backlog-running]`);
        expect(box).not.toBeNull();
        return box!;
    });
    const workingUnit = cardPress(board, `working agent`).closest(`[data-fold-unit]`)!;
    const upNext = [...board.querySelectorAll(`[data-lane-panel]`)].find((el) => el.textContent?.includes(t(`agents.activeGroups.next`)));
    expect(upNext?.textContent).toContain(t(`agents.activeGroups.next`));
    expect(backlogBox.textContent).toContain(`52 done`);
    expect(backlogBox.textContent).not.toContain(`Fix shell on Windows`);
    const plate = backlogBox.querySelector(`[data-fold-open]`)!;
    expect(plate.getAttribute(`data-fold-open`)).toBe(`false`);
    // Document order: working turn, then the running batch, then Up next.
    expect(workingUnit.compareDocumentPosition(backlogBox) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(backlogBox.compareDocumentPosition(upNext!) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    // One press on its head opens the batch's items in place.
    (backlogBox.querySelector(`button[aria-expanded]`) as HTMLElement).click();
    await settle();
    expect(backlogBox.textContent).toContain(`Fix shell on Windows`);
    expect(plate.getAttribute(`data-fold-open`)).toBe(`true`);
});

it(`adds a column when the modifier says so, and collapses the split to the one card clicked without it`, async () => {
    seed(3);
    const board = await mountBoard();
    const press = async (at: number, altKey: boolean): Promise<void> => {
        cardPress(board, `agent ${at}`).dispatchEvent(new MouseEvent(`click`, { bubbles: true, altKey }));
        await settle();
    };
    await press(2, false);
    await press(0, true);
    expect(useChat().panes.value).toEqual([`a2`, `a0`]);
    await press(1, false);
    expect(useChat().panes.value).toEqual([`a1`]);
    // The cards that left the screen stay open; one click in the rail brings either back.
    expect(useChat().conversations.value.map((open) => open.conversationId)).toEqual(expect.arrayContaining([`a0`, `a1`, `a2`]));
});

// The roster ticks about once a second per running turn, and a word typed into a chat moves the board too: with cards in
// several lanes and groups, every one of them was drawn again at each.
it(`draws again only the card that moved, over a board of several lanes`, async () => {
    const roster = [landed(0), landed(1, { status: `running` }), landed(2, { status: `running` }), landed(3), landed(4, { attention: { ...NO_ATTENTION, conflict: true } })];
    setAgents(roster, 100);
    const board = await mountBoard();
    expect(cardsIn(board, `active`)).toHaveLength(2);
    redrawn.length = 0;

    setAgents(roster.map((agent) => (agent.id === `a1` ? { ...agent, title: `agent one` } : agent)), 101);
    await settle();
    expect([...new Set(redrawn)]).toEqual([`agent one`]);

    redrawn.length = 0;
    useChat().active.value.draft.value = `a word`;
    await settle();
    // The chat typed into stands on the board as a card of its own, still unnamed.
    expect(redrawn.filter((title) => title !== ``)).toEqual([]);
});

describe(`the card's menu`, () => {
    // Drawn wherever PrimeVue put its overlay; a row's press sits on its link, a strip's on the glyph itself.
    const pressRow = async (label: string): Promise<void> => {
        const row = [...document.querySelectorAll<HTMLElement>(`[role="menubar"] a, [data-menu-quick] button`)].find((each) => each.textContent.trim() === label)!;
        // Rows mount before PrimeVue's enter transition focuses the menu. Let that handoff finish before Rename focuses its field.
        await waitFor(() => expect(document.activeElement).toBe(row.closest(`[role="menubar"]`)));
        row.click();
        await settle();
    };

    it(`opens on the card right-clicked and points the chat at it from Open chat`, async () => {
        seed(3);
        const board = await mountBoard();
        cardPress(board, `agent 2`).dispatchEvent(new MouseEvent(`contextmenu`, { bubbles: true, cancelable: true }));
        await settle();
        await pressRow(t(`agents.agentStatus.openChat`));
        expect(useChat().activeId.value).toBe(`a2`);
    });

    it(`opens from the card's ⋯ as well, and renames the card in place`, async () => {
        seed(1);
        const board = await mountBoard();
        const card = cardPress(board, `agent 0`).closest<HTMLElement>(`.session-card`)!;
        card.querySelector<HTMLElement>(`[data-card-bar] button[aria-label="${t(`ui.action.moreActions`)}"]`)!.click();
        await settle();
        await pressRow(t(`ui.action.rename`));
        const field = card.querySelector<HTMLInputElement>(`input`);
        expect([field?.value, document.activeElement === field]).toEqual([`agent 0`, true]);
    });
});

// The board's motion hides a card's old element while it changes lanes, so a copy left in the archive stood as a blank row.
it(`drops a card a message brought back from the open archive, leaving no blank row`, async () => {
    seed(1);
    useAgents().archived.value = [1, 2].map((at) => fleetAgent(`old${at}`, { title: `old ${at}`, archivedAt: 20_000 - at }));
    const board = await mountBoard();
    board.querySelector<HTMLElement>(`[aria-label^="Open the archive"]`)!.click();
    await dealt(board);
    expect(cardsIn(board, `finished`)).toEqual([`old 1`, `old 2`]);

    setAgents([landed(0), landed(1, { id: `old1`, title: `old 1`, status: `running` })], 101);
    await dealt(board);
    expect([cardsIn(board, `active`), cardsIn(board, `finished`)]).toEqual([[`old 1`], [`old 2`]]);
});

// The first screen most new users see.
it(`asks a new user for a task rather than a sign-in, and a starter fills the composer without sending`, async () => {
    // Heard from, with nothing connected and no agent: until then the board draws its lanes' skeletons.
    rosterHeard.value = accountsLoaded.value = endpointsLoaded.value = true;
    const board = await mountBoard();
    expect(board.textContent).not.toMatch(/Google|sign in/i);

    const [idea] = buildIdeas();
    [...board.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === idea!.label)!.click();
    await settle();
    const { active } = useChat();
    expect(active.value.draft.value).toBe(buildPrompt(idea!.idea));
    expect(active.value.transcript.messages.value).toHaveLength(0);
});

it(`marks an already-selected card as opening when double-clicked to review`, async () => {
    setAgents([landed(0, { branch: `agent/a0`, diff: { files: 1, insertions: 2, deletions: 0 } })], 100);
    const board = await mountBoard();
    const press = cardPress(board, `agent 0`);
    const card = press.closest<HTMLElement>(`.session-card`)!;
    press.click();
    await settle();
    expect([card.classList.contains(`session-card-on`), card.classList.contains(`session-card-opening`)]).toEqual([true, false]);

    card.dispatchEvent(new MouseEvent(`dblclick`, { bubbles: true }));
    await settle();
    expect([card.classList.contains(`session-card-opening`), card.getAttribute(`aria-busy`)]).toEqual([true, `true`]);
});
