// A send is booked by a gesture (leaving the picker, a press outside it, Enter), once, and never by the picker leaving
// the screen.
import "@intentic/testing/dom";
import { h, nextTick, ref } from "vue";
import { mounting } from "../../../../testing/mounting";
import LaterTimePicker from "./LaterTimePicker.vue";

const at = (month: number, day: number, hour = 0, minute = 0): number => new Date(2026, month - 1, day, hour, minute).getTime();
// A Sunday afternoon: the window runs from today to Tuesday, November 10.
const NOW = at(10, 11, 14, 20);

const mount = mounting();
const commit = jest.fn();
const open = ref(true);
let host: HTMLElement;
let outside: HTMLButtonElement;
beforeEach(() => {
    commit.mockClear();
    open.value = true;
});
const show = (initial?: number): void => {
    host = mount({ render: () => (open.value ? h(LaterTimePicker, { now: NOW, initial, onCommit: commit }) : undefined) });
    outside = document.createElement(`button`);
    document.body.append(outside);
};

const pick = async (day: number): Promise<void> => {
    host.querySelector<HTMLButtonElement>(`[data-day="${day}"]`)!.click();
    await nextTick();
};
const field = (): HTMLInputElement => host.querySelector(`input`)!;
const type = async (text: string): Promise<void> => {
    field().value = text;
    field().dispatchEvent(new Event(`input`));
    await nextTick();
};
const key = async (target: Element, name: string): Promise<void> => {
    target.dispatchEvent(new KeyboardEvent(`keydown`, { key: name, bubbles: true }));
    await nextTick();
};
const blur = (): boolean => field().dispatchEvent(new FocusEvent(`focusout`, { bubbles: true, relatedTarget: outside }));
// Focus leaving the picker for the page beyond it, as a Tab out of the panel does.
const leave = async (): Promise<void> => {
    await key(field(), `Tab`);
    blur();
    await nextTick();
};

it.each<[string, number | undefined, () => Promise<unknown>, number | undefined]>([
    [
        `a day and a typed time as focus leaves`,
        undefined,
        async () => {
            await pick(at(10, 14));
            await type(`1530`);
            await leave();
        },
        at(10, 14, 15, 30),
    ],
    [
        `a day alone, at nine, on a press outside`,
        undefined,
        async () => {
            await pick(at(10, 16));
            outside.dispatchEvent(new Event(`pointerdown`, { bubbles: true }));
        },
        at(10, 16, 9),
    ],
    [
        `a time alone on Enter`,
        undefined,
        async () => {
            await type(`9pm`);
            await key(field(), `Enter`);
        },
        at(10, 11, 21),
    ],
    [
        `nothing when focus is taken without a gesture`,
        undefined,
        async () => {
            await pick(at(10, 16));
            blur();
        },
        undefined,
    ],
    [
        `nothing on Escape`,
        undefined,
        async () => {
            await pick(at(10, 22));
            await key(host.firstElementChild!, `Escape`);
        },
        undefined,
    ],
    [
        `nothing on Back`,
        undefined,
        async () => {
            await pick(at(10, 22));
            host.querySelector<HTMLButtonElement>(`button[aria-label="Back"]`)!.click();
        },
        undefined,
    ],
    [`nothing when the reader only looked`, at(10, 14, 15, 30), leave, undefined],
    [
        `nothing for the time it already had`,
        at(10, 14, 15, 30),
        async () => {
            await pick(at(10, 14));
            await leave();
        },
        undefined,
    ],
    [
        `nothing already passed`,
        undefined,
        async () => {
            await pick(at(10, 11));
            await type(`13:00`);
            await leave();
        },
        undefined,
    ],
    [
        `nothing that is no time`,
        undefined,
        async () => {
            await pick(at(10, 11));
            await type(`25:00`);
            await leave();
        },
        undefined,
    ],
])(`books %s, once, however it then closes`, async (_name, initial, act, booked) => {
    show(initial);
    await act();
    open.value = false;
    await nextTick();
    expect(commit.mock.calls).toEqual(booked === undefined ? [] : [[booked]]);
});

it(`offers no day past the window`, () => {
    show();
    expect(host.querySelector<HTMLButtonElement>(`[data-day="${at(11, 10)}"]`)?.disabled).toBe(false);
    expect(host.querySelector<HTMLButtonElement>(`[data-day="${at(11, 11)}"]`)?.disabled).toBe(true);
});
