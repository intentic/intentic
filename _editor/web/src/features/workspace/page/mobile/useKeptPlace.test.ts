import "@intentic/testing/dom";
import { effectScope, nextTick, ref } from "vue";
import { useKeptPlace } from "./useKeptPlace";

const flush = async (): Promise<void> => {
    await nextTick();
    await nextTick();
};

const setup = () => {
    const scroller = ref<HTMLElement | undefined>(document.createElement(`div`));
    const place = ref(`dir:web`);
    const ready = ref(true);
    const scope = effectScope();
    const { onScroll, forget } = scope.run(() =>
        useKeptPlace({ scroller: () => scroller.value, place: () => place.value, ready: () => ready.value }),
    )!;
    const scrollTo = (top: number): void => {
        const element = scroller.value!;
        element.scrollTop = top;
        const event = new Event(`scroll`);
        Object.defineProperty(event, `target`, { value: element });
        onScroll(event);
    };
    return { scroller, place, ready, forget, scrollTo, stop: () => scope.stop() };
};

test(`a list is come back to where it was left, whatever was opened over it, and another starts at its top`, async () => {
    const { scroller, place, scrollTo, stop } = setup();
    await flush();
    scrollTo(400);
    scroller.value = undefined;
    await flush();
    scroller.value = document.createElement(`div`);
    await flush();
    expect(scroller.value.scrollTop).toBe(400);
    place.value = `dir:web/src`;
    await flush();
    expect(scroller.value.scrollTop).toBe(0);
    place.value = `dir:web`;
    await flush();
    expect(scroller.value.scrollTop).toBe(400);
    stop();
});

test(`a list still without its rows waits for them, and what it scrolls meanwhile is not the reader's place`, async () => {
    const { scroller, place, ready, scrollTo, stop } = setup();
    await flush();
    scrollTo(400);
    place.value = `dir:api`;
    ready.value = false;
    await flush();
    scrollTo(0);
    place.value = `dir:web`;
    await flush();
    scrollTo(0);
    ready.value = true;
    await flush();
    expect(scroller.value!.scrollTop).toBe(400);
    stop();
});

test(`a list told to forget its place starts at the top`, async () => {
    const { scroller, place, forget, scrollTo, stop } = setup();
    await flush();
    scrollTo(400);
    place.value = `dir:api`;
    await flush();
    forget(`dir:web`);
    place.value = `dir:web`;
    await flush();
    expect(scroller.value!.scrollTop).toBe(0);
    stop();
});
