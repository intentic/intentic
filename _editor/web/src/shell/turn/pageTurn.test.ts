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
const left = () => [document.documentElement.dataset[`turn`], document.querySelectorAll(`[style*="view-transition-name"]`).length];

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
    expect([shown(), document.documentElement.dataset[`turn`], el.querySelector(`[data-picture="true"]`) !== null]).toEqual([`board`, `to-assistant`, true]);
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

// What another address puts on a stage costs no picture of the window: the stage keeps the one being left by itself.
it.each<[string, string, string, boolean]>([
    [`another page where the shell has a stage`, ``, `/devices`, false],
    [`another page where it has none`, `none`, `/devices`, true],
    [`another tab on the stage of tabs`, `tab`, `/settings/usage`, false],
    [`another tab, and all that was open on the last`, `tab`, `/settings/usage?view=limits`, false],
    [`another part on a stage that goes by it`, `section`, `/settings/access?section=shared`, false],
    [`another part with no stage of its own`, `tab`, `/settings/access?section=shared`, true],
    [`a thing opened out of a list`, `section`, `/settings/access?section=shared&device=ada`, true],
])(`sees to %s`, async (_name, by, to, isTurned) => {
    Object.assign(document, { startViewTransition });
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [
            { path: `/settings/:tab`, component: view(`settings`), meta: at(`sandboxSettings`) },
            { path: `/devices`, component: view(`devices`), meta: at(`devices`) },
        ],
    });
    await router.push(`/settings/access`);
    const el = document.body.appendChild(document.createElement(`div`));
    const app = createApp({
        setup() {
            const shell = ref<HTMLElement>();
            usePageTurn(shell);
            return () => h(`div`, { ref: shell }, h(`main`, { "data-area": `main` }, by === `none` ? [] : [h(`div`, { "data-stage": by }), h(RouterView)]));
        },
    });
    app.use(router);
    app.mount(el);
    unmount = () => app.unmount();
    await settle();
    const landed = router.push(to);
    await settle();
    expect(captures.length).toBe(isTurned ? 1 : 0);
    await captures[0]?.();
    await landed;
    expect(router.currentRoute.value.fullPath).toBe(to);
});
