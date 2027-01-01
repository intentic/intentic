// What Home's foot says about listening: every wake word this person's roles react to, never just the first.
import "@intentic/testing/dom";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { installI18n } from "@intentic/ui/i18n";
import { defineComponent, h, nextTick, ref, shallowRef } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import type { WakeMode, WakePhase, WakeReadiness } from "../../../models/voice/useWakeListener";
import type { WakeName } from "../../../models/voice/wakeNames";
import { mounting } from "../../../testing/mounting";

const stub = () => ({ default: defineComponent({ render: () => h(`span`) }) });
jest.doMock(`../../chat/panel/pane/HomeDoor.vue`, stub);
jest.doMock(`../../phones/CarriedPhoneDoor.vue`, stub);
jest.doMock(`./AssistantWhose.vue`, stub);
jest.doMock(`./reach/HomeReach.vue`, stub);
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ activeSandboxId: ref(`own`) }) }));
jest.doMock(`../../../client/sandbox/useTier`, () => ({ useTier: () => ({ homeOnly: ref(false) }) }));
jest.doMock(`../../../models/conversations/panel/useChat-view`, () => ({ usePaneView: () => ({ messages: ref([]) }) }));
jest.doMock(`../../../models/home/assistantSandbox`, () => ({ assistantSandbox: ref(undefined) }));
jest.doMock(`../../../models/voice/useVoiceInput`, () => ({ voiceUnsupported: () => undefined }));

const wakeNames = shallowRef<readonly WakeName[] | undefined>([]);
jest.doMock(`../../../models/voice/wakeNames`, () => ({
    useWakeNames: () => ({ names: wakeNames, answersTo: () => undefined }),
}));

const listener = {
    enabled: ref(false),
    phase: ref<WakePhase>(`off`),
    mode: ref<WakeMode>(`wake`),
    pausedUntil: ref<number>(),
    error: ref<undefined>(),
    names: shallowRef<readonly string[] | undefined>([]),
    word: ref(``),
    speaking: ref(false),
    hearing: ref(0),
    addressed: ref(undefined),
    readiness: ref<WakeReadiness>({ state: `ready` }),
    deafTo: ref<`dictation` | `voice`>(),
    micLabel: ref<string>(),
    resume: jest.fn(),
    setEnabled: jest.fn(),
};
jest.doMock(`../../../models/voice/useWakeListener`, () => ({
    useWakeListener: () => listener,
}));

const { default: HomeFoot } = await import(`./HomeFoot.vue`);

const role = (id: string, wakeWord: string): Role => ({ id, capabilities: [], wakeWord });
const named = (...words: readonly string[]): readonly WakeName[] => words.map((word) => ({ word, role: role(word.toLowerCase(), word) }));

const mount = mounting();
const render = async (): Promise<HTMLElement> => {
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: `/home/:sandbox`, name: `home`, component: defineComponent({ render: () => null }) }],
    });
    await router.push(`/home/own`);
    return mount(HomeFoot, { block: undefined }, { plugins: [(app) => app.use(router), installI18n] });
};
const switchText = (el: HTMLElement): string | undefined => el.querySelector(`[role="switch"]`)?.textContent?.trim();

beforeEach(() => {
    wakeNames.value = [];
    listener.enabled.value = false;
    listener.phase.value = `off`;
    listener.mode.value = `wake`;
    listener.names.value = [];
    listener.word.value = ``;
    listener.readiness.value = { state: `ready` };
    listener.resume.mockClear();
    listener.setEnabled.mockClear();
});

it.each([
    [`one wake word`, [`Leon`], `Listen for “Leon”`, `Say “Leon”`],
    [`several wake words`, [`Leon`, `Maya`, `Owen`], `Listen for “Leon”, “Maya”, or “Owen”`, `Say “Leon”, “Maya”, or “Owen”`],
])(`lists %s while off and while listening`, async (_case, words, offText, onText) => {
    wakeNames.value = named(...words);
    listener.names.value = words;
    listener.word.value = words[0] ?? ``;
    const el = await render();
    expect(switchText(el)).toBe(offText);
    listener.enabled.value = true;
    listener.phase.value = `listening`;
    await nextTick();
    expect(switchText(el)).toBe(onText);
});

it(`hides the switch with no wake words while off, and says so while enabled`, async () => {
    const el = await render();
    expect(switchText(el)).toBeUndefined();
    listener.enabled.value = true;
    await nextTick();
    expect(switchText(el)).toBe(`No name to listen for`);
});
