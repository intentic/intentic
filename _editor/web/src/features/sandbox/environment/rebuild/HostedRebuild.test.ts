//
// THE HOSTED REBUILD BUTTON, in its three states. What is pinned is the shape a person meets: a button to
// start, a sentence while the platform builds, the failure's reason and log when it did not, and the one fact
// worth saying up front, that build minutes are awake minutes.
import "@intentic/testing/dom";
import type { HostedBuildState } from "@intentic/api-contract";
import type { EnvironmentRebuildWait } from "@intentic/sandbox-contract/schemas/environment";
import { timeAgo } from "@intentic/ui";
import { nextTick, ref } from "vue";
import { mounting } from "../../../../testing/mounting";

const draw = mounting();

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

const mount = (): HTMLElement => {
    return draw(HostedRebuild, { sandboxId: `s1`, hash: `h1`, content: `FROM x\nRUN true\n` });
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
});

// Minutes ago, as an ISO stamp: the phases are read against the clock.
const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();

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

// With a newer release waiting too, the platform's build is made on it: the press is the update, and says so.
it(`is the update where the build brings a newer release with it, sending the same recipe`, async () => {
    const el = draw(HostedRebuild, { sandboxId: `s1`, hash: `h1`, content: `FROM x\nRUN true\n`, update: true, gilded: true });
    expect(buttonSaying(el, `Rebuild`)).toBeUndefined();
    const button = buttonSaying(el, `Update now`)!;
    expect(button.classList.contains(`ui-button-gilded`)).toBe(true);
    button.click();
    await nextTick();
    expect(rebuild).toHaveBeenCalledWith(`h1`, `FROM x\nRUN true\n`);
});
