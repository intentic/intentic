import "@intentic/testing/dom";
import { BottomSheet, LeaveAsk, leaveBackWith, leaveUnasked, mayLeave, Modal, overlayBackSettled } from "@intentic/ui";
import PrimeVue from "primevue/config";
import { h, nextTick, type Ref, ref, type VNodeChild } from "vue";
import { mounting } from "../../testing/mounting";

/* A FORM HOLDING WHAT MAY BE KEPT NOWHERE ASKS ONCE BEFORE IT IS LEFT: by the page's own ways out, by a phone's Back, and by
   whatever closes the dialog or the sheet it stands in. One holding nothing never asks. */

const mobile = ref(false);
// The width is a singleton read when the kit is imported (useDevice), so the phone is said by the module itself.
jest.mock(`../../../../ui/src/composables/useDevice.js`, () => ({
    useDevice: () => ({ device: ref(`mobile`), mobile, coarse: mobile, keyboardInset: ref(0), keyboardOpen: ref(false) }),
}));

const draw = mounting();
const settle = async (ms = 30): Promise<void> => {
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, ms));
    await overlayBackSettled();
    await nextTick();
};
const question = (): HTMLElement | undefined =>
    [...document.querySelectorAll<HTMLElement>(`.p-dialog`)].find((box) => box.textContent.includes(`Leave without saving?`));
const say = async (answer: `Leave` | `Cancel`): Promise<void> => {
    [...question()!.querySelectorAll(`button`)].find((button) => button.textContent.trim() === answer)!.click();
    await settle();
};

// The form: a secret somebody is typing, thrown away once they leave all the same.
const typed = ref(``);
const form = (): VNodeChild => h(LeaveAsk, { when: typed.value !== ``, onLeave: () => (typed.value = ``) });
const show = (body: () => VNodeChild): void => {
    draw(() => h(`div`, [body()]), {}, { plugins: [(app) => app.use(PrimeVue)] });
};

const stepped = jest.fn();
beforeEach(() => {
    mobile.value = false;
    typed.value = ``;
    stepped.mockClear();
    leaveBackWith(stepped);
    history.replaceState({ position: 3 }, ``);
});

describe(`a page's own form`, () => {
    it(`lets an empty one go at once, without a question`, () => {
        show(form);
        expect(mayLeave()).toBe(true);
    });

    it(`stays with its words on Cancel, and goes without them on Leave`, async () => {
        show(form);
        typed.value = `hunter2`;
        await nextTick();

        const first = mayLeave();
        await settle();
        await say(`Cancel`);
        expect(await first).toBe(false);
        expect(typed.value).toBe(`hunter2`);

        const second = mayLeave();
        await settle();
        await say(`Leave`);
        expect(await second).toBe(true);
        expect(typed.value).toBe(``);
        expect(mayLeave()).toBe(true);
    });

    it(`asks a phone's Back, which leaves on yes alone, and holds no step back while it is empty`, async () => {
        mobile.value = true;
        show(form);
        await settle();
        expect(history.state).toEqual({ position: 3 });

        typed.value = `hunter2`;
        await settle();
        history.back();
        await settle();
        expect(question()?.textContent).toContain(`Leave without saving?`);
        await say(`Cancel`);
        expect(stepped).not.toHaveBeenCalled();
        expect(typed.value).toBe(`hunter2`);

        history.back();
        await settle();
        await say(`Leave`);
        expect(stepped).toHaveBeenCalledTimes(1);
        expect(typed.value).toBe(``);
        // Every entry it held is given back, so the step taken is the page's own.
        expect(history.state).toMatchObject({ position: 3 });
    });

    it(`is let go unasked where the page is swapped under a cover`, async () => {
        show(form);
        typed.value = `hunter2`;
        await nextTick();
        leaveUnasked();
        expect(typed.value).toBe(``);
    });
});

for (const [name, box] of [
    [`dialog`, (open: Ref<boolean>) => h(Modal, { open: open.value, header: `Add a key`, "onUpdate:open": (up: boolean) => (open.value = up) }, () => form())],
    [`sheet`, (open: Ref<boolean>) => h(BottomSheet, { modelValue: open.value, "onUpdate:modelValue": (up: boolean) => (open.value = up) }, () => form())],
] as const) {
    describe(`a form in a ${name}`, () => {
        const escape = async (): Promise<void> => {
            document.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Escape`, code: `Escape`, bubbles: true }));
            await settle();
        };

        it(`closes on Escape at once while it is empty, and asks once something is typed`, async () => {
            const open = ref(true);
            show(() => box(open));
            await settle();
            typed.value = `hunter2`;
            await nextTick();
            await escape();
            expect(open.value).toBe(true);
            await say(`Cancel`);
            expect(open.value).toBe(true);
            expect(typed.value).toBe(`hunter2`);

            typed.value = ``;
            await nextTick();
            await escape();
            expect(question()).toBeUndefined();
            expect(open.value).toBe(false);
        });

        it(`asks a phone's Back, closes on yes, and leaves the page where it was`, async () => {
            mobile.value = true;
            const open = ref(true);
            show(() => box(open));
            await settle();
            typed.value = `hunter2`;
            await nextTick();
            history.back();
            await settle();
            expect(open.value).toBe(true);
            await say(`Leave`);
            expect(open.value).toBe(false);
            expect(typed.value).toBe(``);
            await settle();
            expect(history.state).toMatchObject({ position: 3 });
            expect(stepped).not.toHaveBeenCalled();
        });
    });
}
