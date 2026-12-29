// Pins what the section promises about the hardware an environment needs: that each press saves the whole list with that
// one need changed, that a need this computer does not meet is marked on its own row, that a size said from a shell is
// shown, and that nothing is drawn over a daemon with nowhere to keep it.
// jsdom: mounts the section and reads rendered DOM.
import "@intentic/testing/dom";
import type { Environment } from "@intentic/sandbox-contract/schemas/environment";
import type { EnvironmentHardware, HardwareNeeds } from "@intentic/sandbox-contract/schemas/hardware-needs";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { computed, nextTick, ref } from "vue";
import { mounting } from "../../../testing/mounting";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

const draw = mounting();

const canShip = ref(true);
jest.doMock(`../../../client/sandbox/useTier`, () => ({ useTier: () => ({ canShip }) }));
const hardware = ref<EnvironmentHardware | undefined>();
jest.doMock(`../../../models/sandbox/environment/useEnvironment`, () => ({
    ENVIRONMENT_KEY: [`environment`],
    useEnvironment: () => ({ state: computed(() => ({ hardware: hardware.value })) }),
}));
const setHardware = jest.fn<(needs: HardwareNeeds) => Promise<Environment>>();
// allow(editor-module-mock): the section saves through the plain client of the sandbox on screen; only the daemon stands in.
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc({ environment: { setHardware } }) }));

const { forgetOperations } = await import("../../../workbench/operations/operations");
const { default: EnvironmentHardwareSection } = await import("./EnvironmentHardware.vue");

const mount = async (): Promise<HTMLElement> => {
    const el = draw(EnvironmentHardwareSection, {}, { plugins: [(app) => app.use(PrimeVue), (app) => app.use(VueQueryPlugin)] });
    await nextTick();
    return el;
};
const gpuSwitch = (el: HTMLElement): HTMLInputElement | null => el.querySelector<HTMLInputElement>(`input[type="checkbox"]`);
const picker = (el: HTMLElement, name: string): HTMLButtonElement | null => el.querySelector<HTMLButtonElement>(`button[aria-label^="${name}"]`);
// Opens a picker and presses the choice of that name, which the panel draws outside the section.
const pick = async (el: HTMLElement, name: string, choice: string): Promise<void> => {
    picker(el, name)?.click();
    await nextTick();
    const option = [...document.querySelectorAll<HTMLElement>(`[role="option"]`)].find((row) => row.textContent?.includes(choice));
    expect(option?.textContent).toContain(choice);
    option?.click();
    await nextTick();
};

beforeEach(() => {
    canShip.value = true;
    hardware.value = { needs: {}, lacks: [] };
    setHardware.mockReset();
    setHardware.mockImplementation(async (needs) => ({ container: `intentic-sandbox-demo`, hardware: { needs, lacks: [] } }));
    forgetOperations();
});

test("nothing asked for reads as any computer, and turning the GPU on asks for one", async () => {
    const el = await mount();
    expect(gpuSwitch(el)?.checked).toBe(false);
    expect(picker(el, `Memory`)?.textContent).toContain(`Any`);
    gpuSwitch(el)?.click();
    expect(setHardware).toHaveBeenCalledWith({ gpu: true });
});

test("a change sends the whole list, and Any takes that one need off it", async () => {
    hardware.value = { needs: { gpu: true, memoryMb: 32 * 1024 }, lacks: [] };
    const el = await mount();
    await pick(el, `Processor`, `ARM`);
    expect(setHardware).toHaveBeenLastCalledWith({ gpu: true, memoryMb: 32 * 1024, processor: `arm64` });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await pick(el, `Memory`, `Any`);
    expect(setHardware).toHaveBeenLastCalledWith({ gpu: true });
});

test("a size said from a shell is shown as it was said", async () => {
    hardware.value = { needs: { memoryMb: 1536 }, lacks: [] };
    expect(picker(await mount(), `Memory`)?.textContent).toContain(`At least 1.5 GB`);
});

test("a need this computer does not meet is marked on its own row alone", async () => {
    hardware.value = { needs: { gpu: true, memoryMb: 8192 }, lacks: [`gpu`] };
    const el = await mount();
    expect([...el.querySelectorAll(`.ui-tag`)].map((tag) => tag.textContent?.trim())).toEqual([`Not on this computer`]);
});

test("a save that did not go through says so", async () => {
    setHardware.mockRejectedValue(new Error(`the disk is full`));
    const el = await mount();
    gpuSwitch(el)?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(el.textContent).toContain(`Could not save the hardware it needs.`);
});

test("a member is told who may change it, and an older sandbox shows no section", async () => {
    canShip.value = false;
    const el = await mount();
    expect(gpuSwitch(el)).toBeNull();
    expect(el.textContent).toContain(`Hardware it needs`);
    hardware.value = undefined;
    await nextTick();
    expect(el.textContent).toBe(``);
});
