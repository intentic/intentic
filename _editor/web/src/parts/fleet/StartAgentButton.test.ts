import "@intentic/testing/dom";
import { type AgentRunChoice, provideAgentRunFace, Row } from "@intentic/ui";
import { defineComponent, h, nextTick } from "vue";
import type { RunPress } from "../../models/fleet/presses/runPress";
import { mounting } from "../../testing/mounting";
import AgentRunFace from "../providers/AgentRunFace.vue";

// A press that starts an agent says which model it runs on, hands on the one the caret was put on, and leaves the default
// for the chat to open on itself.

const SONNET: AgentRunChoice = { provider: `claude`, model: `claude-sonnet-4-6`, label: `Claude Sonnet 4.6`, effort: `high`, effortLabel: `High` };
const OPUS: AgentRunChoice = { provider: `claude`, model: `claude-opus-4-8`, label: `Claude Opus 4.8`, effort: `max`, effortLabel: `Max` };
let answer: AgentRunChoice | undefined;
jest.doMock(`../../models/conversations/accounts/shellModelPicking`, () => ({
    shellModelPicking: () => ({ agentRun: () => SONNET, allowance: () => undefined, pick: async () => answer }),
}));

const { default: StartAgentButton } = await import("./StartAgentButton.vue");
provideAgentRunFace(AgentRunFace);
const draw = mounting();

beforeEach(() => {
    answer = undefined;
});

const drawn = (props: Record<string, unknown> = {}) => {
    const runs: [AgentRunChoice | undefined, RunPress][] = [];
    const button = { label: `Ask an agent`, onRun: (run: AgentRunChoice | undefined, press: RunPress) => runs.push([run, press]), ...props };
    return { runs, button };
};
const face = (el: HTMLElement) => el.querySelector<HTMLElement>(`[data-run-face]`)!;
const [PRESS, CARET] = [0, 1];
const click = async (el: HTMLElement, half: number): Promise<void> => {
    el.querySelectorAll<HTMLButtonElement>(`[data-start-agent] button`)[half]!.click();
    await nextTick();
    await nextTick();
};

it(`names its model standing alone, and draws its mark on a list row`, () => {
    const { button } = drawn();
    const alone = face(draw(StartAgentButton, button));
    expect(alone.textContent).toContain(`Sonnet 4.6`);
    expect(alone.querySelector(`[data-tier-dots]`)).toBeNull();

    const row = face(draw(defineComponent(() => () => h(Row, { title: `Playwright` }, { control: () => h(StartAgentButton, button) }))));
    expect(row.textContent).not.toContain(`Sonnet`);
    expect(row.querySelector(`[data-tier-dots]`)).not.toBeNull();
    // How hard it thinks is drawn beside the name; dots and bars side by side read as one mark, so a row's hover says it.
    expect(alone.querySelector(`[data-effort-rungs]`)).not.toBeNull();
    expect(row.querySelector(`[data-effort-rungs]`)).toBeNull();
});

it(`leaves the reader's own default for the new chat to open on, and names a job's model`, async () => {
    const own = drawn();
    await click(draw(StartAgentButton, own.button), PRESS);
    expect(own.runs).toEqual([[undefined, {}]]);

    const fixes = drawn({ job: `workflow-fix` });
    await click(draw(StartAgentButton, fixes.button), PRESS);
    expect(fixes.runs).toEqual([[SONNET, {}]]);
});

it(`starts on the model picked at the caret, once`, async () => {
    const { runs, button } = drawn();
    const el = draw(StartAgentButton, button);
    answer = OPUS;
    await click(el, CARET);
    expect(runs).toEqual([[OPUS, { pick: { agent: `claude`, model: `claude-opus-4-8`, effort: `max` } }]]);
    await click(el, PRESS);
    expect(runs.at(-1)).toEqual([undefined, {}]);
});
