import "@intentic/testing/dom";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { ViewRegistration } from "@intentic/extension-api";
import { createApp, defineComponent, h, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";

const reachable = ref(true);
const activeSandboxId = ref<string | undefined>(`demo`);
jest.doMock(`../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ reachable, activeSandboxId }) }));
jest.doMock(`../../app/storage/activeSandbox`, () => ({ activeSandboxId }));
jest.doMock(`../../client/sandbox/useTier`, () => ({ useTier: () => ({ isGuest: ref(false), homeOnly: ref(false) }) }));
// The pages' own reads are the daemon's; what is asked of a door here is a view's.
jest.doMock(`./sources/sectionReads`, () => ({
    readsBehind: ({ params }: { params: Record<string, string> }) => (params[`ext`] === `inbox` ? [findings, held] : []),
}));

const { asyncView } = await import("../../components/asyncView");
const { registerView } = await import("../../workbench/views/registry");
const { hubOpensOn, lazySection } = await import("../../workbench/hub/lazySection");
const { useDoorWarmth, warmDoor } = await import("./doorWarmth");

const findings = { key: `findings`, band: `rail`, have: () => false, read: jest.fn(() => Promise.resolve()) };
const held = { key: `held`, band: `rail`, have: () => true, read: jest.fn(() => Promise.resolve()) };
const host = jest.fn(() => Promise.resolve({ default: { render: () => h(`div`) } }));
const view = jest.fn(() => Promise.resolve({ render: () => h(`div`) }));
const usage = jest.fn(() => Promise.resolve({ default: { render: () => h(`div`) } }));
const overview = jest.fn(() => Promise.resolve({ default: { render: () => h(`div`) } }));
// Settings names its sections as its own code is read, so nothing knows them before.
const settings = jest.fn(async () => {
    const sections = { overview: lazySection(`overview`, overview), usage: lazySection(`usage`, usage) };
    hubOpensOn(`sandboxSettings`, (tab = `overview`) => sections[tab as keyof typeof sections]);
    return { default: { render: () => h(`div`) } };
});

const router = createRouter({
    history: createMemoryHistory(),
    routes: [
        { path: `/s/:sandbox/settings/:tab?`, component: asyncView(settings) },
        { path: `/s/:sandbox/ext/:ext/:key?`, component: asyncView(host) },
        { path: `/:rest(.*)*`, component: { render: () => h(`div`) } },
    ],
});
const registration: ViewRegistration = { id: `inbox`, label: `Inbox`, surface: `rail`, detect: () => [], view };

let app: ReturnType<typeof createApp> | undefined;
const rail = (): HTMLElement => {
    const root = document.createElement(`div`);
    document.body.append(root);
    app = createApp(
        defineComponent({
            setup: () => {
                const { pointerenter, pointerover, pointerleave, pointerdown, focusin } = useDoorWarmth();
                return () =>
                    h(
                        `nav`,
                        {
                            onPointerenter: pointerenter,
                            onPointerover: pointerover,
                            onPointerleave: pointerleave,
                            onPointerdown: pointerdown,
                            onFocusin: focusin,
                        },
                        [h(`a`, { href: `/s/demo/ext/inbox` }, [h(`span`)]), h(`a`, { href: `/s/demo/contacts` })],
                    );
            },
        }),
    );
    app.use(router).mount(root);
    return root;
};
const over = (at: Element | null | undefined, type = `pointerover`): void => void at?.dispatchEvent(new Event(type, { bubbles: true }));

beforeEach(() => {
    jest.useFakeTimers();
    findings.read.mockClear();
});
afterEach(() => {
    jest.useRealTimers();
    app?.unmount();
    document.body.innerHTML = ``;
    activeSandboxId.value = `demo`;
    reachable.value = true;
});

// A press comes about a fifth of a second after the pointer does, which is what a section's first reads take.
it(`opens a section as the pointer rests on its icon, and nothing for one swept past`, async () => {
    const registered = registerView(`builtin`, registration);
    const [inbox, contacts] = rail().querySelectorAll(`a`);

    over(inbox?.firstElementChild);
    await advanceTimersByTimeAsync(20);
    over(contacts);
    await advanceTimersByTimeAsync(200);
    expect(host).not.toHaveBeenCalled();
    expect(findings.read).not.toHaveBeenCalled();

    over(inbox?.firstElementChild);
    await advanceTimersByTimeAsync(200);
    // The page that hosts the view, the view itself, and the one read that was not in hand.
    expect(host).toHaveBeenCalledTimes(1);
    expect(view).toHaveBeenCalledTimes(1);
    expect(findings.read).toHaveBeenCalledTimes(1);
    expect(held.read).not.toHaveBeenCalled();
    registered.dispose();
});

it(`does not wait for a finger to rest`, () => {
    const registered = registerView(`builtin`, registration);
    over(rail().querySelector(`a`), `pointerdown`);
    expect(findings.read).toHaveBeenCalledTimes(1);
    registered.dispose();
});

// Code nobody pressed for, evaluated while the pressed section was being built, made the press slower than no sweep at all.
it(`fetches the code of every section once the pointer is on the rail, and drops the rest at a press`, async () => {
    const later = [`runs`, `asks`].map((id) => ({ id, view: jest.fn(() => Promise.resolve({ render: () => h(`div`) })) }));
    const registered = [registration, ...later.map((one) => ({ ...registration, ...one }))].map((one) => registerView(`builtin`, one));
    const nav = rail().querySelector(`nav`);
    over(nav, `pointerenter`);
    await advanceTimersByTimeAsync(2_000);
    expect(later.map(({ view: asked }) => asked.mock.calls.length)).toEqual([1, 1]);

    const late = { id: `late`, view: jest.fn(() => Promise.resolve({ render: () => h(`div`) })) };
    registered.push(registerView(`builtin`, { ...registration, ...late }));
    await advanceTimersByTimeAsync(0);
    over(nav, `pointerenter`);
    over(nav?.querySelector(`a`), `pointerdown`);
    await advanceTimersByTimeAsync(5_000);
    expect(late.view).not.toHaveBeenCalled();
    for (const one of registered) {
        one.dispose();
    }
});

it(`reads nothing for another sandbox's section, nor from one that does not answer`, () => {
    warmDoor(router, `/s/other/ext/inbox`);
    reachable.value = false;
    warmDoor(router, `/s/demo/ext/inbox`);
    expect(findings.read).not.toHaveBeenCalled();
});

// Settings opened in up to 1.6 s with nothing asked of the sandbox at all: its own code was there, its section's was not.
it(`fetches the section a Settings address opens on, once the page has said which it is`, async () => {
    warmDoor(router, `/s/demo/settings`);
    await advanceTimersByTimeAsync(0);
    expect(settings).toHaveBeenCalledTimes(1);
    expect([overview.mock.calls.length, usage.mock.calls.length]).toEqual([1, 0]);

    warmDoor(router, `/s/demo/settings/usage`);
    await advanceTimersByTimeAsync(0);
    expect([overview.mock.calls.length, usage.mock.calls.length]).toEqual([1, 1]);
});
