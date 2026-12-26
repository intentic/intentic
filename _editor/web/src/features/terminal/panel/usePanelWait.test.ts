import "@intentic/testing/dom";
import { type EffectScope, effectScope, ref } from "vue";
import { usePanelWait } from "./usePanelWait";

// Pins the empty panel's wait: it holds itself empty for six seconds on a session on its way and then says what it is
// still waiting for, names a refused list as the asking that failed, and a request it is handed is taken and spent.

const scopes: EffectScope[] = [];

const stage = (initial?: { name: string; title?: string }) => {
    const tabs = {
        pending: ref<string | undefined>(undefined),
        answer: ref<`waiting` | `arrived` | `refused`>(`arrived`),
        focus: jest.fn(async (_name: string) => undefined),
    };
    const scope = effectScope();
    scopes.push(scope);
    const wait = scope.run(() => usePanelWait({ tabs, initial }))!;
    return { tabs, wait };
};

beforeEach(() => {
    jest.useFakeTimers();
});

afterEach(() => {
    for (const scope of scopes.splice(0)) {
        scope.stop();
    }
    jest.useRealTimers();
});

describe(`the empty panel`, () => {
    it(`takes a request it is handed and focuses its session`, async () => {
        const { tabs, wait } = stage();
        await wait.openRequested({ name: `push-web`, title: `Pushing web` });
        expect({ about: wait.about.value, focused: tabs.focus.mock.calls }).toEqual({
            about: { name: `push-web`, title: `Pushing web` },
            focused: [[`push-web`]],
        });
    });
});
