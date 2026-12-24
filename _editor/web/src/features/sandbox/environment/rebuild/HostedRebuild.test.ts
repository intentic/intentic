//
// THE HOSTED REBUILD BUTTON, in its three states. What is pinned is the shape a person meets: a button to
// start, a sentence while the platform builds, the failure's reason and log when it did not, and the one fact
// worth saying up front, that build minutes are awake minutes.
import "@intentic/testing/dom";
import type { HostedBuildState } from "@intentic/api-contract";
import type { EnvironmentRebuildWait } from "@intentic/sandbox-contract/schemas/environment";
import { timeAgo } from "@intentic/ui";
import { type App, createApp, h, nextTick, ref } from "vue";

const build = ref<HostedBuildState | undefined>(undefined);
const applied = ref<string | undefined>(undefined);
const rebuild = jest.fn().mockResolvedValue({ state: `building`, hash: `h1`, startedAt: `2026-09-04T10:00:00.000Z` });
jest.doMock(`../../secrets/useHostedBuild`, () => ({ useHostedBuild: () => ({ build, applied, rebuild, isLoading: ref(false) }) }));
// The sandbox's own wait for its agents (2026-12-19), and the agents it would wait for.
const wait = ref<EnvironmentRebuildWait | undefined>(undefined);
const ask = jest.fn(async () => undefined);
const cancel = jest.fn(async () => undefined);
// allow(editor-module-mock): the sandbox's rebuild wait is read off the network (/environment); this suite is about what the step draws from it.
jest.doMock(`../../../capabilities/connect/hosts/useRebuildWhenIdle`, () => ({ useRebuildWhenIdle: () => ({ wait, supported: ref(true), ask, cancel }) }));
const fleet = ref<{ status: string }[]>([]);
// allow(editor-module-mock): the fleet is the sandbox's agents read off the network; only how many are mid-turn matters here.
jest.doMock(`../../../../models/fleet/useAgents`, () => ({ useAgents: () => ({ fleet }) }));

const { default: HostedRebuild } = await import("./HostedRebuild.vue");
const { forgetOperations } = await import("../../../../workbench/operations/operations");

// The action button by its words: a failed build's log block carries a copy button of its own.
const buttonSaying = (el: HTMLElement, words: string): HTMLButtonElement | undefined =>
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.includes(words));

let app: App | undefined;
const mount = (): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(HostedRebuild, { sandboxId: `s1`, hash: `h1`, content: `FROM x\nRUN true\n` }) });
    app.mount(el);
    return el;
};

afterEach(() => {
    build.value = undefined;
    applied.value = undefined;
    wait.value = undefined;
    fleet.value = [];
    rebuild.mockClear();
    ask.mockClear();
    cancel.mockClear();
    forgetOperations();
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

it(`offers the build, says what it costs, and sends the approved content with its hash`, async () => {
    const el = mount();
    const button = buttonSaying(el, `Rebuild now`)!;
    expect(el.textContent).toContain(`count against this sandbox's awake hours`);
    button.click();
    await nextTick();
    expect(rebuild).toHaveBeenCalledWith(`h1`, `FROM x\nRUN true\n`);
});

// Minutes ago, as an ISO stamp: the phases are read against the clock.
const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();

// An hour under "Rebuild needed" read the same as a minute: the narration says when the build began.
it(`narrates a build in flight, says when it started, and offers nothing to press`, () => {
    build.value = { state: `building`, hash: `h1`, startedAt: ago(50) };
    const el = mount();
    expect(el.textContent).toContain(`Building your environment`);
    expect(el.textContent).toContain(`Started ${timeAgo(Date.parse(build.value.startedAt))}.`);
    expect(el.querySelector(`button`)).toBeNull();
});

it(`says the sandbox is restarting once the platform has pointed it at the built image`, () => {
    build.value = { state: `built`, hash: `h1`, startedAt: ago(6), finishedAt: ago(1) };
    applied.value = `h1`;
    const el = mount();
    expect(el.textContent).toContain(`restarting onto the new image`);
    expect(el.querySelector(`button`)).toBeNull();
});

// "Restarting onto the new image" stood for as long as anyone looked, with no button, while the sandbox still reported
// the old one: past the swap's few minutes, the build is said to have finished and the button comes back.
it(`gives the button back once the swap has had its minutes and the sandbox is still on the old image`, async () => {
    build.value = { state: `built`, hash: `h1`, startedAt: ago(70), finishedAt: ago(60) };
    applied.value = `h1`;
    const el = mount();
    expect(el.textContent).toContain(`The build finished ${timeAgo(Date.parse(ago(60)))}, but this sandbox is still on its old image.`);
    buttonSaying(el, `Rebuild again`)!.click();
    await nextTick();
    expect(rebuild).toHaveBeenCalledWith(`h1`, `FROM x\nRUN true\n`);
});

it(`shows a failure's reason and log tail, and offers to try again`, () => {
    build.value = {
        state: `failed`,
        hash: `h1`,
        startedAt: `2026-09-04T10:00:00.000Z`,
        finishedAt: `2026-09-04T10:01:00.000Z`,
        error: `the build exited 100 without pushing an image`,
        log: `E: Unable to locate package gnucobol`,
    };
    const el = mount();
    expect(el.textContent).toContain(`The build failed: the build exited 100 without pushing an image`);
    expect(el.textContent).toContain(`Unable to locate package gnucobol`);
    expect(buttonSaying(el, `Try the build again`)).toBeInstanceOf(HTMLButtonElement);
});

// A failure for a recipe the owner has since replaced is history, not a verdict on the new one.
it(`ignores a build of some other content`, () => {
    build.value = { state: `failed`, hash: `older`, startedAt: `2026-09-04T09:00:00.000Z`, error: `nope` };
    const el = mount();
    expect(el.textContent).not.toContain(`The build failed`);
    expect(buttonSaying(el, `Rebuild now`)).toBeInstanceOf(HTMLButtonElement);
});

// (2026-12-19) A hosted sandbox holds its rebuild until a quiet moment, as a device's does: the card says what it
// waits for, Rebuild now still takes it at once (withdrawing the wait first), and Cancel rebuild holds it.
it(`says a held rebuild applies at a quiet moment, with the way to take it now or hold it`, async () => {
    wait.value = { host: `intentic`, hash: `h1`, requestedAt: 0, phase: `waiting`, waitingOn: [`LEDGERLY`] };
    const el = mount();
    expect(el.textContent).toContain(`Rebuilds by itself at a quiet moment.`);
    // Said by a daemon from before it named anything but its agents (compat(daemon<1.470.0), autoUpdate.ts waitLines).
    expect(el.textContent).toContain(`LEDGERLY is working`);
    buttonSaying(el, `Cancel rebuild`)!.click();
    await nextTick();
    expect(cancel).toHaveBeenCalledTimes(1);
    buttonSaying(el, `Rebuild now`)!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(rebuild).toHaveBeenCalledWith(`h1`, `FROM x\nRUN true\n`);
});

it(`offers to wait for agents mid-turn, asking the sandbox to hold the rebuild for the platform`, async () => {
    fleet.value = [{ status: `running` }];
    const el = mount();
    buttonSaying(el, `Rebuild when it's idle`)!.click();
    await nextTick();
    expect(ask).toHaveBeenCalledWith(`intentic`, `h1`);
    expect(rebuild).not.toHaveBeenCalled();
});

it(`says a held rebuild the platform refused, until dismissed`, () => {
    wait.value = { host: `intentic`, hash: `h1`, requestedAt: 0, phase: `failed`, waitingOn: [], message: `this sandbox's environment is already being built` };
    const el = mount();
    expect(el.textContent).toContain(`The rebuild that waited for a quiet moment didn't go through.`);
    expect(el.textContent).toContain(`already being built`);
    expect(buttonSaying(el, `Dismiss`)).toBeInstanceOf(HTMLButtonElement);
});
