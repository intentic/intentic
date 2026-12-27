// Copying from another sandbox, as the person meets it: one other sandbox is read by itself with everything worth having
// ticked, a door that names an app leaves one press, what cannot be done says why in place, and a copy's leftovers each
// have the press that settles them.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { CopiesState, CopyItem, CopyJob, CopyPlan } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { defineComponent, h, nextTick, reactive, ref } from "vue";
import * as vueRouterOriginal from "vue-router";
import * as routesOriginal from "../../../client/sandbox/useDaemonRoutes";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { mounting } from "../../../testing/mounting";
import { RouterLinkStub } from "../../../testing/routerLinkStub";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { sandboxSummary } from "../../../testing/sandboxSummary";

const MB = 1_048_576;
const item = (over: Partial<CopyItem> & Pick<CopyItem, `id` | `kind` | `label`>): CopyItem => ({
    bytes: 10 * MB,
    credentials: false,
    state: `new`,
    recommended: true,
    signInAgain: false,
    expandable: false,
    ...over,
});
const DISCORD = item({ id: `app:discord`, kind: `app`, label: `Discord`, credentials: true, bytes: 400 * MB });
const STEAM = item({ id: `app:steam`, kind: `app`, label: `Steam`, bytes: 900 * MB });
const KEY = item({ id: `secret:STRIPE_KEY`, kind: `secret`, label: `STRIPE_KEY`, credentials: true, bytes: 64 });
const RECIPES = item({ id: `files:recipes`, kind: `files`, label: `recipes`, state: `changed`, recommended: false });
const GIMP = item({ id: `app:gimp`, kind: `app`, label: `GIMP`, state: `same`, recommended: false });

const planOf = (items: CopyItem[], over: Partial<CopyPlan> = {}): CopyPlan => ({
    token: `t1`,
    from: { sandboxId: `marta`, name: `Marta` },
    readAt: Date.now(),
    expiresAt: Date.now() + 3_600_000,
    credentials: true,
    measuring: false,
    freeBytes: 50_000 * MB,
    items,
    ...over,
});

let state: CopiesState = { jobs: [] };
let read: () => Promise<CopyPlan> = async () => planOf([DISCORD]);
const sent: [act: string, input: unknown][] = [];
const say = (act: string) => async (input?: unknown) => {
    sent.push([act, input]);
    return { ok: true, job: `j1` } as never;
};
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({
    sandboxRpc: fakeSandboxRpc({
        copies: {
            state: async () => state,
            request: async () => ({ request: `r1` }),
            offer: async () => ({ offer: `o1`, expiresAt: Date.now() + 3_600_000 }),
            plan: async () => {
                const plan = await read();
                state = { ...state, plan };
                return plan;
            },
            start: say(`start`),
            retry: say(`retry`),
            undo: say(`undo`),
            cancel: say(`cancel`),
            dismiss: say(`dismiss`),
            revoke: say(`revoke`),
        } as never,
        nativeApps: { state: async () => ({ places: [], listings: [], fits: [], installed: [], jobs: [], sources: [] }) },
    }),
}));

const SEEN = `2026-12-27T08:00:00Z`;
const row = (id: string, name: string) => sandboxSummary({ id, name, lastSeenAt: SEEN, daemonUrl: `https://${id}.example.com` });
const sandboxes = ref([row(`here`, `Office PC`), row(`marta`, `Marta`)]);
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({
        sandboxes,
        activeSandboxId: ref(`here`),
        active: ref(sandboxes.value[0]),
        reachable: ref(true),
        wake: async () => undefined,
    }),
}));
const served = ref(true);
jest.doMock(`../../../client/sandbox/useDaemonRoutes`, () => ({
    ...routesOriginal,
    supportsRoute: () => served.value,
    supportsRouteAt: () => served.value,
}));

const route = reactive({ query: {} as Record<string, string | undefined>, path: `/`, params: {} });
const router = { replace: async (to: { query: Record<string, string | undefined> }) => void (route.query = to.query), push: async () => undefined };
jest.doMock(`vue-router`, () => ({ ...vueRouterOriginal, RouterLink: RouterLinkStub as never, useRoute: () => route, useRouter: () => router }));
jest.doMock(`../access/ImportCard.vue`, () => ({ default: defineComponent({ render: () => h(`div`) }) }));

const { queryClient } = await import("../../../lib/queryPersistence");
const { clearChoice, copyChoiceOf } = await import("../../../models/copies/copyPicks");
const { forgetOperations } = await import("../../../workbench/operations/operations");
const { default: SandboxCopy } = await import("./SandboxCopy.vue");

const mount = mounting();
const open = async (query: Record<string, string> = {}) => {
    route.query = query;
    const page = mount(SandboxCopy, {}, { plugins: [(app) => app.use(PrimeVue), (app) => app.use(VueQueryPlugin, { queryClient })] });
    const button = (words: string): HTMLButtonElement | undefined =>
        [...page.querySelectorAll(`button`)].find((one) => one.textContent?.trim() === words);
    const box = (name: string): HTMLInputElement | undefined => page.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`) ?? undefined;
    const press = async (words: string): Promise<void> => {
        await waitFor(() => expect(button(words)).toBeInstanceOf(HTMLButtonElement));
        button(words)?.click();
        await nextTick();
    };
    return { page, button, box, press, says: (words: string) => waitFor(() => expect(page.textContent).toContain(words)) };
};

beforeEach(() => {
    state = { jobs: [] };
    read = async () => planOf([DISCORD]);
    sent.length = 0;
    served.value = true;
    sandboxes.value = [row(`here`, `Office PC`), row(`marta`, `Marta`)];
    clearChoice(copyChoiceOf(`here`));
    forgetOperations();
    queryClient.clear();
});

it(`reads the only other sandbox by itself, and copies everything worth having with one press`, async () => {
    read = async () => planOf([DISCORD, KEY, RECIPES, GIMP]);
    const { press, says } = await open();
    await says(`2 things`);
    await says(`1 is here already`);
    await press(`Copy 2 things`);
    // What is different here is replaced only when it is ticked by hand.
    await waitFor(() => expect(sent).toEqual([[`start`, { token: `t1`, items: [`app:discord`, `secret:STRIPE_KEY`], credentials: true }]]));
});

it(`reads once what comes from a sandbox that does not know its own name on the account yet`, async () => {
    let reads = 0;
    read = async () => {
        reads += 1;
        return planOf([DISCORD], { from: { name: `Marta` } });
    };
    const { says } = await open();
    await says(`Copy Discord`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reads).toBe(1);
});

it(`arrives with the app that was pressed ticked, alone, and the rest one press away`, async () => {
    read = async () => planOf([DISCORD, STEAM, KEY]);
    const { page, press, says } = await open({ from: `marta`, pick: `app:Discord` });
    await says(`Copy Discord`);
    expect([...page.querySelectorAll(`[data-copy-item]`)].map((one) => one.getAttribute(`data-copy-item`))).toEqual([`app:discord`]);
    await press(`Everything else Marta has`);
    expect(page.querySelectorAll(`[data-copy-group]`)).toHaveLength(2);
    await press(`Copy Discord`);
    await waitFor(() => expect(sent).toEqual([[`start`, { token: `t1`, items: [`app:discord`], credentials: true }]]));
});

it(`says so when the other sandbox lacks what was asked for, and shows what it has`, async () => {
    const { page, says } = await open({ from: `marta`, pick: `app:Figma` });
    await says(`Marta does not have what you came for`);
    expect(page.querySelector(`[data-copy-group="apps"]`)).not.toBeNull();
    expect(page.querySelector(`[data-copy-bar]`)).toBeNull();
});

it(`leaves keys behind once sign-ins are not to go, and says what that means`, async () => {
    read = async () => planOf([DISCORD, KEY]);
    const { box, press, says } = await open();
    await says(`Anyone you let into this sandbox can use them`);
    box(`Sign-ins and keys too`)?.click();
    await says(`Apps arrive signed out, 1 thing stays behind`);
    await press(`Copy Discord`);
    await waitFor(() => expect(sent).toEqual([[`start`, { token: `t1`, items: [`app:discord`], credentials: false }]]));
});

it(`does not start what does not fit, and offers what to leave out`, async () => {
    read = async () => planOf([DISCORD, STEAM], { freeBytes: 600 * MB });
    const { button, press, says } = await open();
    await says(`more than there is room for`);
    expect(button(`Copy 2 things`)?.disabled).toBe(true);
    await press(`Leave out Steam, 900 MB`);
    expect(button(`Copy Discord`)?.disabled).toBe(false);
});

it(`says beside the press that an app brings build steps of its own, and not once it is left out`, async () => {
    read = async () => planOf([DISCORD, { ...STEAM, buildSteps: true }]);
    const { page, box, says } = await open();
    await says(`Steam also adds its own build steps to this sandbox.`);
    page.querySelector<HTMLElement>(`[data-copy-group="apps"]`)?.click();
    await waitFor(() => expect(box(`Steam`)).toBeInstanceOf(HTMLInputElement));
    box(`Steam`)?.click();
    await says(`Copy Discord`);
    expect(page.querySelector(`[data-copy-bar]`)?.textContent).not.toContain(`build steps`);
});

it(`tells a sandbox from before copying apart, here and there, and one that is silent`, async () => {
    served.value = false;
    const old = await open();
    await old.says(`This sandbox runs an older version`);
    expect(old.button(`Copy Discord`)).toBeUndefined();
    mount.unmount();
    served.value = true;

    read = async () => {
        throw new SandboxHttpError(409, `That offer has ended.`);
    };
    const refused = await open();
    await refused.says(`Couldn't read what Marta has`);
    await refused.says(`That offer has ended.`);
    read = async () => planOf([DISCORD]);
    await refused.press(`Try again`);
    await refused.says(`Copy Discord`);
});

it(`says when everything is here, and asks for no press`, async () => {
    read = async () => planOf([GIMP]);
    const { page, says } = await open();
    await says(`Everything Marta has is here`);
    expect(page.querySelector(`[data-copy-bar]`)).toBeNull();
});

it(`shows a copy under way in place of the list, and stops it`, async () => {
    const job: CopyJob = {
        id: `j1`,
        phase: `running`,
        from: { sandboxId: `marta`, name: `Marta` },
        startedAt: 1,
        progress: { done: 100 * MB, total: 400 * MB },
        items: [{ ...DISCORD, phase: `copying`, progress: { done: 100 * MB, total: 400 * MB }, undoable: false } as never],
    } as never;
    state = { jobs: [job] };
    const { page, press, says } = await open();
    await says(`Copying from Marta`);
    expect(page.querySelector(`[role="meter"]`)?.getAttribute(`aria-valuenow`)).toBe(`25`);
    expect(page.querySelector(`[data-setting="copy-from"]`)).toBeNull();
    await press(`Stop`);
    await waitFor(() => expect(sent).toEqual([[`cancel`, { job: `j1` }]]));
});

it(`gives each thing left after a copy the press that settles it`, async () => {
    state = {
        jobs: [
            {
                id: `j1`,
                phase: `done`,
                from: { sandboxId: `marta`, name: `Marta` },
                startedAt: 1,
                endedAt: 2,
                progress: { done: 1, total: 1 },
                items: [
                    { id: `app:steam`, kind: `app`, label: `Steam`, phase: `failed`, error: `The disk filled up.`, undoable: false },
                    { id: `files:recipes`, kind: `files`, label: `recipes`, phase: `done`, undoable: true },
                ],
            } as never,
        ],
    };
    const { press, says } = await open();
    await says(`The disk filled up.`);
    await press(`Try again`);
    await waitFor(() => expect(sent).toEqual([[`retry`, { job: `j1`, items: [`app:steam`] }]]));
    await press(`Undo`);
    await waitFor(() => expect(sent.at(-1)).toEqual([`undo`, { job: `j1`, items: [`files:recipes`] }]));
    await press(`Done`);
    await waitFor(() => expect(sent.at(-1)?.[0]).toBe(`dismiss`));
});
