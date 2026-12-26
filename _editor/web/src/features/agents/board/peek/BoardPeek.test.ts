// The board's one hover, over real cards: that only a card's circle raises it, what sends it away, that it is never drawn
// anywhere but in its place, and that it says of a card what the card itself does not.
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

// The DOM here lays no text out, so none of it is cut.
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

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
    const circles = cards.map((el) => el.querySelector<HTMLElement>(`[data-peek-at="facts"]`)!);
    for (const [at, el] of cards.entries()) {
        el.getBoundingClientRect = () => DOMRect.fromRect({ x: 100, y: 200 + at * 120, width: 400, height: 100 });
        circles[at]!.getBoundingClientRect = () => DOMRect.fromRect({ x: 114, y: 214 + at * 120, width: 22, height: 22 });
        for (const spot of el.querySelectorAll(`[data-peek-at]`)) {
            Object.defineProperty(spot, `offsetParent`, { value: page });
        }
    }
    return { board: board.value!, cards, circles, held };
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

it(`is raised by a pointer that stays on a card's circle, and by nothing else on the card`, async () => {
    const { cards, circles } = await boardOf([card(`a`), card(`b`)]);
    await rest(circles[0]!, {}, 100);
    point(cards[0]!.parentElement!);
    await advanceTimersByTimeAsync(1_000);
    expect(peek()).toBeNull();
    await rest(circles[0]!, { pointerType: `touch` });
    expect(peek()).toBeNull();
    for (const el of [cards[0]!, ...cards[0]!.querySelectorAll(`button, [data-card-diff], [data-card-when]`)]) {
        await rest(el, {}, 1_000);
        expect(peek()).toBeNull();
    }
    await rest(circles[0]!);
    expect(peek()).not.toBeNull();
});

// It used to be drawn in the window's corner first and slide across the screen from there.
it(`is in its place from the first it is drawn, and each card's own comes up fresh`, async () => {
    const { circles } = await boardOf([card(`a`), card(`b`)]);
    const drawn: string[] = [];
    const watching = new MutationObserver(() => {
        const el = peek();
        if (el !== null && !el.classList.contains(`invisible`)) {
            drawn.push(el.style.left);
        }
    });
    watching.observe(document.body, { childList: true, subtree: true, attributes: true });
    await rest(circles[0]!);
    const first = peek()!;
    expect(first.style.left).toBe(`100px`);
    expect(first.className).not.toContain(`transition`);
    await rest(circles[1]!, {}, 20);
    expect(peek()).not.toBeNull();
    expect(peek()).not.toBe(first);
    watching.disconnect();
    expect(new Set(drawn)).toEqual(new Set([`100px`]));
});

it(`leaves out what the card says whole, and says what it cuts short or never says`, async () => {
    const agent = card(`a`, { provider: `claude`, model: `claude-opus-5-5`, effort: `high`, costUsd: 51.76, checklist: { done: 2, total: 5 } });
    const { cards, circles } = await boardOf([agent]);
    const facts = (): (string | undefined)[] => [...(peek()?.querySelectorAll<HTMLElement>(`[data-peek-fact]`) ?? [])].map((el) => el.dataset[`peekFact`]);
    await rest(circles[0]!);
    expect(peek()?.querySelector(`[data-peek-title]`)).toBeNull();
    expect(facts()).toEqual(expect.arrayContaining([`progress`, `effort`, `cost`]));
    expect(facts()).not.toContain(`model`);
    expect(facts()).not.toContain(`branch`);
    // A title its card cuts, as a line too narrow for it does.
    point(cards[0]!.parentElement!);
    await advanceTimersByTimeAsync(1_000);
    cards[0]!.querySelector<HTMLElement>(`button[aria-label*="title of a"]`)!.style.visibility = `hidden`;
    await rest(circles[0]!);
    expect(peek()?.querySelector(`[data-peek-title]`)?.textContent).toBe(`title of a`);
});

// A press is a decision about the card: the panel must not come back over what it opened.
it(`goes with a press and stays away until the pointer has left the circle`, async () => {
    const { circles, board } = await boardOf([card(`a`), card(`b`)]);
    await rest(circles[0]!);
    point(circles[0]!, `pointerdown`);
    await nextTick();
    expect(peek()).toBeNull();
    await rest(circles[0]!);
    expect(peek()).toBeNull();
    await rest(board);
    await rest(circles[0]!);
    expect(peek()).not.toBeNull();
});

it.each<[string, (on: Awaited<ReturnType<typeof boardOf>>) => void]>([
    [`Escape`, () => document.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Escape` }))],
    [`a scroll of the lane under it`, ({ board }) => board.dispatchEvent(new Event(`scroll`))],
    [`a card taken in hand`, ({ held }) => (held.value = true)],
])(`goes with %s`, async (_what, act) => {
    const on = await boardOf([card(`a`)]);
    await rest(on.circles[0]!);
    expect(peek()).not.toBeNull();
    act(on);
    await nextTick();
    await nextTick();
    expect(peek()).toBeNull();
});

// Nobody should allow a command they have not seen.
it(`shows the command a permission holds, and where it runs, under the line that asks`, async () => {
    const program: ProgramAsk = { text: `adb shell rm -rf /sdcard/Download/old`, language: `bash`, truncated: false, spans: [], cwd: `/home/me/project` };
    const asking = card(`a`, { status: `awaiting`, attention: { ...NO_ATTENTION, permission: true }, permissionAsk: { requestId: `p1`, ask: `Run this on omen?`, program } });
    const { cards, circles } = await boardOf([asking]);
    await rest(circles[0]!);
    expect(peek()?.textContent ?? ``).not.toContain(program.text);
    await rest(cards[0]!.querySelector(`[data-permission-ask]`)!);
    const shown = peek()?.textContent;
    expect(shown).toContain(program.text);
    expect(shown).toContain(`/home/me/project`);
});

// Its summary may carry more than the reader is meant to be told.
it(`says of a private conversation only whose it is`, async () => {
    const sealed = card(`a`, {
        model: `opus`,
        costUsd: 3,
        diff: { files: 2, insertions: 12, deletions: 3 },
        seal: { sealed: true, readers: [{ email: `jo@acme.dev`, name: `Jo Park` }] },
    });
    const { circles } = await boardOf([sealed]);
    await rest(circles[0]!);
    // Its card says the name and the changes itself.
    expect([...peek()!.querySelectorAll(`dt, dd`)].map((el) => el.textContent)).toEqual([`Email`, `jo@acme.dev`]);
    expect(peek()?.textContent).not.toContain(`title of a`);
});
