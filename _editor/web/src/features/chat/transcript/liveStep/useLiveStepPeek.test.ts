import "@intentic/testing/dom";
import { type App, createApp, defineComponent, h, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { type LiveStep, liveStepOf } from "./liveStep";
import { type LiveStepPeek, provideLiveStepPeek, useLiveStepPeek } from "./useLiveStepPeek";

const FIRST = liveStepOf(`Bash`, `cd /work; pnpm test`)!;
const SECOND = liveStepOf(`Bash`, `cd /work; pnpm build`)!;

// A status line, standing for as long as it is mounted.
const Line = defineComponent(() => {
    const peek = useLiveStepPeek()!;
    const pill = ref<HTMLElement>();
    let unstand: (() => void) | undefined;
    onMounted(() => (unstand = peek.stand(pill.value!)));
    onBeforeUnmount(() => unstand?.());
    return () => h(`div`, { ref: pill });
});

let app: App | undefined;
let peek: LiveStepPeek;
// Which row of the column the line stands under, if the turn is live at all.
const row = ref<number>();
const conversation = ref(`agent-1`);

beforeEach(() => {
    jest.useFakeTimers();
    row.value = 1;
    conversation.value = `agent-1`;
    app = createApp({
        setup: () => {
            peek = provideLiveStepPeek(() => conversation.value);
            return () => (row.value === undefined ? undefined : h(Line, { key: row.value }));
        },
    });
    app.mount(document.body.appendChild(document.createElement(`div`)));
});

afterEach(() => {
    app?.unmount();
    document.body.innerHTML = ``;
    jest.useRealTimers();
});

const rest = (step: LiveStep | undefined): void => {
    peek.arrive();
    peek.point(() => step);
    jest.advanceTimersByTime(400);
};
const escape = (): KeyboardEvent => {
    const event = new KeyboardEvent(`keydown`, { key: `Escape`, bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    return event;
};

describe(`provideLiveStepPeek`, () => {
    it(`raises the card for a pointer that rests, not for one passing over`, () => {
        peek.arrive();
        peek.point(() => FIRST);
        jest.advanceTimersByTime(100);
        peek.leave();
        jest.advanceTimersByTime(1_000);
        expect(peek.open.value).toBe(false);

        rest(FIRST);
        expect(peek.open.value).toBe(true);
        expect(peek.held.value).toBe(FIRST);
    });

    it(`raises nothing where the line already says it all`, () => {
        rest(undefined);
        expect(peek.open.value).toBe(false);
    });

    it(`stays while the pointer crosses into it, and goes once the pointer has left both`, () => {
        rest(FIRST);
        peek.leave();
        jest.advanceTimersByTime(100);
        peek.enterCard();
        jest.advanceTimersByTime(1_000);
        expect(peek.open.value).toBe(true);

        peek.leaveCard();
        jest.advanceTimersByTime(1_000);
        expect(peek.open.value).toBe(false);
    });

    it(`keeps the step it was raised on when the agent takes another`, () => {
        rest(FIRST);
        peek.point(() => SECOND);
        jest.advanceTimersByTime(1_000);
        peek.press(SECOND);
        expect(peek.held.value).toBe(FIRST);
    });

    it(`is kept by a press with the pointer gone, and closed by the next one`, () => {
        rest(FIRST);
        peek.press(FIRST);
        peek.leave();
        jest.advanceTimersByTime(1_000);
        expect(peek.open.value).toBe(true);

        peek.press(SECOND);
        expect(peek.open.value).toBe(false);
        // The pointer is still where it pressed: moving it there does not bring back what it just closed.
        peek.point(() => SECOND);
        jest.advanceTimersByTime(1_000);
        expect(peek.open.value).toBe(false);
    });

    it(`follows the line to the row it is drawn under next, without closing`, async () => {
        peek.press(FIRST);
        const was = peek.anchor.value;
        row.value = 2;
        await nextTick();
        await nextTick();
        expect(peek.open.value).toBe(true);
        expect(peek.anchor.value).not.toBe(was);
        expect(peek.anchor.value?.isConnected).toBe(true);
    });

    it(`closes with the turn, and when the column shows another conversation`, async () => {
        peek.press(FIRST);
        row.value = undefined;
        await nextTick();
        await nextTick();
        expect(peek.open.value).toBe(false);

        row.value = 3;
        await nextTick();
        peek.press(FIRST);
        conversation.value = `agent-2`;
        await nextTick();
        expect(peek.open.value).toBe(false);
    });

    it(`takes the Escape that closes it, so the composer does not stop the turn on the same press`, async () => {
        const composer = jest.fn();
        document.body.addEventListener(`keydown`, composer);
        peek.press(FIRST);
        await nextTick();
        escape();
        expect(peek.open.value).toBe(false);
        expect(composer).not.toHaveBeenCalled();

        await nextTick();
        escape();
        expect(composer).toHaveBeenCalledTimes(1);
        document.body.removeEventListener(`keydown`, composer);
    });
});
