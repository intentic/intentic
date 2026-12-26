import "@intentic/testing/dom";
import { nextTick, ref } from "vue";
import { inSetup } from "../../../../testing/inSetup";

const warmEditor = jest.fn();
jest.doMock("../../files/useMonaco", () => ({ useMonaco: () => ({ warmEditor }) }));
const { useEditorWarmth } = await import("./useEditorWarmth");

const reading = () => {
    const open = ref<string>();
    const diff = ref<string>();
    return { open, diff, ...inSetup(() => useEditorWarmth({ open, diff, lang: () => `typescript` })) };
};

beforeEach(() => {
    warmEditor.mockClear();
    jest.useFakeTimers();
});
afterEach(() => void jest.useRealTimers());

it(`loads the editor a second after the last touch, and not over an open file or a page left`, () => {
    const { result, open, stop } = reading();
    result.warmAtRest();
    jest.advanceTimersByTime(999);
    result.warmAtRest();
    jest.advanceTimersByTime(999);
    expect(warmEditor).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(warmEditor.mock.calls).toEqual([[`typescript`]]);

    open.value = `src/a.ts`;
    result.warmAtRest();
    jest.advanceTimersByTime(1_000);
    open.value = undefined;
    result.warmAtRest();
    stop();
    jest.advanceTimersByTime(1_000);
    expect(warmEditor).toHaveBeenCalledTimes(1);
});

it(`loads it for a diff as soon as the press is drawn, in that file's language, and not for one read another way`, async () => {
    const { diff } = reading();
    diff.value = `src/main.rs`;
    await nextTick();
    expect(warmEditor).not.toHaveBeenCalled();
    jest.advanceTimersByTime(50);
    expect(warmEditor.mock.calls).toEqual([[`rust`]]);
    for (const path of [`README.md`, `logo.png`, `rows.csv`, `letter.docx`]) {
        diff.value = path;
        await nextTick();
        jest.advanceTimersByTime(50);
    }
    expect(warmEditor).toHaveBeenCalledTimes(1);
});
