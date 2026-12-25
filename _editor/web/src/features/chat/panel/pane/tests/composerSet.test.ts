// The composer's line of what is off its default, over a real conversation: each state is said by name in the one shape, in
// either audience's words, and its × puts the default back.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { RunnerSummarySchema } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { PermissionMode } from "@intentic/sandbox-contract/schemas/agent";
import { LoopDesignSchema } from "@intentic/sandbox-contract/schemas/loops";
import { installI18n } from "@intentic/ui/i18n";
import { computed, defineComponent, h, nextTick, ref } from "vue";
import type { Conversation as ConversationType } from "../../../../../models/conversations/session/conversation";
import * as useRunnersOriginal from "../../../../../models/sandbox/devices/useRunners";
import { mounting } from "../../../../../testing/mounting";
import type { Operation } from "../../../../../workbench/operations/operationRun";
import type { RunThrough, RunThroughState } from "../../../models/run-settings/useRunThrough";

const OMEN = RunnerSummarySchema.parse({ id: `r1`, label: `radarsu-omen`, online: true, parity: `current` });
jest.doMock("../../../../../models/sandbox/devices/useRunners", () => ({ ...useRunnersOriginal, useRunners: () => ({ runners: ref([OMEN]) }) }));

const { useComposerControls } = await import("../composerControls");
const { useComposerSet } = await import("../composerSet");
const { useStartFrom } = await import("../../../composer/composerStartFrom");
const { Conversation } = await import("../../../../../models/conversations/session/conversation");
const { draftFleet } = await import("../../fleet/fleetPlacement");
const { default: ComposerSetLine } = await import("../../../composer/set/ComposerSetLine.vue");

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
afterEach(() => resetSandboxScope());

const composer = ({ plain = false }: { plain?: boolean } = {}) => {
    const chat: ConversationType = new Conversation(`c1`);
    const mode = ref<PermissionMode>(`bypassPermissions`);
    const steered = ref(false);
    const move = ref<Operation<void>>();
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
            const pill = ref<HTMLElement>();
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
                pills: { mode: pill, placement: pill, startFrom: pill, role: pill, runThrough: pill, more: pill },
            });
            placementOpen.value = () => controls.placementOpen.value;
            const { chips } = useComposerSet({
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
                steered,
                reachable: ref(true),
            });
            return () => h(ComposerSetLine, { chips: chips.value, flashed: undefined });
        }),
        {},
        { plugins: [installI18n] },
    );
    const chip = (key: string) => element.querySelector<HTMLElement>(`[data-set="${key}"]`);
    return {
        chat,
        mode,
        steered,
        move,
        run,
        element,
        chip,
        placementOpen: () => placementOpen.value(),
        /** The line as it reads, a chip a string. */
        said: async (): Promise<string[]> => {
            await nextTick();
            return [...element.querySelectorAll(`[data-set]`)].map((each) => (each.textContent ?? ``).trim());
        },
        /** The chip's ×, by the name a screen reader has for it. */
        back: (key: string) => [...(chip(key)?.querySelectorAll<HTMLButtonElement>(`button[aria-label]`) ?? [])].at(-1),
    };
};

// (2026-12-25) "Start on radarsu-omen" pressed in a hands-off sandbox left nothing on screen saying where Send now went.
it.each([false, true])(`names the computer the next message goes to, and brings it back here (plain words: %s)`, async (plain) => {
    const { chat, said, back, chip, placementOpen } = composer({ plain });
    expect(await said()).toEqual([]);
    chat.runner.value = `r1`;
    expect(await said()).toEqual([`Runs on radarsu-omen`]);
    chip(`placement`)!.querySelector(`button`)!.click();
    expect(placementOpen()).toBe(true);
    expect(back(`placement`)!.getAttribute(`aria-label`)).toBe(`Where this runs: back to default`);
    back(`placement`)!.click();
    expect(await said()).toEqual([]);
    expect(chat.runner.value).toBeUndefined();
    // Undone, not answered "keep it here": the offer that placed it may stand again, and no automatic move follows.
    expect(draftFleet(chat)).toMatchObject({ by: `person`, dismissed: false });
});

it(`says every state at once, in one order, each with its own way back`, async () => {
    const { chat, mode, run, said, back } = composer();
    chat.pendingFromBranch.value = { repo: `root`, branch: `feature/login` };
    chat.selection.apply({ kind: `set`, picks: { actsAs: `maya` } });
    chat.runner.value = `r1`;
    mode.value = `plan`;
    run.state.value = `loop`;
    run.name.value = LOOP.name;
    run.loop.value = LOOP;
    expect(await said()).toEqual([
        `Plan`,
        `Runs on radarsu-omen`,
        `Starts from feature/login`,
        `Acts as maya`,
        // What it may spend unattended is read before the send.
        `Loop Until green · pnpm test · 8 rounds · $5`,
    ]);
    for (const key of [`mode`, `startFrom`, `role`, `runThrough`]) {
        back(key)!.click();
        await nextTick();
    }
    expect(await said()).toEqual([`Runs on radarsu-omen`]);
    expect([mode.value, chat.pendingFromBranch.value, chat.selection.actsAs.value]).toEqual([`bypassPermissions`, undefined, undefined]);
});

it(`locks where a chat runs once its first message fixed it, and says a move under way or refused on it`, async () => {
    const { chat, move, said, back, chip } = composer();
    chat.runner.value = `r1`;
    chat.registered.value = true;
    expect(await said()).toEqual([`Runs on radarsu-omen`]);
    expect(back(`placement`)).toBeUndefined();
    expect(chip(`placement`)!.querySelector(`[aria-label="Fixed"]`)).not.toBeNull();
    move.value = { state: `failed`, failure: { title: `It could not be moved here.` } } as Operation<void>;
    await nextTick();
    expect(chip(`placement`)!.querySelector(`.text-danger`)).not.toBeNull();
});

it(`stops a running loop by its ×, and offers no picker for it`, async () => {
    const { run, said, back, chip } = composer();
    run.state.value = `running`;
    run.running.value = { iteration: 2, maxIterations: 8 };
    expect(await said()).toEqual([`Loop 2/8`]);
    expect(chip(`runThrough`)!.querySelectorAll(`button`)).toHaveLength(1);
    back(`runThrough`)!.click();
    expect(run.end).toHaveBeenCalledTimes(1);
});

// A workflow's steps have a mode and a role of their own; the machine and the workflow itself stay this chat's.
it(`greys what a picked workflow decides instead of the chat`, async () => {
    const { chat, mode, steered, run, said, element } = composer();
    chat.runner.value = `r1`;
    mode.value = `plan`;
    run.state.value = `workflow`;
    run.name.value = `Ship it`;
    steered.value = true;
    expect(await said()).toEqual([`Plan`, `Runs on radarsu-omen`, `Chain of steps Ship it`]);
    expect([...element.querySelectorAll<HTMLElement>(`.composer-steered`)].map((each) => each.dataset[`set`])).toEqual([`mode`]);
});
