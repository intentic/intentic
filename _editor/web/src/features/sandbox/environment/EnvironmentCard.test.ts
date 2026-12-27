// The environment card: when it is drawn, and its one next step for the state the recipe is in.
import "@intentic/testing/dom";
import type { Environment } from "@intentic/sandbox-contract/schemas/environment";
import { namedSandboxRpc } from "../../../testing/sandboxRpcFake";
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import type { ContentsGroup } from "./useEnvironmentContents";
import PrimeVue from "primevue/config";
import { computed, defineComponent, h, nextTick, reactive, ref } from "vue";
import { mounting } from "../../../testing/mounting";

const draw = mounting();

// Nothing lays the page out here, so every element measures 0×0, which an opened chip's card reads as its chip scrolled
// away and closes on. A chip's size is all it measures.
HTMLElement.prototype.getBoundingClientRect = (): DOMRect => DOMRect.fromRect({ x: 0, y: 0, width: 120, height: 32 });

// An applied overlay and nothing pending, the ordinary baseline state.
const OVERLAY = `FROM ghcr.io/intentic/sandbox:stable\n\n# ---- ffmpeg ----\nRUN apt-get install -y ffmpeg\n`;
const environment: Environment = {
    approved: { content: OVERLAY, hash: `abc` },
    custom: { content: `# ---- ffmpeg ----\nRUN apt-get install -y ffmpeg\n`, hash: `def` },
    appliedHash: `abc`,
    container: `intentic-sandbox-demo`,
};

// An approved overlay not yet built; undefined is the ordinary applied state.
const pending = ref<Environment[`approved`] | undefined>(undefined);
// Set only on a sandbox whose base was compiled from a checkout; undefined is every published sandbox.
const localImage = ref<Environment[`localImage`]>(undefined);
// A change an agent drafted, waiting for the owner's decision; undefined is the ordinary state.
const proposal = ref<Environment[`proposal`]>(undefined);
const contentsLoading = ref(false);
const contentsFetching = ref(false);
// When the rows on screen were read; 0 is before any read.
const contentsReadAt = ref(0);
// What the daemon answers for the environment; a test that changes the recipe under an open card swaps it.
const state = ref<Environment>(environment);
// What Contents lists; empty unless a test draws rows.
const contentsGroups = ref<ContentsGroup[]>([]);
// Where the reader is; the attention list's link carries the rebuild's anchor.
const route = reactive({ fullPath: `/sandbox/environment`, hash: `` });
jest.doMock(`vue-router`, () => ({ useRoute: () => route, routeLocationKey: Symbol(`route`) }));
jest.doMock(`../../../models/sandbox/environment/useEnvironment`, () => ({
    ENVIRONMENT_KEY: [`environment`],
    useEnvironment: () => ({
        state,
        query: { refetch: () => {} },
        // The refresh spinner's flag; must be mocked or it reads as permanently fetching.
        isFetching: ref(false),
        proposal,
        pending,
        applied: ref(environment.approved),
        recurring: ref([]),
        slug: ref(`demo`),
        localImage,
        nixProfile: ref(undefined),
    }),
}));

jest.doMock(`./useEnvironmentContents`, () => ({
    useEnvironmentContents: () => ({
        groups: contentsGroups,
        contents: computed(() =>
            contentsLoading.value
                ? { state: `waiting`, since: 0, retry: undefined }
                : { state: `ready`, data: contentsGroups.value, refreshing: contentsFetching.value, refreshError: undefined },
        ),
        awaiting: ref(0),
        loading: contentsLoading,
        fetching: contentsFetching,
        error: ref(undefined),
        refresh: () => {},
        readAt: contentsReadAt,
    }),
}));
// The active sandbox as the platform describes it; `hosted` selects the rebuild executor.
const active = ref<{ id: string; tier: string; hosted?: { region: string; warm: boolean } | null }>({ id: `sb1`, tier: `owner` });
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ active, daemonUrl: ref(undefined), reachable: ref(true) }),
    sandboxKey: (name: string) => [name],
}));
// The rest of vue-query stays real: the card's imports reach queryPersistence.ts, which needs more than useQueryClient.
const vueQuery = { ...(await import(`@tanstack/vue-query`)) };
jest.doMock(`@tanstack/vue-query`, () => ({ ...vueQuery, useQueryClient: () => ({ setQueryData: () => {}, invalidateQueries: async () => {} }) }));
// Every decision the card posts is refused, so a test can see where the refusal is said.
const rpc = jest.fn(async (_procedure: string, _input?: unknown): Promise<Environment> => {
    throw new Error(`the daemon said no`);
});
// allow(editor-module-mock): the card posts its decisions through the plain client of the sandbox on screen; only the daemon stands in.
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: namedSandboxRpc(rpc) }));
// Mocked as a module: agentActions reaches the shared query client and chat broadcast singletons, which
// are out of this suite's subject and fail at import if left real.
// The brief a "Move to Nix" press opens an agent with is read back off this.
const startAgent = jest.fn((..._opening: unknown[]): string => ``);
jest.doMock(`../../../models/fleet/agentActions`, () => ({ startAgent: (...opening: unknown[]) => startAgent(...opening) }));
// Each reaches the daemon on its own; mocked here only so mounting the card doesn't.
jest.doMock(`../../workspace/viewers/DiffView.vue`, () => ({ default: defineComponent({ render: () => null }) }));
jest.doMock(`../../workspace/viewers/DiffToolbar.vue`, () => ({ default: defineComponent({ render: () => null }) }));
// Marks each executor with data-executor, so a test can tell which one rendered without mounting it. The device one
// (apply or rebuild, DeviceApplyStep.vue, its own suite) carries out whether a decision waits above it (`deferred`).
// allow(editor-module-mock): the device step reads the machines list and the sandbox's rebuild wait off the network; this suite is about where the card draws it.
jest.doMock(`../../capabilities/connect/hosts/DeviceApplyStep.vue`, () => ({
    default: defineComponent({
        props: { deferred: { type: Boolean, default: false } },
        render(): ReturnType<typeof h> {
            return h(`div`, { "data-executor": `host`, "data-deferred": String(this.deferred) }, this.$slots[`lead`]?.());
        },
    }),
}));
jest.doMock(`./rebuild/HostedRebuild.vue`, () => ({
    default: defineComponent({
        props: { update: { type: Boolean, default: false } },
        render(): ReturnType<typeof h> {
            return h(`div`, { "data-executor": `hosted`, "data-update": String(this.update) });
        },
    }),
}));
// The one restart for a recipe and a newer release both, undefined while the release has nothing on offer.
const oneSwap = ref<`update` | `rebuild` | undefined>(undefined);
// allow(editor-module-mock): what is on offer is read off /info and the platform, and which swap brings both is the contract's own suite (one-swap.test.ts); this one is about the card's words.
jest.doMock(`../../../models/sandbox/environment/useOneSwap`, () => ({ useOneSwap: () => ({ swap: oneSwap, version: ref(`1.54.0`) }) }));
// Whether the approved change can go in without a restart (useLiveApply reads the daemon's verdict and the machine's
// features); false is every sandbox before live apply, and every change that edits or removes a step.
const liveOffered = ref(false);
// The container being replaced right now, by an update or a rebuild pressed anywhere.
const swapping = ref(false);
// allow(editor-module-mock): the live verdict reads the machines list and the sandbox's rebuild wait off the network; this suite is about the words the card picks from it.
jest.doMock(`../../capabilities/connect/hosts/useLiveApply`, () => ({ useLiveApply: () => ({ applies: liveOffered, wait: ref(undefined), swapping }) }));

const { activeSandboxId } = await import("../../../app/storage/activeSandbox");
const { default: EnvironmentCard } = await import("./EnvironmentCard.vue");

// The sandbox the reader is in, whose pages the card's links open.
const BOX = `a1b2c3d4e5f6`;
activeSandboxId.value = BOX;

const mount = (): HTMLElement => {
    // Renders an anchor so the Sandbox tab link doesn't need a router.
    return draw(EnvironmentCard, {}, { plugins: [(app) => app.component(`RouterLink`, defineComponent({ props: { to: { type: String, default: `` } }, setup: (props, { slots }) => () => h(`a`, { href: props.to }, slots[`default`]?.()) })), (app) => app.use(PrimeVue)] });
};

afterEach(() => {
    liveOffered.value = false;
    swapping.value = false;
    oneSwap.value = undefined;
    pending.value = undefined;
    proposal.value = undefined;
    contentsLoading.value = false;
    contentsFetching.value = false;
    contentsReadAt.value = 0;
    state.value = environment;
    contentsGroups.value = [];
    rpc.mockClear();
    startAgent.mockClear();
    localImage.value = undefined;
    route.fullPath = `/sandbox/environment`;
    route.hash = ``;
    active.value = { id: `sb1`, tier: `owner` };
});

// The platform builds a hosted sandbox's image for its owner alone; a maintainer's press came back "sandbox not found".
// They still approve or reject the change, which the daemon lets them do.
it(`leaves a hosted sandbox's build to its owner, while a maintainer still decides the change`, () => {
    pending.value = { content: OVERLAY, hash: `pending` };
    active.value = { id: `sb1`, tier: `maintainer`, hosted: { region: `iad`, warm: true } };
    const el = mount();
    expect(el.querySelector(`[data-executor="hosted"]`)).toBeNull();
    expect(el.textContent).toContain(`Only the sandbox owner can rebuild it.`);
    expect(el.textContent).not.toContain(`can approve or reject this change`);
});

// A checkout-built sandbox builds its recipe by rebuilding from source, and that button lives on the Sandbox tab
// only: here the card points there, and nowhere else, since every other sandbox has no checkout to rebuild from.
it(`points a checkout-built sandbox's waiting recipe to the Sandbox tab instead of offering the rebuild here`, () => {
    pending.value = { content: OVERLAY, hash: `pending` };
    expect(mount().querySelector(`[data-executor="checkout"]`)).toBeNull();
    document.body.innerHTML = ``;

    localImage.value = { base: `intentic-sandbox:dev`, root: `/home/ada/intentic` };
    const el = mount();
    expect(el.querySelector(`[data-executor="host"]`)).toBeNull();
    expect(el.querySelector(`a[data-executor="checkout"]`)?.getAttribute(`href`)).toBe(
        insidePath(BOX, page.sandboxSettings(undefined, { hash: `#setting-overview-rebuild` })),
    );
    expect(el.querySelector(`button`)?.textContent ?? ``).not.toContain(`Rebuild from checkout`);
});

it(`never offers a live apply to a hosted sandbox, which the platform rebuilds`, () => {
    pending.value = { content: OVERLAY, hash: `pending` };
    liveOffered.value = true;
    active.value = { id: `sb1`, tier: `owner`, hosted: { region: `iad`, warm: true } };
    const el = mount();
    expect(el.querySelector(`[data-executor="host"]`)).toBeNull();
    expect(el.querySelector(`[data-executor="hosted"]`)).not.toBeNull();
    expect(el.textContent).toContain(`Pending rebuild`);
});

// A Komodo-run sandbox was handed the `ic` one-liner, which had nowhere to run and would have taken the container from
// Compose: under Compose the step is the sandbox's compose file, and no host command at all.
it(`gives a sandbox Docker Compose runs its compose file instead of a host command`, () => {
    pending.value = { content: `FROM ghcr.io/intentic/sandbox:stable\n# intentic:runtime --privileged\n`, hash: `f00d` };
    state.value = { ...environment, manager: `compose` };
    const el = mount();
    expect(el.querySelector(`[data-executor="host"]`)).toBeNull();
    const step = el.querySelector(`[data-executor="compose"]`);
    expect(step?.textContent).toContain(`SANDBOX_ENVIRONMENT_HASH: "f00d"`);
    expect(step?.textContent).not.toContain(`curl`);
});

it(`keeps Approve disabled until the proposed contents have loaded and names the decision`, async () => {
    proposal.value = { content: `${OVERLAY}RUN apt-get install -y imagemagick\n`, hash: `proposed` };
    contentsLoading.value = true;
    const el = mount();
    const approve = [...el.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Approve`))!;
    expect(approve.disabled).toBe(true);
    contentsLoading.value = false;
    contentsFetching.value = true;
    await nextTick();
    expect(approve.disabled).toBe(true);
    contentsFetching.value = false;
    await nextTick();
    await nextTick();
    expect(approve.disabled).toBe(false);
    expect(el.textContent).toContain(`Proposed environment changes`);
});

// A proposal that arrives while the card is open, over rows already settled: those rows were read before it and cannot
// mark what it adds, so Approve waits for the re-read the change starts.
it(`keeps Approve disabled for a proposal that arrives under settled rows until they are read again`, async () => {
    contentsReadAt.value = Date.now() - 1_000;
    const el = mount();
    const next = { content: `${OVERLAY}RUN apt-get install -y imagemagick\n`, hash: `proposed` };
    state.value = { ...environment, proposal: next };
    proposal.value = next;
    await nextTick();
    await nextTick();
    const approve = [...el.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Approve`))!;
    expect(approve.disabled).toBe(true);

    contentsFetching.value = true;
    await nextTick();
    contentsReadAt.value = Date.now() + 1;
    contentsFetching.value = false;
    await nextTick();
    await nextTick();
    expect(approve.disabled).toBe(false);
});

// E1: a tool an agent added is the owner's to take out, confirmed by its name first. A capability's cost has no such
// button (it goes with the capability), nor does a row from a sandbox too old to name its block. The opened chip's card
// is teleported to <body>, so the Remove is looked for there.
const chipOf = (el: HTMLElement, id: string): HTMLElement => el.querySelector<HTMLElement>(`[data-environment-chip="${id}"]`)!;
const bodyButton = (name: string): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll<HTMLButtonElement>(`button`)].findLast((button) => button.textContent?.trim() === name);

// Several at once: one confirmation naming them all, then one removal after another, each reading what the last left.
it(`takes several tools out in turn, after one confirmation that names them all`, async () => {
    let finishFirst: (value: Environment) => void = () => {};
    const firstRemoval = new Promise<Environment>((resolve) => { finishFirst = resolve; });
    rpc.mockImplementation(async (procedure, input) =>
        procedure === `environment.remove` && (input as { block: string }).block === `zcode` ? firstRemoval : environment,
    );
    contentsGroups.value = [
        {
            origin: `custom`,
            label: `Added for this workspace`,
            items: [
                { id: `custom:zcode`, name: `Zcode`, origin: `custom`, state: `active`, tools: [], block: `zcode` },
                { id: `custom:sox`, name: `sox`, origin: `custom`, state: `awaiting-approval`, tools: [], block: `sox` },
            ],
        },
    ];
    try {
        const el = mount();
        await nextTick();
        bodyButton(`Select`)?.click();
        await nextTick();
        chipOf(el, `custom:zcode`).click();
        chipOf(el, `custom:sox`).click();
        await nextTick();
        bodyButton(`Remove 2`)?.click();
        await nextTick();
        expect(document.body.textContent).toContain(`Remove 2 tools from the environment?`);
        expect(document.body.textContent).toContain(`Zcode and sox leave the recipe.`);

        rpc.mockClear();
        bodyButton(`Remove`)?.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
        const removals = (): unknown[][] => rpc.mock.calls.filter(([procedure]) => procedure === `environment.remove`);
        expect(removals()).toEqual([[`environment.remove`, { block: `zcode` }]]);
        finishFirst(environment);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(removals()).toEqual([
            [`environment.remove`, { block: `zcode` }],
            [`environment.remove`, { block: `sox` }],
        ]);
    } finally {
        finishFirst(environment);
        rpc.mockImplementation(async () => {
            throw new Error(`the daemon said no`);
        });
    }
});

// A rebuild asked for here while Overview asked for an update left the reader to guess which came first, and often took
// both restarts. With a release waiting as well, this card asks for the update that brings its change along.
it(`asks for the update instead of a rebuild while a newer release waits for the same restart`, () => {
    pending.value = { content: OVERLAY, hash: `new` };
    oneSwap.value = `update`;
    const el = mount();
    expect(el.textContent).toContain(`Pending update`);
    expect(el.textContent).not.toContain(`rebuild`);
    const step = el.querySelector(`[data-executor="host"]`)!;
    expect(step.textContent).toContain(`Update to 1.54.0`);
    expect(step.textContent).toContain(`Brings your approved environment changes`);
    // What the release itself changes is told on Overview, a link away.
    const news = [...step.querySelectorAll(`a`)].find((link) => link.textContent === `What's new`);
    expect(news?.getAttribute(`href`)).toContain(`#sandbox-update-action`);
});

it(`names what the step adds, in its title where it is a rebuild and under the version where it is an update`, async () => {
    pending.value = { content: OVERLAY, hash: `new` };
    contentsGroups.value = [
        { origin: `custom`, label: `Added for this workspace`, items: [{ id: `custom:sox`, name: `sox`, origin: `custom`, state: `after-rebuild`, tools: [], block: `sox` }] },
    ];
    const el = mount();
    const step = (): string => el.querySelector(`[data-executor="host"]`)?.textContent ?? ``;
    expect(step()).toContain(`Add sox`);
    expect(step()).toContain(`You keep working while it builds`);
    oneSwap.value = `update`;
    await nextTick();
    expect(step()).toContain(`Update to 1.54.0`);
    expect(step()).toContain(`Adds sox`);
});

// The badge went on asking for an update that was already running under it, beside an offer for something else to start.
it(`says nothing over a change going in, which its own step shows, and offers nothing else meanwhile`, async () => {
    pending.value = { content: OVERLAY, hash: `new` };
    oneSwap.value = `update`;
    state.value = { ...environment, nixMigration: { blocks: [`sox`] } };
    const el = mount();
    expect(el.textContent).toContain(`Pending update`);
    expect(el.querySelector(`[data-nix-migration]`)).not.toBeNull();
    swapping.value = true;
    await nextTick();
    expect(el.textContent).not.toContain(`Pending update`);
    expect(el.textContent).not.toContain(`Awaiting review`);
    expect(el.querySelector(`[data-nix-migration]`)).toBeNull();
});

it(`tells the platform's build it is the update, where the platform runs the sandbox`, () => {
    active.value = { id: `sb1`, tier: `owner`, hosted: { region: `ams`, warm: true } };
    pending.value = { content: OVERLAY, hash: `new` };
    oneSwap.value = `rebuild`;
    expect(mount().querySelector(`[data-executor="hosted"]`)?.getAttribute(`data-update`)).toBe(`true`);
    active.value = { id: `sb1`, tier: `owner` };
});
