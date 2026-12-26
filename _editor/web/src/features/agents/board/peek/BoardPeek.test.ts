// The board's one hover, over real cards: what raises it and what sends it away, and that it says of a card what the card
// itself has no room for.
import "@intentic/testing/dom";
import type { ProgramAsk } from "@intentic/sandbox-contract/events/requests";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { defineComponent, h, nextTick, type Ref, ref } from "vue";
import { NO_ATTENTION } from "../../../../models/agent-status/agentStatus-lanes";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { fleetAgent } from "../../../../testing/fleetAgent";
import { mounting } from "../../../../testing/mounting";

// A reader the daemon takes every press from, so the peek may show a command.
jest.doMock("../../../../client/sandbox/access/useAccess", () => ({
    useAccess: () => ({ known: { value: true }, tier: { value: `owner` }, can: () => true, refusal: () => undefined, holds: () => true }),
}));

const { default: AgentCard } = await import("../cards/AgentCard.vue");
const { default: BoardPeek } = await import("./BoardPeek.vue");
const { router } = await import("../../../../router/index");

const onPage = mounting();
const card = (id: string, over: Partial<FleetAgent> = {}): FleetAgent => fleetAgent(id, { title: `title of ${id}`, branch: `agent/${id}`, ...over });

// Two cards beside each other in a lane, on a board whose layout is played, as the DOM here lays nothing out.
const boardOf = async (agents: readonly FleetAgent[]) => {
    const board: Ref<HTMLElement | undefined> = ref();
    const held = ref(false);
    const page = onPage(
        defineComponent(() => () => [
            h(`div`, { ref: (el) => (board.value = el as HTMLElement), "data-lane-box": `` }, agents.map((agent) => h(AgentCard, { key: agent.id, agent }))),
            h(BoardPeek, { board: board.value, held: held.value }),
        ]),
        {},
        { plugins: [(app) => app.use(router)] },
    );
    await nextTick();
    const cards = [...page.querySelectorAll<HTMLElement>(`[data-peek]`)];
    for (const [at, el] of cards.entries()) {
        el.getBoundingClientRect = () => DOMRect.fromRect({ x: 100, y: 100 + at * 120, width: 400, height: 100 });
        Object.defineProperty(el, `offsetParent`, { value: page });
    }
    board.value!.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width: 1000, height: 700 });
    return { board: board.value!, cards, held };
};

const peek = (): HTMLElement | null => document.body.querySelector(`[data-board-peek]`);
const point = (el: Element, type = `pointermove`, init: PointerEventInit = {}): void =>
    void el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: `mouse`, ...init }));
const rest = async (el: Element, init: PointerEventInit = {}, ms = 500): Promise<void> => {
    point(el, `pointermove`, init);
    await advanceTimersByTimeAsync(ms);
    await nextTick();
};

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it(`is raised by a pointer that stays, not by one that crosses, and never by a finger`, async () => {
    const { cards } = await boardOf([card(`a`), card(`b`)]);
    await rest(cards[0]!, {}, 100);
    point(cards[0]!.parentElement!);
    await advanceTimersByTimeAsync(1_000);
    expect(peek()).toBeNull();
    await rest(cards[0]!, { pointerType: `touch` });
    expect(peek()).toBeNull();
    await rest(cards[0]!);
    expect(peek()?.querySelector(`[data-peek-title]`)?.textContent).toBe(`title of a`);
    expect(peek()?.querySelector(`[data-peek-fact="branch"]`)?.textContent).toContain(`agent/a`);
});

it(`goes along to the next card at once, as the one panel`, async () => {
    const { cards } = await boardOf([card(`a`), card(`b`)]);
    await rest(cards[0]!);
    const panel = peek();
    await rest(cards[1]!, {}, 20);
    expect(peek()?.textContent).toContain(`title of b`);
    expect(peek()).toBe(panel);
});

it(`lights what the mark under the pointer stands for`, async () => {
    const { cards } = await boardOf([card(`a`, { provider: `claude`, model: `opus` })]);
    const lit = (): (string | undefined)[] => [...(peek()?.querySelectorAll<HTMLElement>(`[data-peek-facts] [data-lit]`) ?? [])].map((el) => el.dataset[`peekFact`]);
    await rest(cards[0]!);
    expect(lit()).toEqual([]);
    await rest(cards[0]!.querySelector(`[data-fact="model"]`)!);
    expect(lit()).toEqual([`model`]);
});

// A press is a decision about the card: the panel must not come back over what it opened.
it(`goes with a press and stays away until the pointer has left that card`, async () => {
    const { cards, board } = await boardOf([card(`a`), card(`b`)]);
    await rest(cards[0]!);
    point(cards[0]!, `pointerdown`);
    await nextTick();
    expect(peek()).toBeNull();
    await rest(cards[0]!);
    expect(peek()).toBeNull();
    await rest(board);
    await rest(cards[0]!);
    expect(peek()?.textContent).toContain(`title of a`);
});

it.each<[string, (on: Awaited<ReturnType<typeof boardOf>>) => void]>([
    [`Escape`, () => document.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Escape` }))],
    [`a scroll of the lane under it`, ({ board }) => board.dispatchEvent(new Event(`scroll`))],
    [`a card taken in hand`, ({ held }) => (held.value = true)],
])(`goes with %s`, async (_what, act) => {
    const on = await boardOf([card(`a`)]);
    await rest(on.cards[0]!);
    expect(peek()).not.toBeNull();
    act(on);
    await nextTick();
    await nextTick();
    expect(peek()).toBeNull();
});

// Nobody should allow a command they have not seen.
it(`shows the command a permission holds, and where it runs`, async () => {
    const program: ProgramAsk = { text: `adb shell rm -rf /sdcard/Download/old`, language: `bash`, truncated: false, spans: [], cwd: `/home/me/project` };
    const asking = card(`a`, { status: `awaiting`, attention: { ...NO_ATTENTION, permission: true }, permissionAsk: { requestId: `p1`, ask: `Run this on omen?`, program } });
    const { cards } = await boardOf([asking]);
    await rest(cards[0]!);
    const shown = peek()?.querySelector(`[data-command-peek]`)?.textContent;
    expect(shown).toContain(program.text);
    expect(shown).toContain(`/home/me/project`);
});

// Its summary may carry more than the reader is meant to be told.
it(`says of a private conversation only whose it is and what it changed`, async () => {
    const sealed = card(`a`, {
        model: `opus`,
        diff: { files: 2, insertions: 12, deletions: 3 },
        seal: { sealed: true, readers: [{ email: `jo@acme.dev`, name: `Jo Park` }] },
    });
    const { cards } = await boardOf([sealed]);
    await rest(cards[0]!);
    const facts = [...peek()!.querySelectorAll<HTMLElement>(`[data-peek-fact]`)].map((el) => el.dataset[`peekFact`]);
    expect(facts).toEqual([`owner`, `changes`]);
    expect(peek()?.textContent).not.toContain(`title of a`);
});
