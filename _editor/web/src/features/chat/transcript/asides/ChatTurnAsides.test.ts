import "@intentic/testing/dom";
import type { TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import { waitFor } from "@intentic/testing/bun";
import { nextTick } from "vue";
import { useToolCalls } from "../../../../models/conversations/tools/useToolCalls";
import { mounting } from "../../../../testing/mounting";
import { scrollersUnderShut } from "../../../../testing/scrollersUnderShut";
import { shownText } from "../../../../testing/shownText";
import ChatTurnAsides from "./ChatTurnAsides.vue";

type Row = NonNullable<InstanceType<typeof ChatTurnAsides>[`$props`][`row`]>;

// What an assistant row thought and ran, as one press on the spine: shut until the reader opens it, live or not, since a
// row that unfolded itself would move the one being read.

const { showToolCalls } = useToolCalls();
const mount = mounting();
const THOUGHT = `The tile already renders a status dot, so the badge should reuse that lane.`;
const READ: TranscriptTool = { id: `t1`, name: `Read`, category: `read`, status: `completed`, target: `a.ts` };
const draw = (props: { thinking?: string; tools?: TranscriptTool[]; live?: boolean; merged?: `shut` | `open` | `open-last`; row?: Row }) => {
    const element = mount(ChatTurnAsides, { live: false, ...props });
    const controls = (): HTMLButtonElement[] => [...element.querySelectorAll<HTMLButtonElement>(`.chat-spine-node, .chat-spine-wash`)];
    const press = async (button: HTMLElement | undefined): Promise<void> => {
        button!.click();
        await nextTick();
    };
    const always = (): HTMLButtonElement | undefined =>
        [...element.querySelectorAll<HTMLButtonElement>(`button`)].find((button) => button.textContent?.trim() === `Always show steps`);
    return { element, controls, press, always };
};

beforeEach(() => (showToolCalls.value = false));

it.each([false, true])(`stands one control for the thought and the calls, which opens and shuts both (live: %p)`, async (live) => {
    const { element, controls, press } = draw({ thinking: THOUGHT, tools: [READ], live });
    expect(controls()).toHaveLength(1);
    expect(shownText(element)).not.toContain(THOUGHT);
    // Not text worth the page's weight: absent until pressed, and gone again once shut.
    expect(element.textContent).not.toContain(`a.ts`);

    await press(controls()[0]);
    expect(controls()).toHaveLength(1);
    expect(shownText(element)).toContain(THOUGHT);
    expect(element.textContent).toContain(`a.ts`);

    await press(controls()[0]);
    expect(shownText(element)).not.toContain(THOUGHT);
    await waitFor(() => expect(element.textContent).not.toContain(`a.ts`));
    // A box that scrolled under a shut thought made Chromium paint the composer mid-pane for the rest of the turn.
    expect(scrollersUnderShut(element)).toEqual([]);
});

// A transcript's times stand on the bands it already draws, never on a line of their own: at rest on a marked one, and kept
// for a pointer (`.chat-clock`) on any other. A run still going has led to no words yet, so there is no time to say.
it(`says the time its words came on its band, once the run is over`, () => {
    const row: Row = { id: 7, at: new Date(2026, 11, 30, 18, 41).getTime(), marked: true, span: undefined };
    const bandOf = (props: Parameters<typeof draw>[0]) => draw({ tools: [READ], ...props }).controls()[0]!;
    const marked = bandOf({ row });
    expect(marked.textContent).toBe(`18:41`);
    expect(marked.getAttribute(`aria-label`)).toBe(`Show 1 step · 18:41`);
    expect(marked.querySelector(`.chat-clock`)).toBeNull();
    expect(bandOf({ row: { ...row, marked: false } }).querySelector(`.chat-clock`)?.textContent).toBe(`18:41`);
    expect(bandOf({ row, live: true }).textContent).toBe(``);
    expect(bandOf({}).textContent).toBe(``);
});

it(`draws nothing for a row that made no calls and thought nothing`, () => {
    expect(draw({ tools: [] }).element.querySelector(`button`)).toBeNull();
});

it(`keeps a shut thought in the page for find-in-page, and opens it when a match lands inside`, async () => {
    const { element } = draw({ thinking: THOUGHT, tools: [READ] });
    const shut = element.querySelector(`[hidden="until-found"]`)!;
    expect(shut.textContent).toBe(THOUGHT);
    shut.dispatchEvent(new Event(`beforematch`));
    await nextTick();
    expect(shut.hasAttribute(`hidden`)).toBe(false);
});

it(`offers to keep every run open from an opened one, and folds them all from an inline one`, async () => {
    const { element, controls, press, always } = draw({ tools: [READ] });
    expect(always()).toBeUndefined();
    await press(controls()[0]);
    await press(always());
    expect(showToolCalls.value).toBe(true);
    expect(element.textContent).toContain(`a.ts`);

    await waitFor(() => expect(controls()).toHaveLength(1));
    await press(controls()[0]);
    expect(showToolCalls.value).toBe(false);
    expect(element.textContent).not.toContain(`a.ts`);
});

// A step group's band above stands for the run (steps/stepGroups.ts): the row draws no control of its own.
it(`draws nothing while its step group is shut, and the run inline once it is opened`, async () => {
    const shut = draw({ thinking: THOUGHT, tools: [READ], merged: `shut` });
    expect([shut.controls(), shownText(shut.element)]).toEqual([[], ``]);
    const open = draw({ thinking: THOUGHT, tools: [READ], merged: `open` });
    expect(open.controls()).toEqual([]);
    expect(open.element.textContent).toContain(THOUGHT);
    expect(open.element.textContent).toContain(`a.ts`);
    expect(open.always()).toBeUndefined();
    await open.press(draw({ tools: [READ], merged: `open-last` }).always());
    expect(showToolCalls.value).toBe(true);
});
