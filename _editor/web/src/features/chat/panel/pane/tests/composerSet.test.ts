// The composer's settings button and its menu, over a real conversation: whatever is off its default is said on the button by
// name, in either audience's words, and listed first in the menu with the way back to the default.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { RunnerSummarySchema } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { PermissionMode } from "@intentic/sandbox-contract/schemas/agent";
import { LoopDesignSchema } from "@intentic/sandbox-contract/schemas/loops";
import { type Rule, RuleSchema } from "@intentic/sandbox-contract/schemas/settings";
import { installI18n } from "@intentic/ui/i18n";
import { computed, defineComponent, h, nextTick, ref } from "vue";
import type { Conversation as ConversationType } from "../../../../../models/conversations/session/conversation";
import * as useRunnersOriginal from "../../../../../models/sandbox/devices/useRunners";
import * as useSandboxSettingsOriginal from "../../../../../models/sandbox/useSandboxSettings";
import { mounting } from "../../../../../testing/mounting";
import type { Operation } from "../../../../../workbench/operations/operationRun";
import type { RunThrough, RunThroughState } from "../../../models/run-settings/useRunThrough";

const OMEN = RunnerSummarySchema.parse({ id: `r1`, label: `radarsu-omen`, online: true, parity: `current` });
jest.doMock("../../../../../models/sandbox/devices/useRunners", () => ({
    ...useRunnersOriginal,
    useRunners: () => ({ runners: ref([OMEN]), ready: ref([OMEN]), error: ref(undefined), refetch: jest.fn() }),
}));

// A hands-off sandbox's own answer: finished work lands by itself.
const settings = ref<{ rules: readonly Rule[] }>({ rules: [] });
const LANDS = RuleSchema.parse({ id: `land`, label: `Land`, enabled: true, moment: `agent.finished`, action: { kind: `verdict`, verdict: `allow` } });
jest.doMock("../../../../../models/sandbox/useSandboxSettings", () => ({ ...useSandboxSettingsOriginal, useSandboxSettings: () => ({ settings }) }));

const { useComposerControls } = await import("../composerControls");
const { useComposerSet } = await import("../composerSet");
const { useStartFrom } = await import("../../../composer/composerStartFrom");
const { Conversation } = await import("../../../../../models/conversations/session/conversation");
const { draftFleet } = await import("../../fleet/fleetPlacement");
const { default: ComposerSettingsButton } = await import("../../../composer/set/ComposerSettingsButton.vue");
const { default: ComposerMoreMenu } = await import("../../../composer/ComposerMoreMenu.vue");

const LOOP = LoopDesignSchema.parse({
    id: `green`,
    name: `Until green`,
    checks: [{ kind: `command`, command: `pnpm test` }],
    maxIterations: 8,
    maxSpendUsd: 5,
    output: { kind: `none` },
    context: `fresh`,
    stallLimit: 2,
});

const mount = mounting();
afterEach(() => {
    settings.value = { rules: [] };
    resetSandboxScope();
});

const composer = ({ plain = false }: { plain?: boolean } = {}) => {
    const chat: ConversationType = new Conversation(`c1`);
    const mode = ref<PermissionMode>(`bypassPermissions`);
    const steered = ref(false);
    const move = ref<Operation<void>>();
    const landSaid = ref(false);
    const run = {
        state: ref<RunThroughState>(`idle`),
        name: ref<string>(),
        loop: ref<typeof LOOP>(),
        running: ref<{ iteration: number; maxIterations: number }>(),
        end: jest.fn(async () => {}),
    };
    const placementOpen = { value: (): boolean => false };
    const element = mount(
        defineComponent(() => {
            const startFrom = useStartFrom(() => chat);
            const runThrough: Pick<RunThrough, "open" | "state" | "icon" | "name" | "hint" | "loop" | "running" | "clear" | "end"> = {
                open: ref(false),
                state: computed(() => run.state.value),
                icon: computed(() => `repeat` as const),
                name: computed(() => run.name.value),
                hint: computed(() => ({ title: `Loop` })),
                loop: computed(() => run.loop.value),
                running: computed(() => run.running.value),
                clear: () => (run.state.value = `idle`),
                end: run.end,
            };
            const controls = useComposerControls({
                conversation: () => chat,
                startFrom,
                mode,
                provider: chat.selection.provider,
                model: chat.selection.model,
                runThrough,
                steered,
                editing: ref(undefined),
                plain: ref(plain),
                guest: ref(false),
            });
            placementOpen.value = () => controls.placementOpen.value;
            const { set, said, hint, press, clear } = useComposerSet({
                conversation: () => chat,
                controls,
                mode,
                startFrom,
                runThrough,
                role: {
                    face: computed(() => ({ id: chat.selection.actsAs.value ?? `` })),
                    name: computed(() => chat.selection.actsAs.value ?? ``),
                    pick: (id) => chat.selection.apply({ kind: `set`, picks: { actsAs: id } }),
                },
                move,
                landSaid,
                steered,
                reachable: ref(true),
            });
            return () => [
                h(ComposerSettingsButton, { said: said.value, label: `Settings`, hint: hint.value, expanded: true, flashed: false, yields: false }),
                h(ComposerMoreMenu, {
                    set: set.value,
                    rows: controls.moreRows.value,
                    steered: steered.value,
                    onPick: controls.openFromMore,
                    onPress: press,
                    onClear: clear,
                }),
            ];
        }),
        {},
        { plugins: [installI18n] },
    );
    const row = (key: string) => element.querySelector<HTMLElement>(`[data-set="${key}"]`);
    return {
        chat,
        mode,
        steered,
        move,
        landSaid,
        run,
        element,
        row,
        placementOpen: () => placementOpen.value(),
        /** What the button reads, then each set row of the menu as its value. */
        said: async (): Promise<[string, string[]]> => {
            await nextTick();
            const words = (each: Element | null): string => (each?.textContent ?? ``).trim();
            return [words(element.querySelector(`[data-composer-settings]`)), [...element.querySelectorAll(`[data-set] .text-link`)].map(words)];
        },
        press: (key: string) => row(key)!.querySelector<HTMLButtonElement>(`button:not([aria-label])`)!.click(),
        /** The row's ×, by the name a screen reader has for it. */
        back: (key: string) => row(key)?.querySelector<HTMLButtonElement>(`button[aria-label]`) ?? undefined,
    };
};

// (2026-12-25) "Start on radarsu-omen" pressed in a hands-off sandbox left nothing on screen saying where Send now went.
it.each([false, true])(`names the computer the next message goes to, and brings it back here (plain words: %s)`, async (plain) => {
    const { chat, said, press, back, placementOpen } = composer({ plain });
    expect(await said()).toEqual([``, []]);
    chat.runner.value = `r1`;
    expect(await said()).toEqual([`radarsu-omen`, [`radarsu-omen`]]);
    press(`placement`);
    expect(placementOpen()).toBe(true);
    expect(back(`placement`)!.getAttribute(`aria-label`)).toBe(`Where this runs: back to default`);
    back(`placement`)!.click();
    expect(await said()).toEqual([``, []]);
    expect(chat.runner.value).toBeUndefined();
    // Undone, not answered "keep it here": the offer that placed it may stand again, and no automatic move follows.
    expect(draftFleet(chat)).toMatchObject({ by: `person`, dismissed: false });
});

it(`names what matters most to the send and counts the rest, which the menu lists first, each with its own way back`, async () => {
    const { chat, mode, run, said, back, row, element } = composer();
    chat.pendingFromBranch.value = { repo: `root`, branch: `feature/login` };
    chat.selection.apply({ kind: `set`, picks: { actsAs: `maya` } });
    chat.runner.value = `r1`;
    mode.value = `plan`;
    run.state.value = `loop`;
    run.name.value = LOOP.name;
    run.loop.value = LOOP;
    expect(await said()).toEqual([`radarsu-omen+4`, [`radarsu-omen`, `Until green`, `maya`, `feature/login`, `Plan`]]);
    expect(element.querySelector(`[data-composer-settings]`)!.getAttribute(`aria-label`)).toBe(
        `Settings, radarsu-omen, Until green, maya, feature/login, Plan`,
    );
    // What it may spend unattended is read before the send.
    expect(row(`runThrough`)!.textContent).toContain(`pnpm test · 8 rounds · $5`);
    for (const key of [`mode`, `startFrom`, `role`, `runThrough`]) {
        back(key)!.click();
        await nextTick();
    }
    expect(await said()).toEqual([`radarsu-omen`, [`radarsu-omen`]]);
    expect([mode.value, chat.pendingFromBranch.value, chat.selection.actsAs.value]).toEqual([`bypassPermissions`, undefined, undefined]);
});

// The owner, of the lit chip this was (2026-12-25): "ugly and too loud".
it(`says a chat kept separate quietly, not at all under the strip that says it, and turns it back by the same row`, async () => {
    settings.value = { rules: [LANDS] };
    const { chat, landSaid, said, press, back, element } = composer({ plain: true });
    chat.autoLandDraft.value = false;
    expect(await said()).toEqual([`Kept separate`, [`On`]]);
    expect(element.querySelector(`[data-composer-settings] .text-content`)).toBeNull();
    // The row is the press itself, so it has no second way back.
    expect(back(`land`)).toBeUndefined();
    landSaid.value = true;
    expect(await said()).toEqual([``, [`On`]]);
    chat.runner.value = `r1`;
    expect((await said())[0]).toBe(`radarsu-omen`);
    expect(element.querySelector(`[data-composer-settings] .text-content`)).not.toBeNull();
    press(`land`);
    expect((await said())[1]).toEqual([`radarsu-omen`]);
    expect(chat.autoLandDraft.value).toBeUndefined();
});

it(`locks where a chat runs once its first message fixed it, and says a move under way or refused on the button too`, async () => {
    const { chat, move, said, back, row, element } = composer();
    chat.runner.value = `r1`;
    chat.registered.value = true;
    expect((await said())[0]).toBe(`radarsu-omen`);
    expect(back(`placement`)).toBeUndefined();
    expect(row(`placement`)!.textContent).toContain(`Set by its first message.`);
    move.value = { state: `failed`, failure: { title: `It could not be moved here.` } } as Operation<void>;
    await nextTick();
    expect(element.querySelectorAll(`.text-danger`)).toHaveLength(2);
});

it(`stops a running loop by its × alone, and offers no picker for it`, async () => {
    const { run, said, back, row } = composer();
    run.state.value = `running`;
    run.running.value = { iteration: 2, maxIterations: 8 };
    expect(await said()).toEqual([`Loop 2/8`, [`Loop 2/8`]]);
    expect(row(`runThrough`)!.querySelectorAll(`button`)).toHaveLength(1);
    back(`runThrough`)!.click();
    expect(run.end).toHaveBeenCalledTimes(1);
});

// A workflow's steps have a mode and a role of their own; the machine and the workflow itself stay this chat's.
it(`greys what a picked workflow decides instead of the chat, set or not, and leaves it off the button`, async () => {
    const { chat, mode, steered, run, said, element } = composer();
    chat.runner.value = `r1`;
    mode.value = `plan`;
    run.state.value = `workflow`;
    run.name.value = `Ship it`;
    steered.value = true;
    expect(await said()).toEqual([`radarsu-omen+1`, [`radarsu-omen`, `Ship it`, `Plan`]]);
    expect([...element.querySelectorAll<HTMLElement>(`.composer-steered`)].map((each) => each.dataset[`row`])).toEqual([`mode`, `role`, `land`]);
});
