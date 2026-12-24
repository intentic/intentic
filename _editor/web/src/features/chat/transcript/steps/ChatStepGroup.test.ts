import "@intentic/testing/dom";
import type { AgentJob } from "@intentic/sandbox-contract/schemas/agents";
import { h, nextTick, reactive } from "vue";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { useToolCalls } from "../../../../models/conversations/tools/useToolCalls";
import { mounting } from "../../../../testing/mounting";
import { shownText } from "../../../../testing/shownText";
import ChatStepGroup from "./ChatStepGroup.vue";
import { type StepGroup, stepsFold } from "./stepGroups";

const jobRows: readonly ChatMessage[] = [1, 2, 3].map((id) => ({
    id, role: `notice`, text: ``,
    backgroundJob: { id: `job-${id}`, label: `Check ${id}`, command: `check ${id}`, startedAt: id * 1000 },
}));
const callRow = (id: number, text = ``): ChatMessage => ({
    id, role: `assistant`, text,
    tools: [
        { id: `read-${id}`, name: `Read`, category: `read`, status: `completed` },
        { id: `bash-${id}`, name: `Bash`, category: `execute`, status: `failed` },
    ],
});
const finished = (): AgentJob[] => jobRows.map((row) => ({
    id: row.backgroundJob!.id, label: row.backgroundJob!.label, session: `session`, startedAt: row.backgroundJob!.startedAt,
    endedAt: row.backgroundJob!.startedAt + 52_000, exitCode: 0,
}));
const mount = mounting();
// The pane's part, played here: it holds whether the group is open and whether it folds (useStepGroups).
const mounted = (live: AgentJob[] = finished(), group: StepGroup = { head: 1, members: jobRows }) => {
    const state = reactive({ live, open: false });
    const element = mount(() => h(ChatStepGroup, {
            group,
            live: state.live,
            folds: stepsFold(group, state.live, useToolCalls().showToolCalls.value),
            open: state.open,
            "onUpdate:open": (open: boolean) => {
                state.open = open;
            },
        }, {
            default: ({ inspect }: { inspect: () => void }) => [h(`button`, { onClick: inspect }, `Inspect command`), h(`input`, { defaultValue: `Command detail` })],
        }),
    );
    return { element, state };
};
const band = (element: HTMLElement) => element.querySelector<HTMLButtonElement>(`.chat-spine-wash`);

afterEach(() => {
    useToolCalls().showToolCalls.value = false;
});

it(`folds ended jobs behind one counted band, and keeps what was inspected across folding`, async () => {
    const live = finished();
    live[1] = { ...live[1]!, exitCode: 2 };
    const { element } = mounted(live);
    expect(band(element)!.getAttribute(`aria-label`)).toBe(`Show 3 background jobs · 1 failed`);
    expect(shownText(element)).not.toContain(`Inspect command`);
    const input = element.querySelector(`input`)!;
    input.value = `Inspected detail`;

    band(element)!.click();
    await nextTick();
    expect(shownText(element)).toContain(`Inspect command`);
    expect(element.querySelector(`input`)!.value).toBe(`Inspected detail`);
    element.querySelector<HTMLButtonElement>(`.chat-spine-node`)!.click();
    await nextTick();
    expect(shownText(element)).not.toContain(`Inspect command`);

    // Find-in-page opens the same disclosure.
    element.querySelector(`[hidden]`)!.dispatchEvent(new Event(`beforematch`));
    await nextTick();
    expect(shownText(element)).toContain(`Inspect command`);
});

it(`counts jobs, calls and a reply's leading calls as one run of steps`, () => {
    const { element } = mounted(finished(), { head: 1, members: [jobRows[0]!, callRow(2), jobRows[1]!], tail: callRow(3, `Done.`) });
    // Two jobs and four calls, two of them failed.
    expect(band(element)!.getAttribute(`aria-label`)).toBe(`Show 6 steps · 2 failed`);
});

it(`keeps every run open once asked to where a group was opened`, async () => {
    const { element } = mounted(finished(), { head: 1, members: [jobRows[0]!, callRow(2)] });
    band(element)!.click();
    await nextTick();
    [...element.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `Always show steps`)!.click();
    await nextTick();
    expect(band(element)).toBeNull();
    expect(shownText(element)).toContain(`Inspect command`);
});

it(`leaves rows out until every job ends, and a command being inspected open past that`, async () => {
    const { element, state } = mounted([{ id: `job-1`, label: `Check 1`, session: `session`, startedAt: 1000 }]);
    expect(band(element)).toBeNull();
    state.live = finished();
    await nextTick();
    expect(shownText(element)).not.toContain(`Inspect command`);

    state.live = [{ id: `job-1`, label: `Check 1`, session: `session`, startedAt: 1000 }];
    await nextTick();
    element.querySelector<HTMLButtonElement>(`button`)!.click();
    state.live = finished();
    await nextTick();
    expect(shownText(element)).toContain(`Inspect command`);
});
