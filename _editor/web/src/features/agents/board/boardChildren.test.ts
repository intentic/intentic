// The children an agent started, through the real board: they hang under its card as rows instead of standing as
// cards, working ones in sight and settled ones behind a count, and a child asking what only the reader can give moves
// its parent's card to Attention, wearing the ask there and on its own row. The subagents its runtime ran in-process
// ride in the same tray, from the roster. The tray opens only under the card the reader is on, or one whose child is on
// screen; every other card counts its family on itself and keeps only an asking child's row in sight. The fold's rules
// are view/childFold.test.ts; this pins the board's wiring.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import { t } from "@intentic/ui/i18n";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick } from "vue";
import { useChat } from "../../../models/conversations/run/useChat";
import { closeSubagent, subagentOnScreen } from "../../../models/conversations/panel/subagentView";
import { rpcKey } from "../../../lib/queryKeys";
import { queryClient } from "../../../lib/queryPersistence";
import { setAgents } from "../../../models/fleet/useAgents-registry";
import { router } from "../../../router";
import AgentsView from "./AgentsView.vue";
import { IconStub } from "@intentic/ui/testing";

// Same import-time globals boardSelection.test.ts installs: jsdom has no scrollIntoView.
(() => {
    globalThis.Element.prototype.scrollIntoView = function scrollIntoView(): void {};
})();

let app: App | undefined;
const settle = async (): Promise<void> => {
    await nextTick();
    await nextTick();
};
const mountBoard = async (withCorner = false): Promise<HTMLElement> => {
    const el = document.createElement(`div`);
    document.body.appendChild(el);
    app = createApp({ render: () => h(AgentsView, { withCorner }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(router);
    app.use(VueQueryPlugin, { queryClient });
    app.use(PrimeVue);
    app.mount(el);
    await settle();
    return el;
};

beforeEach(async () => {
    localStorage.clear();
    resetSandboxScope();
    await nextTick();
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.replaceChildren();
    queryClient.removeQueries({ queryKey: rpcKey(`system.subagents`) });
    closeSubagent();
});

const NO_ATTENTION = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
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

// Every card on the board, by the name its focus press carries.
const cards = (board: HTMLElement): string[] =>
    [...board.querySelectorAll(`button[aria-label^="Focus agent: "]`)].map((card) => card.getAttribute(`aria-label`) ?? ``);
const tray = (board: HTMLElement): HTMLElement | null =>
    board.querySelector(`[role="group"][aria-label="${t(`agents.childRows.startedBy`, { title: `ship the release` })}"]`);
// The rows of agents that exist: not the fold, nor the dashed stand-ins for children still starting.
const rows = (board: HTMLElement): string[] =>
    [...(tray(board)?.querySelectorAll(`button:not([aria-expanded]):not([data-starting-child])`) ?? [])].map((row) => row.textContent?.replace(/\s+/g, ` `).trim() ?? ``);
const fold = (board: HTMLElement): HTMLButtonElement | null => tray(board)?.querySelector<HTMLButtonElement>(`button[aria-expanded]`) ?? null;
// The reader's press on a card, which rings it and so opens its tray.
const focus = async (board: HTMLElement, title: string): Promise<void> => {
    board.querySelector<HTMLElement>(`[aria-label="Focus agent: ${title}"]`)?.click();
    await settle();
};
// The count a card wears for its family (ChildCount), by the words its hover and label say.
const count = (board: HTMLElement, label: string): string | undefined =>
    board.querySelector(`[role="img"][aria-label="${label}"]`)?.textContent?.trim();

it(`keeps the tray shut under a card the reader is not on, counting its family on the card and keeping an ask in sight`, async () => {
    setAgents(family, 100);
    const board = await mountBoard();

    expect(cards(board)).toEqual([`Focus agent: ship the release`]);
    expect(rows(board)).toEqual([expect.stringMatching(/^rotate the keys/)]);
    expect(fold(board)).toBeNull();
    expect(count(board, t(`agents.childRows.workingCount`, { running: 1, total: 4 }))).toBe(`4`);

    await focus(board, `ship the release`);
    expect(rows(board)).toEqual([expect.stringMatching(/^rotate the keys/), expect.stringMatching(/^port the parser/)]);
    expect(count(board, t(`agents.childRows.workingCount`, { running: 1, total: 4 }))).toBe(`4`);
});

// 2026-11-22, marta: a workflow run kept starting agents under a stopped card, and nothing on the board named it. Its row,
// with its Stop, now heads the tray under any card, the reader on it or not (ScriptRunRow).
it(`names a workflow run its agent started at the head of the tray, with its Stop, under a card the reader is not on`, async () => {
    const run = { id: `wfr-1`, name: `spaces-materialize`, calls: 13, working: 1, failed: 2, phase: `Umowy`, startedAt: 1 };
    setAgents([{ ...lead, status: `stopped`, scriptRuns: [run] }, helper(`port`, { title: `port the parser`, status: `running`, startedAt: 2 })], 100);
    const board = await mountBoard();

    const row = tray(board)?.querySelector(`[data-script-run]`);
    const words = [...(row?.querySelectorAll(`span, button`) ?? [])].filter((el) => el.children.length === 0).map((el) => el.textContent?.trim());
    expect(words).toEqual([`spaces-materialize`, `· Umowy`, t(`agents.familyStop.workflowCounts`, { working: 1, calls: 13 }), t(`ui.action.stop`)]);
    expect(row?.querySelector(`button`)?.getAttribute(`aria-label`)).toBe(t(`agents.familyStop.stop`));
});

it(`counts a family with nothing left at work as its total alone, and leaves no group to announce under a shut tray`, async () => {
    setAgents([lead, helper(`notes`, { title: `write the notes`, updatedAt: 900 })], 100);
    roster([inProcess(`call-scan`, { description: `scan the logs`, status: `completed`, endedAt: 950, activityAt: 950 })]);
    const board = await mountBoard();

    expect(count(board, t(`agents.childRows.startedCount`, { count: 2 }))).toBe(`2`);
    expect(tray(board)).toBeNull();
});

it(`hangs the children under their parent's card, the asking and working ones in sight and settled ones behind a count`, async () => {
    setAgents(family, 100);
    const board = await mountBoard();
    await focus(board, `ship the release`);

    expect(cards(board)).toEqual([`Focus agent: ship the release`]);
    expect(rows(board)).toEqual([expect.stringMatching(/^rotate the keys/), expect.stringMatching(/^port the parser/)]);
    expect(fold(board)?.textContent?.trim()).toBe(t(`agents.childRows.finished`, { count: 2 }));
    expect(fold(board)?.getAttribute(`aria-expanded`)).toBe(`false`);
});

it(`carries a child's ask to Attention on its parent's card, and names the ask on the child's own row`, async () => {
    setAgents(family, 100);
    const board = await mountBoard();

    const attention = board.querySelector(`[data-lane="attention"]`);
    const parent = attention?.querySelector(`[aria-label="Focus agent: ship the release"]`)?.closest(`.session-card`);
    expect(parent?.textContent).toContain(t(`agents.agentStatus.permission`));
    expect(board.querySelector(`[data-lane="active"] [aria-label="Focus agent: ship the release"]`)).toBeNull();
    expect(rows(board)[0]).toContain(t(`agents.agentStatus.permission`));
});

it(`keeps Attention empty for children stopped under a parent still at work, one row per thing they stopped on`, async () => {
    const spent = (id: string): AgentSummary => helper(id, { title: `batch ${id}`, status: `error`, failureCode: `rate_limit`, provider: `codex` });
    setAgents([lead, ...[`b1`, `b2`, `b3`].map(spent), helper(`port`, { title: `port the parser`, status: `running`, startedAt: 2 })], 100);
    const board = await mountBoard();
    await focus(board, `ship the release`);

    expect(board.querySelector(`[data-lane="attention"] button[aria-label^="Focus agent: "]`)).toBeNull();
    const groups = [...(tray(board)?.querySelectorAll(`button[aria-expanded]`) ?? [])].map((row) => row.textContent?.replace(/\s+/g, ` `).trim());
    expect(groups).toEqual([t(`agents.childRows.limitGroup`, { count: 3, provider: providerLabel(`codex`) })]);
    expect(rows(board)).toEqual([expect.stringMatching(/^port the parser/)]);
});

it(`unfolds the settled children on the count, and points the chat at a child from its row`, async () => {
    setAgents(family, 100);
    const board = await mountBoard();
    await focus(board, `ship the release`);

    fold(board)?.click();
    await settle();
    expect(fold(board)?.getAttribute(`aria-expanded`)).toBe(`true`);
    // Each row is its title, then its ask, how long it worked or when it settled.
    expect(rows(board)).toEqual([
        expect.stringMatching(/^rotate the keys/),
        expect.stringMatching(/^port the parser/),
        expect.stringMatching(/^write the notes/),
        expect.stringMatching(/^audit the deps/),
    ]);

    [...(tray(board)?.querySelectorAll<HTMLButtonElement>(`button:not([aria-expanded])`) ?? [])].find((row) => row.textContent?.includes(`audit the deps`))?.click();
    await settle();
    expect(useChat().activeId.value).toBe(`audit`);
});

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

// Which cards are drawn is view/cornerCut.ts's to say; this pins that the board hands it what the trays really take.
it(`draws the same Finished cards as subagents unfold above Usage left, and scrolls the lane only while they outgrow it`, async () => {
    setAgents([{ ...lead, status: `landed`, updatedAt: 2_000 }, agent(`following`), agent(`last`)], 100);
    roster(Array.from({ length: 10 }, (_, at) => inProcess(`call-${at}`, { status: `completed`, endedAt: 950, activityAt: 950 })));
    const board = await mountBoard(true);
    const lane = board.querySelector<HTMLElement>(`[data-lane="finished"]`)!;
    const box = lane.querySelector<HTMLElement>(`:scope > .overflow-clip`)!;
    const units = [...lane.querySelectorAll<HTMLElement>(`[data-fold-unit]`)];
    // Three cards 100 tall and 20 apart in a box of 300, with room for two and a shut tray. The first one's tray is a
    // line, or its ten runs under that line.
    const trayHeight = (): number => (tray(board) === null ? 0 : fold(board)?.getAttribute(`aria-expanded`) === `true` ? 300 : 36);
    const stands = (el: HTMLElement): { top: number; height: number } => {
        const at = units.indexOf(el);
        if (at !== -1) {
            return { top: at === 0 ? 0 : at * 120 + trayHeight(), height: at === 0 ? 100 + trayHeight() : 100 };
        }
        return { top: 0, height: el === box ? 300 : el.matches(`[data-tray], [data-tray-fold]`) ? trayHeight() : 0 };
    };
    for (const [side, read] of [[`offsetTop`, `top`], [`offsetHeight`, `height`]] as const) {
        jest.spyOn(HTMLElement.prototype, side, `get`).mockImplementation(function (this: HTMLElement) {
            return stands(this)[read];
        });
    }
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

it(`carries the subagents its runtime ran in-process in the same tray, and a spawned one the roster files too only once`, async () => {
    setAgents(family, 100);
    roster([
        inProcess(`call-map`, { description: `map the UI` }),
        inProcess(`call-scan`, { description: `scan the logs`, status: `completed`, endedAt: 950, activityAt: 950 }),
        { id: `port`, kind: `spawned`, conversationId: `lead`, agentType: `Codex`, status: `running`, startedAt: 2, activityAt: 2 },
    ]);
    const board = await mountBoard();
    await focus(board, `ship the release`);

    expect(cards(board)).toEqual([`Focus agent: ship the release`]);
    expect(rows(board)).toEqual([
        expect.stringMatching(/^rotate the keys/),
        // Working rows newest started first, as Active orders its cards. Its kind is the title's hover now, not a word on
        // the row (childLook.test.ts asserts it).
        expect.stringMatching(/^port the parser/),
        expect.stringMatching(/^map the UI/),
    ]);
    expect(fold(board)?.textContent?.trim()).toBe(t(`agents.childRows.finished`, { count: 3 }));

    fold(board)?.click();
    await settle();
    expect(rows(board).slice(3)).toEqual([
        expect.stringMatching(/^scan the logs/),
        expect.stringMatching(/^write the notes/),
        expect.stringMatching(/^audit the deps/),
    ]);
});

// It has no chat of its own, so the row's press shows its transcript in its parent's, in the parent's column, and the
// row wears the ring while it is on screen there.
it(`shows an in-process subagent's transcript in its parent's chat from its row`, async () => {
    setAgents([lead], 100);
    roster([inProcess(`call-map`, { description: `map the UI`, model: `claude-opus-x`, effort: `low` })]);
    const board = await mountBoard();
    await focus(board, `ship the release`);

    // What it runs on: the model it was served, right of the title on the row's one line, then its clock, and the tier as
    // the ladder's rungs, whose word is the ladder's label rather than text on the line. Its kind is the title's hover
    // (childLook.test.ts).
    expect(rows(board)).toEqual([expect.stringMatching(/^map the UIClaude Opus X/)]);
    expect(rows(board)[0]?.match(/Claude Opus X/g)).toHaveLength(1);
    expect(tray(board)?.querySelector(`[aria-label="${t(`shared.effort`)}: Low"]`)).not.toBeNull();
    const row = tray(board)?.querySelector<HTMLButtonElement>(`button`);
    row?.click();
    await settle();
    expect(useChat().activeId.value).toBe(`lead`);
    expect(subagentOnScreen.value).toEqual({ parentId: `lead`, id: `call-map` });
    expect(row?.classList.contains(`ui-row-select-on`)).toBe(true);
});

// The view is held per window and only the chat panel prunes it, so a board whose chat is popped out keeps a stale copy
// once the reader moves on: the ring follows what the chat shows, not that copy, and never lands on row and card both.
// The tray stays open while its row wears the ring, though the card no longer does, and shuts once the reader moves on.
it(`rings the subagent's row alone, and lets it go when the chat moves to another card`, async () => {
    setAgents([lead, agent(`other`, { title: `other work`, startedAt: 3 })], 100);
    roster([inProcess(`call-map`, { description: `map the UI` })]);
    const board = await mountBoard();
    const card = (title: string): HTMLElement => board.querySelector<HTMLElement>(`[aria-label="Focus agent: ${title}"]`)!;
    const row = (): HTMLButtonElement | null => tray(board)?.querySelector<HTMLButtonElement>(`button`) ?? null;
    await focus(board, `ship the release`);

    row()?.click();
    await settle();
    expect(row()?.classList.contains(`ui-row-select-on`)).toBe(true);
    expect(card(`ship the release`).closest(`.session-card-on`)).toBeNull();

    card(`other work`).click();
    await settle();
    expect(useChat().activeId.value).toBe(`other`);
    expect(tray(board)).toBeNull();
    expect(card(`other work`).closest(`.session-card-on`)).not.toBeNull();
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

// 2026-11-24, jelly-ymz3: the agents two of an orchestrator's slices started rode its tray as if it had started them.
// They still ride the card their starter rides, and now say whose they are: a step in under the starter's row where it
// is in sight in the same section, else flush with "via" and the starter's title. The tray's name stops saying the card
// started every row in it.
it(`hangs an agent a child started a step in under that child's row, or names the child where its row is not above it`, async () => {
    const grandchild = (id: string, starter: string, over: Partial<AgentSummary>): AgentSummary => agent(id, { startedBy: `agent:${starter}`, ...over });
    setAgents(
        [
            lead,
            helper(`port`, { title: `port the parser`, status: `running`, startedAt: 2 }),
            helper(`notes`, { title: `write the notes`, updatedAt: 900 }),
            grandchild(`grammar`, `port`, { title: `check the grammar`, status: `running`, startedAt: 3 }),
            grandchild(`index`, `notes`, { title: `rebuild the index`, status: `running`, startedAt: 4 }),
        ],
        100,
    );
    const board = await mountBoard();
    await focus(board, `ship the release`);

    expect(tray(board)).toBeNull();
    const named = board.querySelector(`[role="group"][aria-label="${t(`agents.childRows.startedByFamily`, { title: `ship the release` })}"]`);
    const drawn = [...(named?.querySelectorAll(`button:not([aria-expanded])`) ?? [])];
    // Each row as [its title, its starter's words, whether they are drawn rather than read to a screen reader alone, steps in].
    const lines = drawn.map((row) => {
        const via = row.querySelector(`[data-via]`);
        return [
            row.querySelector(`.truncate`)?.textContent?.trim(),
            via?.textContent?.trim() ?? null,
            via === null ? null : !via.classList.contains(`sr-only`),
            row.querySelectorAll(`[data-nest-guide]`).length,
        ];
    });
    expect(lines).toEqual([
        // Its starter settled alone, a row of the settled section below: named, flush.
        [`rebuild the index`, t(`agents.childRows.via`, { title: `write the notes` }), true, 0],
        [`port the parser`, null, null, 0],
        // Right under its starter's row, one step in; its starter named to a screen reader alone.
        [`check the grammar`, t(`agents.childRows.via`, { title: `port the parser` }), false, 1],
        [`write the notes`, null, null, 0],
    ]);
    // The family is counted on the card as before: every agent riding it, started by it or by one of them.
    expect(count(board, t(`agents.childRows.workingCount`, { running: 3, total: 4 }))).toBe(`4`);
});

it(`draws no tray for a card that started nothing`, async () => {
    setAgents([agent(`alone`)], 100);
    const board = await mountBoard();

    expect(cards(board)).toEqual([`Focus agent: agent alone`]);
    expect(board.querySelector(`[role="group"][aria-label="${t(`agents.childRows.startedBy`, { title: `agent alone` })}"]`)).toBeNull();
});
