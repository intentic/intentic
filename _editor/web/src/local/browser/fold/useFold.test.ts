import "@intentic/testing/dom";
import { createApp, nextTick, ref, shallowRef } from "vue";
import type { LocalBrowserState, LocalBrowserTab } from "../../../app/environments/localHost";
import { type Fold, useFold } from "./useFold";

const tab = (id: number, more: Partial<LocalBrowserTab> = {}): LocalBrowserTab => ({
    id,
    url: `https://${id}.test/`,
    loading: false,
    back: false,
    forward: false,
    ...more,
});
const TABS = [tab(1), tab(2), tab(3, { program: `app` })];
const at = (active: number, fold: boolean | undefined, laid = [active]): LocalBrowserState => ({ tabs: TABS, active, laid, closed: [], fold });

/** The browser's page with its strip, its bar and a pane, and `first` in front; how often the page was given the keyboard. */
const shown = (first: LocalBrowserState | undefined) => {
    document.body.innerHTML = `<div id="app"></div><main><i data-tab-id="1"></i><b></b><nav><u></u></nav><p data-pane="1"></p></main><aside></aside>`;
    const part = (where: string): HTMLElement => document.querySelector<HTMLElement>(where) ?? document.body;
    const state = shallowRef(first);
    const news = ref(0);
    const focused = jest.fn(async () => {});
    const made: { fold?: Fold } = {};
    const app = createApp({
        setup: () => {
            made.fold = useFold({ focusPage: focused }, () => state.value, {
                root: ref(part(`main`)),
                bar: ref(part(`nav`)),
                news: () => news.value,
            });
            return () => null;
        },
    });
    app.mount(part(`#app`));
    const { fold } = made;
    if (fold === undefined) {
        throw new Error(`not set up`);
    }
    const press = (where: string): void => void part(where).dispatchEvent(new Event(`pointerdown`, { bubbles: true }));
    const to = async (now: LocalBrowserState): Promise<void> => {
        state.value = now;
        await nextTick();
    };
    return { app, fold, news, focused, press, to };
};
let up: ReturnType<typeof shown> | undefined;
const show = (first: LocalBrowserState | undefined) => (up = shown(first));
afterEach(() => {
    up?.app.unmount();
    document.body.replaceChildren();
    jest.useRealTimers();
});

it(`is away over the first thing in front at once, laid or not`, async () => {
    const { fold, to } = show(undefined);
    expect(fold.isFolded.value).toBe(false);
    await to(at(1, true, []));
    expect(fold.isFolded.value).toBe(true);
});

it(`stands until the page that is to lie there does, but not for one that never comes`, async () => {
    jest.useFakeTimers();
    const { fold, to } = show(at(2, false));
    await to(at(1, true, []));
    expect(fold.isFolded.value).toBe(false);
    await to(at(1, true, [1]));
    expect(fold.isFolded.value).toBe(true);
    await to(at(2, false));
    expect(fold.isFolded.value).toBe(false);
    await to(at(1, true, []));
    jest.advanceTimersByTime(300);
    expect(fold.isFolded.value).toBe(true);
    // A program's window is put there without a word.
    await to(at(2, undefined));
    await to(at(3, true, []));
    expect(fold.isFolded.value).toBe(true);
});

it(`comes out at a press on the tab and goes at the next, with the keyboard back in the page`, () => {
    const { fold, focused } = show(at(1, true));
    fold.toggle();
    expect([fold.isOpen.value, fold.isSliding.value]).toEqual([true, true]);
    expect(focused).not.toHaveBeenCalled();
    fold.toggle();
    expect(fold.isOpen.value).toBe(false);
    expect(focused).toHaveBeenCalledTimes(1);
});

it(`does not come out where it is not away`, () => {
    const { fold } = show(at(1, false));
    fold.toggle();
    expect(fold.isOpen.value).toBe(false);
});

it.each([
    [`the bar`, `u`, true],
    [`what hangs from it`, `aside`, true],
    [`the tab it is in`, `[data-tab-id]`, true],
    [`the rest of the strip`, `b`, false],
    [`the picture of a program under it`, `[data-pane]`, false],
])(`hears of a press on %s`, (_name, where, stays) => {
    const { fold, press } = show(at(1, true));
    fold.toggle();
    press(where);
    expect(fold.isOpen.value).toBe(stays);
});

it(`goes with the keyboard: at Escape that nothing else took, and as the page has it`, () => {
    const { fold } = show(at(1, true));
    const escape = (taken: boolean): void => {
        const event = new KeyboardEvent(`keydown`, { key: `Escape`, cancelable: true });
        if (taken) {
            event.preventDefault();
        }
        window.dispatchEvent(event);
    };
    fold.toggle();
    escape(true);
    expect(fold.isOpen.value).toBe(true);
    escape(false);
    expect(fold.isOpen.value).toBe(false);
    fold.toggle();
    window.dispatchEvent(new Event(`blur`));
    expect(fold.isOpen.value).toBe(false);
});

describe(`over an app`, () => {
    it(`is a row, and over a site it is not`, async () => {
        const { fold, to } = show(at(1, true));
        fold.toggle();
        expect([fold.isOpen.value, fold.isRow.value]).toEqual([true, false]);
        await to(at(3, true));
        expect(fold.isRow.value).toBe(false);
        fold.toggle();
        expect([fold.isOpen.value, fold.isRow.value]).toEqual([true, true]);
    });

    it(`stays out while the app and the strip are worked in, until the press that put it out`, () => {
        const { fold, press, focused } = show(at(3, true));
        fold.toggle();
        window.dispatchEvent(new Event(`blur`));
        press(`b`);
        press(`[data-pane]`);
        expect(fold.isRow.value).toBe(true);
        expect(focused).not.toHaveBeenCalled();
        fold.toggle();
        expect([fold.isOpen.value, fold.isRow.value]).toEqual([false, false]);
        expect(focused).toHaveBeenCalledTimes(1);
    });

    it(`goes with what it came out for`, async () => {
        const { fold, press } = show(at(3, true));
        fold.withBar(() => document.body.append(document.createElement(`section`)));
        await nextTick();
        await nextTick();
        expect(fold.isRow.value).toBe(true);
        press(`[data-pane]`);
        expect(fold.isOpen.value).toBe(false);
    });

    it(`is still there as the one beside it is gone to`, async () => {
        const beside = [tab(1, { split: 7 }), tab(3, { program: `app`, split: 7 })];
        const { fold, to } = show({ ...at(3, true), tabs: beside });
        fold.toggle();
        await to({ ...at(1, true), tabs: beside });
        expect(fold.isRow.value).toBe(true);
    });
});

it(`goes without a move as another tab comes to the front`, async () => {
    const { fold, to } = show(at(1, true));
    fold.toggle();
    await to(at(2, true));
    expect([fold.isFolded.value, fold.isOpen.value, fold.isSliding.value]).toEqual([true, false, false]);
});

it(`is there, and still, for what hangs from it`, async () => {
    const { fold } = show(at(1, true));
    const seen: boolean[] = [];
    fold.withBar(() => seen.push(fold.isOpen.value));
    await nextTick();
    expect([seen, fold.isSliding.value]).toEqual([[true], false]);
});

it(`goes with what it came out for, but not where that kept the key to itself or the bar was pressed since`, async () => {
    jest.useFakeTimers();
    const { fold, press } = show(at(1, true));
    const opened = async (): Promise<Element> => {
        const panel = document.createElement(`section`);
        fold.withBar(() => document.body.append(panel));
        await nextTick();
        await nextTick();
        return panel;
    };
    const escape = (does: () => void): void => {
        const event = new KeyboardEvent(`keydown`, { key: `Escape`, cancelable: true });
        event.preventDefault();
        window.dispatchEvent(event);
        does();
        jest.runAllTimers();
    };
    const history = await opened();
    escape(() => {});
    expect(fold.isOpen.value).toBe(true);
    escape(() => history.remove());
    expect(fold.isOpen.value).toBe(false);
    const again = await opened();
    press(`u`);
    escape(() => again.remove());
    expect(fold.isOpen.value).toBe(true);
});

it(`tells of what came to it unseen, until it is seen`, async () => {
    const { fold, news } = show(at(1, true));
    const comes = async (number: number): Promise<void> => {
        news.value = number;
        await nextTick();
    };
    await comes(4);
    expect(fold.hasNews.value).toBe(true);
    fold.toggle();
    await nextTick();
    fold.toggle();
    await nextTick();
    expect(fold.hasNews.value).toBe(false);
    await comes(5);
    expect(fold.hasNews.value).toBe(true);
});
