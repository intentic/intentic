// The children an agent started, through the real board: they hang under its card as rows instead of standing as
// cards, working ones in sight and settled ones behind a count, and a child asking what only the reader can give moves
// its parent's card to Attention, wearing the ask there and on its own row. The subagents its runtime ran in-process
// ride in the same tray, from the roster. The tray opens only under the card the reader is on, or one whose child is on
// screen; every other card counts its family on itself and keeps only an asking child's row in sight. The fold's rules
// are view/childFold.test.ts; this pins the board's wiring.
import { waitFor } from "@intentic/testing/bun";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import { t } from "@intentic/ui/i18n";
import { rpcKey } from "../../../lib/queryKeys";
import { queryClient } from "../../../lib/queryPersistence";
import { NO_ATTENTION } from "../../../models/agent-status/agentStatus-lanes";
import { closeSubagent, subagentOnScreen } from "../../../models/conversations/panel/subagentView";
import { useChat } from "../../../models/conversations/run/useChat";
import { setAgents } from "../../../models/fleet/useAgents-registry";
import { cardPress, cardsIn, freshBoards, mountBoard, settle } from "../../../testing/mountedBoard";

beforeEach(() => localStorage.clear());
freshBoards();

const agent = (id: string, over: Partial<AgentSummary> = {}): AgentSummary => ({
    id,
    title: `agent ${id}`,
    status: `landed`,
    provider: `claude`,
    harness: `native`,
    updatedAt: 1_000,
    attention: NO_ATTENTION,
    ...over,
});
const lead = agent(`lead`, { title: `ship the release`, status: `running`, startedAt: 1 });
const helper = (id: string, over: Partial<AgentSummary> = {}): AgentSummary => agent(id, { startedBy: `agent:lead`, ...over });
const family = [
    lead,
    helper(`port`, { title: `port the parser`, status: `running`, startedAt: 2 }),
    helper(`notes`, { title: `write the notes`, updatedAt: 900 }),
    helper(`audit`, { title: `audit the deps`, updatedAt: 800 }),
    helper(`keys`, { title: `rotate the keys`, status: `awaiting`, attention: { ...NO_ATTENTION, permission: true } }),
];

const tray = (board: HTMLElement): HTMLElement | null =>
    board.querySelector(`[role="group"][aria-label="${t(`agents.childRows.startedBy`, { title: `ship the release` })}"]`);
// The rows of agents that exist: not the fold, nor the dashed stand-ins for children still starting.
const rows = (board: HTMLElement): string[] =>
    [...(tray(board)?.querySelectorAll(`button:not([aria-expanded]):not([data-starting-child])`) ?? [])].map((row) => row.textContent?.replace(/\s+/g, ` `).trim() ?? ``);
const fold = (board: HTMLElement): HTMLButtonElement | null => tray(board)?.querySelector<HTMLButtonElement>(`button[aria-expanded]`) ?? null;
// The reader's press on a card, which rings it and so opens its tray.
const focus = async (board: HTMLElement, title: string): Promise<void> => {
    cardPress(board, title).click();
    await settle();
};
// The count a card wears for its family (ChildCount), by the words its hover and label say.
const count = (board: HTMLElement, label: string): string | undefined =>
    board.querySelector(`[role="img"][aria-label="${label}"]`)?.textContent?.trim();

// The roster as the daemon answers it: what each conversation's runtime ran in-process, and the spawned ones filed too.
const roster = (sessions: SubagentSession[]): void => {
    queryClient.setQueryData(rpcKey(`system.subagents`), { sessions });
};
const inProcess = (id: string, over: Partial<SubagentSession> = {}): SubagentSession => ({
    id,
    kind: `subagent`,
    conversationId: `lead`,
    agentType: `Explore`,
    status: `running`,
    startedAt: 1,
    activityAt: 1,
    ...over,
});

it(`keeps the tray shut under a card the reader is not on, counting its family and carrying a child's ask to Attention`, async () => {
    setAgents(family, 100);
    const board = await mountBoard();
    const workers = (): string | undefined => count(board, t(`agents.childRows.workingCount`, { running: 1, total: 4 }));

    // One card for the family, in Attention though its own turn is running, and the ask named on the child's own row.
    expect([cardsIn(board), cardsIn(board, `attention`)]).toEqual([[`ship the release`], [`ship the release`]]);
    expect(rows(board)).toEqual([expect.stringMatching(/^rotate the keys/)]);
    expect(rows(board)[0]).toContain(t(`agents.agentStatus.permission`));
    expect([fold(board), workers()]).toEqual([null, `4`]);

    await focus(board, `ship the release`);
    expect(rows(board)).toEqual([expect.stringMatching(/^rotate the keys/), expect.stringMatching(/^port the parser/)]);
    expect([fold(board)?.textContent?.trim(), workers()]).toEqual([t(`agents.childRows.finished`, { count: 2 }), `4`]);

    fold(board)?.click();
    await settle();
    expect(rows(board).slice(2)).toEqual([expect.stringMatching(/^write the notes/), expect.stringMatching(/^audit the deps/)]);
    [...(tray(board)?.querySelectorAll<HTMLButtonElement>(`button:not([aria-expanded])`) ?? [])].find((row) => row.textContent?.includes(`audit the deps`))?.click();
    await settle();
    expect(useChat().activeId.value).toBe(`audit`);
});

// 2026-11-22, marta: a workflow run kept starting agents under a stopped card, and nothing on the board named it. Its row,
// with its Stop, opens with the card's tray (ScriptRunRow). 2026-12-28: drawn under every card, it read as one more session.
it(`names a workflow run its agent started, with its Stop, in the tray of the card the reader is on and under no other`, async () => {
    const run = { id: `wfr-1`, name: `spaces-materialize`, calls: 13, working: 1, failed: 2, phase: `Umowy`, startedAt: 1 };
    setAgents([{ ...lead, status: `stopped`, scriptRuns: [run] }, helper(`port`, { title: `port the parser`, status: `running`, startedAt: 2 })], 100);
    const board = await mountBoard();
    expect(board.querySelector(`[data-script-run]`)).toBeNull();
    expect(count(board, t(`agents.childRows.workingCount`, { running: 1, total: 1 }))).toBe(`1`);

    await focus(board, `ship the release`);
    const row = tray(board)?.querySelector(`[data-script-run]`);
    expect(row?.textContent).toContain(`spaces-materialize`);
    expect(row?.querySelector(`button`)?.getAttribute(`aria-label`)).toBe(t(`agents.familyStop.stop`));
});

// Which cards are drawn is view/cornerCut.ts's to say; this pins that the board hands it what the trays really take.
it(`draws the same Finished cards as subagents unfold above Usage left, and scrolls the lane only while they outgrow it`, async () => {
    setAgents([{ ...lead, status: `landed`, updatedAt: 2_000 }, agent(`following`), agent(`last`)], 100);
    roster(Array.from({ length: 10 }, (_, at) => inProcess(`call-${at}`, { status: `completed`, endedAt: 950, activityAt: 950 })));
    // Three cards 100 tall and 20 apart in a box of 300, with room for two and a shut tray. The first one's tray is a
    // line, or its ten runs under that line. Laid out before the board mounts, as a page is: the board keeps the corner's
    // height it read first when another chat is opened (cornerHeight.ts holdCorner).
    const page = document.body;
    const unitsDrawn = (): HTMLElement[] => [...page.querySelectorAll<HTMLElement>(`[data-lane="finished"] [data-fold-unit]`)];
    const trayHeight = (): number => (tray(page) === null ? 0 : fold(page)?.getAttribute(`aria-expanded`) === `true` ? 300 : 36);
    const stands = (el: HTMLElement): { top: number; height: number } => {
        const at = unitsDrawn().indexOf(el);
        if (at !== -1) {
            return { top: at === 0 ? 0 : at * 120 + trayHeight(), height: at === 0 ? 100 + trayHeight() : 100 };
        }
        return { top: 0, height: el.matches(`[data-lane="finished"] > [data-lane-box]`) ? 300 : el.matches(`[data-tray], [data-tray-fold]`) ? trayHeight() : 0 };
    };
    for (const [side, read] of [[`offsetTop`, `top`], [`offsetHeight`, `height`]] as const) {
        jest.spyOn(HTMLElement.prototype, side, `get`).mockImplementation(function (this: HTMLElement) {
            return stands(this)[read];
        });
    }
    const board = await mountBoard({ withCorner: true });
    const box = board.querySelector<HTMLElement>(`[data-lane="finished"] > [data-lane-box]`)!;
    const units = unitsDrawn();
    const fitCards = async (): Promise<void> => {
        await settle();
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        await settle();
    };
    const drawn = (): boolean[] => units.map((unit) => unit.style.display !== `none`);

    await focus(board, `ship the release`);
    await fitCards();
    expect(fold(board)?.textContent?.trim()).toBe(`10 finished`);
    expect([drawn(), box.classList.contains(`overflow-clip`)]).toEqual([[true, true, false], true]);

    fold(board)!.click();
    await fitCards();
    expect(rows(board)).toHaveLength(10);
    expect([drawn(), box.classList.contains(`overflow-y-auto`)]).toEqual([[true, true, false], true]);

    fold(board)!.click();
    await fitCards();
    expect([drawn(), box.classList.contains(`overflow-clip`)]).toEqual([[true, true, false], true]);
});

// It has no chat of its own, so the row's press shows its transcript in its parent's column. The view is held per window
// and only the chat panel prunes it, so a board whose chat is popped out keeps a stale copy once the reader moves on: the
// ring follows what the chat shows, and never lands on row and card both.
it(`shows an in-process subagent's transcript in its parent's chat from its row, ringed until the chat moves on`, async () => {
    setAgents([lead, agent(`other`, { title: `other work`, startedAt: 3 })], 100);
    roster([inProcess(`call-map`, { description: `map the UI` })]);
    const board = await mountBoard();
    const ringed = (title: string): boolean => cardPress(board, title).closest(`.session-card-on`) !== null;
    await focus(board, `ship the release`);

    const row = tray(board)?.querySelector<HTMLButtonElement>(`button`);
    row?.click();
    await settle();
    expect(useChat().activeId.value).toBe(`lead`);
    expect(subagentOnScreen.value).toEqual({ parentId: `lead`, id: `call-map` });
    expect([row?.classList.contains(`ui-row-select-on`), ringed(`ship the release`)]).toEqual([true, false]);

    await focus(board, `other work`);
    expect([useChat().activeId.value, tray(board), ringed(`other work`)]).toEqual([`other`, null, true]);
});

// The daemon files a spawned child the moment its parent asks for it, but the fleet holds it only once its first turn
// begins, and a start can wait minutes before that (behind its lane's first child, for a seat, for memory, on the
// owner). Until then a dashed stand-in holds its place in the tray, and the card counts it. Its press shows what it was
// asked and why it waits in its parent's column, as an in-process subagent's row does: it had none until 2026-12-18.
it(`stands in for a spawned child whose first turn has not begun, and gives way to its own row once the fleet holds it`, async () => {
    setAgents([lead], 100);
    const starting = (id: string, description: string, over: Partial<SubagentSession> = {}): SubagentSession => ({
        id,
        kind: `spawned`,
        conversationId: `lead`,
        agentType: `Claude`,
        description,
        status: `pending`,
        startedAt: 2,
        activityAt: 2,
        ...over,
    });
    roster([
        starting(`sub-ws2`, `WS2 near-field veil`, { status: `running` }),
        starting(`sub-ws3`, `WS3 cook models offline`, { summary: `Held: it waits for \`sub-ws2\` to be answered.`, startedAt: 3, activityAt: 3 }),
    ]);
    const board = await mountBoard();
    const standIns = (): (string | null)[] => [...(tray(board)?.querySelectorAll(`[data-starting-child]`) ?? [])].map((row) => row.getAttribute(`aria-label`));

    // Working as the rows read it: the held one waits for WS2, so one of the two is at work.
    expect(count(board, t(`agents.childRows.workingCount`, { running: 1, total: 2 }))).toBe(`2`);
    await focus(board, `ship the release`);
    // Newest asked for first, as working rows are; held ones say so, the rest are starting.
    expect(standIns()).toEqual([`WS3 cook models offline: ${t(`agents.childRows.queued`)}`, `WS2 near-field veil: ${t(`agents.childRows.starting`)}`]);
    expect(rows(board)).toEqual([]);

    const held = tray(board)?.querySelector<HTMLButtonElement>(`[data-starting-child]`);
    held?.click();
    await settle();
    expect(useChat().activeId.value).toBe(`lead`);
    expect(subagentOnScreen.value).toEqual({ parentId: `lead`, id: `sub-ws3` });
    expect(held?.classList.contains(`ui-row-select-on`)).toBe(true);
    closeSubagent();

    setAgents([lead, helper(`sub-ws2`, { title: `WS2 near-field veil`, status: `running`, startedAt: 4 })], 101);
    await settle();
    expect(standIns()).toEqual([`WS3 cook models offline: ${t(`agents.childRows.queued`)}`]);
    expect(rows(board)).toEqual([expect.stringMatching(/^WS2 near-field veil/)]);
    expect(count(board, t(`agents.childRows.workingCount`, { running: 1, total: 2 }))).toBe(`2`);
});

it(`keeps matching subagents tucked behind their parent during search until the parent is selected, and folds finished ones`, async () => {
    const kids = Array.from({ length: 20 }, (_, i) => helper(`k${i}`, { title: `checkout slice ${i}`, updatedAt: 900 - i }));
    setAgents([lead, ...kids, agent(`other`, { title: `checkout banner`, updatedAt: 800 })], 100);
    const board = await mountBoard();
    const field = board.querySelector<HTMLInputElement>(`input[aria-label="${t(`agents.agentsView.filterAgentsByMessages`)}"]`)!;
    const search = async (value: string): Promise<void> => {
        field.value = value;
        field.dispatchEvent(new Event(`input`, { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 60));
        await settle();
    };

    await search(`checkout`);
    await waitFor(() => expect(cardsIn(board)).toEqual([`ship the release`, `checkout banner`]));
    expect(tray(board)).toBeNull();
    expect(count(board, t(`agents.childRows.matchingCount`, { count: 20 }))).toBe(`20`);

    await focus(board, `ship the release`);
    expect(rows(board)).toEqual([]);
    expect(fold(board)?.textContent?.trim()).toBe(t(`agents.childRows.finished`, { count: 20 }));

    fold(board)!.click();
    await settle();
    expect(rows(board)).toHaveLength(20);

    await focus(board, `checkout banner`);
    expect(tray(board)).toBeNull();
    await search(`k7`);
    await waitFor(() => expect(rows(board)).toEqual([expect.stringMatching(/^checkout slice 7/)]));
});
