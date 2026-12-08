import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { type App, computed, createApp, h, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";
import { setDaemonRoutes } from "../../../../client/sandbox/useDaemonRoutes";
import ChatComputerBadge from "./ChatComputerBadge.vue";
import { SANDBOX_PITCH } from "./sandboxPitch";

// THE CHIP SAYS NOTHING CONTAINS THIS AGENT, AND ITS CARD OFFERS THE WAY OUT: a pointer that stays (or a press) raises a
// short card whose one gold press is the window's own Add sandbox. Nothing at all in a sandbox's chat.

const hasSandboxes = ref(false);
const added: string[] = [];

let app: App | undefined;

const mount = async (pitched = true): Promise<HTMLElement> => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(ChatComputerBadge) });
    if (pitched) {
        app.provide(SANDBOX_PITCH, { add: () => added.push(`sandbox`), hasSandboxes: computed(() => hasSandboxes.value) });
    }
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
    await nextTick();
    return el;
};

beforeEach(() => {
    // A folder window whose sidecar starts turns: the agent runs on this computer itself.
    setDaemonRoutes([`workspace.tree`, `agent.run`], undefined, `folder`);
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.replaceChildren();
    hasSandboxes.value = false;
    added.length = 0;
    resetSandboxScope();
    jest.useRealTimers();
});

const chip = (el: HTMLElement): HTMLButtonElement | null => el.querySelector<HTMLButtonElement>(`[data-computer-badge]`);
const card = (): HTMLElement | null => document.querySelector<HTMLElement>(`[data-computer-pitch]`);
const create = (): HTMLButtonElement | null => document.querySelector<HTMLButtonElement>(`[data-computer-pitch-create]`);
// The overlay closes on an anchor with no size, which is every element in a DOM that lays nothing out.
const sized = (anchor: HTMLElement): HTMLElement => {
    anchor.getBoundingClientRect = () => DOMRect.fromRect({ x: 600, y: 700, width: 160, height: 20 });
    return anchor;
};

it(`draws nothing in a sandbox's chat`, async () => {
    setDaemonRoutes([`agent.run`]);
    expect(chip(await mount())).toBeNull();
});

it(`raises the card for a pointer that stays, not for one passing through`, async () => {
    jest.useFakeTimers();
    const badge = sized(chip(await mount())!);
    badge.dispatchEvent(new PointerEvent(`pointerenter`, { pointerType: `mouse` }));
    jest.advanceTimersByTime(200);
    await nextTick();
    expect(card()).toBeNull();
    jest.advanceTimersByTime(100);
    await nextTick();
    expect(card()?.textContent).toContain(`Give each agent a home`);
    expect(badge.getAttribute(`aria-expanded`)).toBe(`true`);
});

it(`opens on a press too, for a keyboard or a finger`, async () => {
    const badge = sized(chip(await mount())!);
    badge.click();
    await nextTick();
    expect(card()).not.toBeNull();
});

it(`offers the first sandbox while there is none, and makes it with the window's own Add sandbox`, async () => {
    const badge = sized(chip(await mount())!);
    badge.click();
    await nextTick();
    expect(create()?.textContent).toContain(`Create your first sandbox`);
    create()!.click();
    await nextTick();
    expect(added).toEqual([`sandbox`]);
    expect(card()).toBeNull();
});

it(`offers another once the account has one`, async () => {
    hasSandboxes.value = true;
    const badge = sized(chip(await mount())!);
    badge.click();
    await nextTick();
    expect(create()?.textContent).toContain(`Create a sandbox`);
});

it(`is the words alone where no window hands in a way to a sandbox`, async () => {
    const badge = sized(chip(await mount(false))!);
    expect(badge.hasAttribute(`aria-haspopup`)).toBe(false);
    badge.click();
    await nextTick();
    expect(card()).toBeNull();
});
