import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { computed, nextTick } from "vue";
import { setDaemonRoutes } from "../../../../client/sandbox/useDaemonRoutes";
import { provided } from "../../../../testing/inSetup";
import { mounting } from "../../../../testing/mounting";
import ChatComputerBadge from "./ChatComputerBadge.vue";
import { SANDBOX_PITCH } from "./sandboxPitch";

const added: string[] = [];
const pitch = provided(SANDBOX_PITCH, { add: () => added.push(`sandbox`), hasSandboxes: computed(() => false) });
const mount = mounting();
const chip = (pitched = true): HTMLButtonElement | null => {
    const badge = mount(ChatComputerBadge, {}, { provides: pitched ? [pitch] : [] }).querySelector<HTMLButtonElement>(`[data-computer-badge]`);
    if (badge !== null) {
        // The overlay closes on an anchor with no size, which is every element in a DOM that lays nothing out.
        badge.getBoundingClientRect = () => DOMRect.fromRect({ x: 600, y: 700, width: 160, height: 20 });
    }
    return badge;
};
const card = (): HTMLElement | null => document.querySelector(`[data-computer-pitch]`);

beforeEach(() => {
    // A folder window whose sidecar starts turns: the agent runs on this computer itself.
    setDaemonRoutes([`workspace.tree`, `agent.run`], undefined, `folder`);
});

afterEach(() => {
    resetSandboxScope();
    jest.useRealTimers();
});

it(`warns that nothing contains an agent of this computer, and draws nothing in a sandbox's chat`, () => {
    expect(chip()?.textContent).toContain(`not sandboxed`);
    setDaemonRoutes([`agent.run`]);
    expect(chip()).toBeNull();
});

it(`raises its card for a pointer that stays, not for one passing through`, async () => {
    jest.useFakeTimers();
    chip()!.dispatchEvent(new PointerEvent(`pointerenter`, { pointerType: `mouse` }));
    jest.advanceTimersByTime(200);
    await nextTick();
    expect(card()).toBeNull();
    jest.advanceTimersByTime(100);
    await nextTick();
    expect(card()).not.toBeNull();
});

it(`opens on a press, whose card makes a sandbox, and is the words alone where no window offers one`, async () => {
    chip()!.click();
    await nextTick();
    document.querySelector<HTMLButtonElement>(`[data-computer-pitch-create]`)!.click();
    await nextTick();
    expect(added).toEqual([`sandbox`]);
    expect(card()).toBeNull();

    chip(false)!.click();
    await nextTick();
    expect(card()).toBeNull();
});
