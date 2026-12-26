import "@intentic/testing/dom";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { nextTick } from "vue";
import { clockOffset, resetSandboxClock } from "../../models/agent-status/sandboxClock";
import { mounting } from "../../testing/mounting";
import AgentCardDate from "./AgentCardDate.vue";

const MINUTE = 60_000;
const mount = mounting();

const passes = async (ms: number): Promise<void> => {
    await advanceTimersByTimeAsync(ms);
    await nextTick();
};

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(60_000_000);
    resetSandboxClock();
});

afterEach(() => {
    resetSandboxClock();
    jest.useRealTimers();
});

it(`does not redraw an hour label on every minute tick`, async () => {
    const onVnodeUpdated = jest.fn();
    const root = mount(AgentCardDate, { at: Date.now() - 120 * MINUTE, onVnodeUpdated });
    // An age is rounded down, so the hour holds for all of its sixty minutes.
    await passes(59 * MINUTE);
    expect(root.textContent).toBe(`2h`);
    expect(onVnodeUpdated).not.toHaveBeenCalled();
    await passes(MINUTE);
    expect(root.textContent).toBe(`3h`);
});

it(`uses the sandbox's clock and reacts to its offset settling`, async () => {
    clockOffset.value = 5 * MINUTE;
    const root = mount(AgentCardDate, { at: Date.now() - 26 * MINUTE });
    expect(root.textContent).toBe(`21m`);
    clockOffset.value = 4 * MINUTE;
    await nextTick();
    expect(root.textContent).toBe(`22m`);
});
