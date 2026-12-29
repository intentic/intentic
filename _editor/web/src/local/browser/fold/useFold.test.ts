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

it(`is seen to go where it was folded by hand, and not where one tab gives way to another`, async () => {
    const { fold, to } = show(at(1, false));
    await to(at(1, true));
    expect([fold.isFolded.value, fold.isSliding.value]).toEqual([true, true]);
    await to(at(2, true));
    expect(fold.isSliding.value).toBe(false);
    await to(at(1, false));
    await to(at(2, true));
    expect([fold.isFolded.value, fold.isSliding.value]).toEqual([true, false]);
});

it(`is there, and still, for what needs it, and not where it was there anyway`, async () => {
    const { fold, to } = show(at(1, true));
    const seen: boolean[] = [];
    fold.withBar(() => seen.push(fold.isLent.value));
    await nextTick();
    expect([seen, fold.isSliding.value]).toEqual([[true], false]);
    await to(at(1, false));
    fold.withBar(() => seen.push(fold.isLent.value));
    expect(seen).toEqual([true, false]);
});

it.each([
    [`the bar`, `u`, true],
    [`what hangs from it`, `aside`, true],
    [`the tab it is in`, `[data-tab-id]`, true],
    [`the rest of the strip`, `b`, false],
    [`the picture of a program under it`, `[data-pane]`, false],
])(`hears of a press on %s`, (_name, where, stays) => {
    const { fold, press } = show(at(1, true));
    fold.withBar(() => {});
    press(where);
    expect(fold.isLent.value).toBe(stays);
});

it(`goes at Escape that nothing else took, with the keyboard back in the page`, () => {
    const { fold, focused } = show(at(1, true));
    const escape = (taken: boolean): void => {
        const event = new KeyboardEvent(`keydown`, { key: `Escape`, cancelable: true });
        if (taken) {
            event.preventDefault();
        }
        window.dispatchEvent(event);
    };
    fold.withBar(() => {});
    escape(true);
    expect([fold.isLent.value, focused.mock.calls.length]).toEqual([true, 0]);
    escape(false);
    expect([fold.isLent.value, fold.isSliding.value, focused.mock.calls.length]).toEqual([false, true, 1]);
});

it(`goes as the page has the keyboard, once the press that gave it that is over`, () => {
    jest.useFakeTimers();
    const { fold } = show(at(1, true));
    fold.withBar(() => {});
    window.dispatchEvent(new Event(`blur`));
    jest.advanceTimersByTime(100);
    expect(fold.isLent.value).toBe(true);
    // Asked for again by then.
    window.dispatchEvent(new Event(`focus`));
    jest.runAllTimers();
    expect(fold.isLent.value).toBe(true);
    window.dispatchEvent(new Event(`blur`));
    jest.runAllTimers();
    expect(fold.isLent.value).toBe(false);
});

it(`goes without a move as another tab comes to the front, and not as the one beside it is gone to`, async () => {
    const beside = [tab(1, { split: 7 }), tab(2), tab(3, { program: `app`, split: 7 })];
    const { fold, to } = show({ ...at(3, true), tabs: beside });
    fold.withBar(() => {});
    await to({ ...at(1, true), tabs: beside });
    expect(fold.isLent.value).toBe(true);
    await to({ ...at(2, true), tabs: beside });
    expect([fold.isFolded.value, fold.isLent.value, fold.isSliding.value]).toEqual([true, false, false]);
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
    expect(fold.isLent.value).toBe(true);
    escape(() => history.remove());
    expect(fold.isLent.value).toBe(false);
    const again = await opened();
    press(`u`);
    escape(() => again.remove());
    expect(fold.isLent.value).toBe(true);
});

it(`tells of what came to it unseen, until it is seen`, async () => {
    const { fold, news } = show(at(1, true));
    const comes = async (number: number): Promise<void> => {
        news.value = number;
        await nextTick();
    };
    await comes(4);
    expect(fold.hasNews.value).toBe(true);
    fold.withBar(() => {});
    await nextTick();
    fold.close();
    await nextTick();
    expect(fold.hasNews.value).toBe(false);
    await comes(5);
    expect(fold.hasNews.value).toBe(true);
});
