// What a press sends and what stands meanwhile: it states an intent rather than flipping whatever the daemon holds.
import "@intentic/testing/dom";
import type { AgentReaction } from "@intentic/sandbox-contract/schemas/agents";
import { mocked } from "@intentic/testing/bun";
import { defineComponent, h, nextTick, ref } from "vue";
import { mounting } from "../../../../testing/mounting";

const reacted = jest.fn(async () => ({}) as never);
const refresh = jest.fn(async () => {});
const notice = ref<string>();

jest.doMock("@intentic/ui", () => ({
    ui: { iconButton: () => ``, chip: () => `` },
    // Draws its slot when open: whether the picker is open is half of what this component does.
    ResponsiveOverlay: defineComponent({
        props: { modelValue: Boolean },
        setup: (props, { slots }) => () => (props.modelValue ? h(`div`, { "data-picker": `` }, slots[`default`]?.()) : null),
    }),
    useDevice: () => ({ mobile: ref(false) }),
}));
jest.doMock("../../../../models/fleet/agentActions", () => ({ reactToAgent: reacted }));
jest.doMock("../../../../models/fleet/useAgents", () => ({ useAgents: () => ({ refresh, notice }) }));
jest.doMock("../../../../models/sandbox/live/fleetAcross", () => ({ refreshAcross: jest.fn() }));
jest.doMock("../../../../client/session/sandboxSession", () => ({ useSandboxSession: () => ({ presentedEmail: ref(`ada@example.com`) }) }));

const { default: AgentReactions } = await import("./AgentReactions.vue");

const onPage = mounting();
const strip = ref<{ open: (from: HTMLElement) => void } | null>(null);
const mount = (reactions?: readonly AgentReaction[], dense = false): HTMLElement => onPage(AgentReactions, { ref: strip, agentId: `a1`, dense, reactions });
afterEach(() => {
    reacted.mockClear();
    refresh.mockClear();
});

const chips = (el: HTMLElement): HTMLButtonElement[] => [...el.querySelectorAll<HTMLButtonElement>(`button[aria-pressed]`)];
const drawn = (el: HTMLElement): string[] => chips(el).map((chip) => `${chip.textContent?.replace(/\s+/g, ``)} ${chip.getAttribute(`aria-pressed`)}`);

const waitForPress = async (el: HTMLElement): Promise<void> => {
    await new Promise((settled) => setTimeout(settled));
    expect(chips(el).some((chip) => chip.disabled)).toBe(false);
};

it(`asks for the reader's own mark off and somebody else's on, drawn before the daemon answers and re-read after`, async () => {
    const el = mount([
        { emoji: `👍`, by: [{ email: `ada@example.com`, at: 1 }, { email: `bob@example.com`, at: 1 }] },
        { emoji: `🎉`, by: [{ email: `bob@example.com`, at: 3 }] },
    ]);
    const answer = Promise.withResolvers<never>();
    mocked(reacted).mockReturnValueOnce(answer.promise);
    chips(el)[0]!.click();
    await nextTick();
    expect(reacted).toHaveBeenLastCalledWith(`a1`, `👍`, false, undefined);
    expect(drawn(el)).toEqual([`👍1 false`, `🎉1 false`]);

    // A refusal takes the mark drawn ahead of it back, and says so.
    answer.reject(new Error(`not yours to mark`));
    await waitForPress(el);
    expect(drawn(el)).toEqual([`👍2 true`, `🎉1 false`]);
    expect([notice.value, refresh.mock.calls.length]).toEqual([`not yours to mark`, 0]);

    chips(el)[1]!.click();
    await waitForPress(el);
    expect(reacted).toHaveBeenLastCalledWith(`a1`, `🎉`, true, undefined);
    expect(refresh).toHaveBeenCalledTimes(1);
});

// A card nobody has marked draws nothing, not an empty box, which would still take the gap of the row it sits in. So the
// press that adds one is the host's, and opens the picker through this.
it(`opens its picker from a button the host owns, on a card drawing no controls of its own`, async () => {
    const el = mount(undefined, true);
    expect(el.children).toHaveLength(0);
    strip.value!.open(document.body);
    await nextTick();
    // Read by label: the DOM stand-in's selectors will not match an astral character.
    [...el.querySelectorAll<HTMLButtonElement>(`[data-picker] button`)].find((button) => button.getAttribute(`aria-label`) === `🎉`)!.click();
    await nextTick();
    expect(reacted).toHaveBeenCalledWith(`a1`, `🎉`, true, undefined);
    // Closed before the answer lands, or the panel covers the very chip the press just made.
    expect(el.querySelector(`[data-picker]`)).toBeNull();
});
