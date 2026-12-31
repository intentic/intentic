// A page turn never keeps a page from opening: without view transitions, for a reader who wants less motion, and cut short
// by the next press, the navigation lands and nothing of the turn is left on the page.
import "@intentic/testing/dom";
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { createApp, defineComponent, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter, type RouteMeta, RouterView } from "vue-router";
import type { PageName } from "../../lib/routes/links";
import { usePageTurn } from "./pageTurn";

const paths = { board: insidePath(`box-1`, page.agents()), assistant: insidePath(`box-1`, page.assistant()) };
const view = (name: string) => defineComponent({ render: () => h(`main`, { "data-area": `main`, "data-view": name }, h(`form`, { class: `composer-frame` })) });
const at = (name: PageName): RouteMeta => ({ frame: `inside`, page: name });

// What a browser does with the one it is given: takes its picture of the page, has it changed, and ends or cuts the turn.
const captures: (() => Promise<void>)[] = [];
const startViewTransition = (change: () => Promise<void>) => {
    const done = Promise.withResolvers<void>();
    captures.push(() => Promise.resolve(change()).then(done.resolve));
    return { ready: done.promise, finished: done.promise, updateCallbackDone: done.promise, skipTransition: () => undefined };
};
const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
};

const mount = async () => {
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [
            { path: paths.board, component: view(`board`), meta: at(`agents`) },
            { path: paths.assistant, component: view(`assistant`), meta: at(`assistant`) },
        ],
    });
    await router.push(paths.board);
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({
        setup() {
            const shell = ref<HTMLElement>();
            const { picture } = usePageTurn(shell);
            return () => h(`div`, { ref: shell, "data-picture": picture.value }, h(RouterView));
        },
    });
    app.use(router);
    app.mount(el);
    await settle();
    return { router, el, shown: () => el.querySelector(`[data-view]`)?.getAttribute(`data-view`), unmount: () => app.unmount() };
};
const left = () => [document.documentElement.dataset[`pageTurn`], document.querySelectorAll(`[style*="view-transition-name"]`).length];

let unmount: (() => void) | undefined;
beforeEach(() => {
    captures.length = 0;
});
afterEach(() => {
    unmount?.();
    unmount = undefined;
    document.body.innerHTML = ``;
    Reflect.deleteProperty(document, `startViewTransition`);
});

it(`opens the page at once in a browser without view transitions`, async () => {
    const { router, shown, ...rest } = await mount();
    ({ unmount } = rest);
    await router.push(paths.assistant);
    await settle();
    expect([shown(), ...left()]).toEqual([`assistant`, undefined, 0]);
});

it(`holds the page being left until the browser has its picture, then opens the next, and leaves nothing behind`, async () => {
    Object.assign(document, { startViewTransition });
    const { router, el, shown, ...rest } = await mount();
    ({ unmount } = rest);
    const opening = router.push(paths.assistant);
    await settle();
    expect([shown(), document.documentElement.dataset[`pageTurn`], el.querySelector(`[data-picture="true"]`) !== null]).toEqual([`board`, `to-assistant`, true]);
    await captures[0]?.();
    await opening;
    await settle();
    expect([shown(), ...left(), el.querySelector(`[data-picture="true"]`)]).toEqual([`assistant`, undefined, 0, null]);
});

it(`lands on the last page asked for when a press comes in the middle of a turn`, async () => {
    Object.assign(document, { startViewTransition });
    const { router, shown, ...rest } = await mount();
    ({ unmount } = rest);
    const first = router.push(paths.assistant);
    await settle();
    await captures[0]?.();
    await first;
    const second = router.push(paths.board);
    await settle();
    await captures[1]?.();
    await second;
    await settle();
    expect([shown(), ...left()]).toEqual([`board`, undefined, 0]);
});
