import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { h } from "vue";
import { createMemoryHistory, createRouter, RouterView, type Router } from "vue-router";
import { LOCAL_NAVIGATE_EVENT } from "../../app/environments/local";
import { LINK_HOST, type LocalHost } from "../../app/environments/localHost";
import { localRoutes } from "../../router/localRoutes";
import { mounting } from "../../testing/mounting";
import NothingOpen from "./NothingOpen.vue";
import OwnTab from "./OwnTab.vue";

// The app's main window on Intentic OS: which of its pages there are, what its tab is told of the one shown, and what
// happens to the tab once there is none.

const mount = mounting();

let told: string[] = [];
const host = (over: Partial<LocalHost> = {}): LocalHost => ({
    ...LINK_HOST,
    tab: { shows: (page, title) => void told.push(`${page}: ${title}`), done: () => void told.push(`done`) },
    ...over,
});
beforeEach(() => {
    told = [];
});
afterEach(() => {
    delete window.__INTENTIC_LOCAL_HOST__;
});

const page = (words: string) => ({ render: () => h(`p`, words) });

const opened = async (at: string): Promise<{ readonly router: Router; readonly drawn: HTMLElement }> => {
    window.__INTENTIC_LOCAL_HOST__ = host();
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [
            {
                path: `/`,
                component: OwnTab,
                children: [
                    { path: `passwords`, component: page(`kept`), meta: { title: () => `Passwords` } },
                    { path: `repair`, component: page(`mending`), meta: { title: () => `Repair` } },
                    { path: `/:pathMatch(.*)*`, component: NothingOpen },
                ],
            },
        ],
    });
    await router.push(at);
    return { router, drawn: mount(RouterView, {}, { plugins: [(app) => app.use(router)] }) };
};

it(`calls its tab after the page shown, and after the next one the app asks for`, async () => {
    const { drawn } = await opened(`/passwords`);
    window.dispatchEvent(new CustomEvent(LOCAL_NAVIGATE_EVENT, { detail: { path: `/repair` } }));
    await waitFor(() => expect(drawn.textContent).toBe(`mending`));
    expect(told).toEqual([`passwords: Passwords`, `repair: Repair`]);
});

it(`lets its tab go once there is no page to show`, async () => {
    const { router } = await opened(`/passwords`);
    await router.push(`/workspace`);
    await waitFor(() => expect(told).toEqual([`passwords: Passwords`, `done`]));
});

it(`has the PC's own pages and no files, agents or devices, where a window on a folder has them all`, () => {
    const views = [{ path: `passwords`, title: () => `Passwords`, load: () => Promise.resolve(page(`kept`)) }];
    const nameOf = (at: string, routes: ReturnType<typeof localRoutes>) => createRouter({ history: createMemoryHistory(), routes }).resolve(at).name;
    const asked = [`/passwords`, `/workspace`, `/agents`, `/device`];
    // SAFETY: only what a route is built from is read, which is each view's address and name.
    window.__INTENTIC_LOCAL_HOST__ = host({ views } as unknown as Partial<LocalHost>);
    const own = localRoutes();
    delete window.__INTENTIC_LOCAL_HOST__;
    expect([asked.map((at) => nameOf(at, own)), nameOf(`/agents`, localRoutes())]).toEqual([
        [`passwords`, `local-nothing`, `local-nothing`, `local-nothing`],
        `local-agents`,
    ]);
});
