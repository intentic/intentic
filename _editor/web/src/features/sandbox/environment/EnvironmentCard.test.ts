// Pins how EnvironmentCard behaves when the daemon predates the contents route (404, since supportsRoute
// can't gate on it): show the recipe and hide the tab, not the inventory itself (contents.integration.test.ts). And
// where its one next step goes: first, above the contents and the runtime installs, never trailing them.
import "@intentic/testing/dom";
import type { Environment } from "@intentic/sandbox-contract/schemas/environment";
import { namedSandboxRpc } from "../../../testing/sandboxRpcFake";
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import type { ContentsGroup } from "./useEnvironmentContents";
import PrimeVue from "primevue/config";
import { type App, computed, createApp, defineComponent, h, nextTick, reactive, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";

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
// The built overlay and the runtime-install attention list; the card renders only when either is set.
const applied = ref<Environment[`approved`] | undefined>(environment.approved);
const recurring = ref<NonNullable<Environment[`recurring`]>>([]);
// Set only on a sandbox whose base was compiled from a checkout; undefined is every published sandbox.
const localImage = ref<Environment[`localImage`]>(undefined);
// The sandbox's Nix profile (`environment nix`); undefined is a sandbox that never used it.
const nixProfile = ref<Environment[`nixProfile`]>(undefined);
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
// The container's sandbox name; undefined is a container the installer did not start, which no rebuild here can reach.
const slug = ref<string | undefined>(`demo`);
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
        applied,
        recurring,
        slug,
        localImage,
        nixProfile,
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
            return h(`div`, { "data-executor": `host`, "data-deferred": String(this.deferred) });
        },
    }),
}));
jest.doMock(`./rebuild/HostedRebuild.vue`, () => ({ default: defineComponent({ render: () => h(`div`, { "data-executor": `hosted` }) }) }));
// Whether the approved change can go in without a restart (useLiveApply reads the daemon's verdict and the machine's
// features); false is every sandbox before live apply, and every change that edits or removes a step.
const liveOffered = ref(false);
// An apply under way, as the sandbox holds it; none unless a test starts one.
const liveWait = ref<{ phase: `rebuilding` } | undefined>(undefined);
// allow(editor-module-mock): the live verdict reads the machines list and the sandbox's rebuild wait off the network; this suite is about the words the card picks from it.
jest.doMock(`../../capabilities/connect/hosts/useLiveApply`, () => ({ useLiveApply: () => ({ applies: liveOffered, wait: liveWait }) }));

const { activeSandboxId } = await import("../../../app/storage/activeSandbox");
const { default: EnvironmentCard } = await import("./EnvironmentCard.vue");

// The sandbox the reader is in, whose pages the card's links open.
const BOX = `a1b2c3d4e5f6`;
activeSandboxId.value = BOX;

let app: App | undefined;
const mount = (): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(EnvironmentCard) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    // Renders an anchor so the Sandbox tab link doesn't need a router.
    app.component(`RouterLink`, defineComponent({ props: { to: { type: String, default: `` } }, setup: (props, { slots }) => () => h(`a`, { href: props.to }, slots[`default`]?.()) }));
    app.use(PrimeVue);
    app.mount(el);
    return el;
};

afterEach(() => {
    liveOffered.value = false;
    liveWait.value = undefined;
    pending.value = undefined;
    proposal.value = undefined;
    contentsLoading.value = false;
    contentsFetching.value = false;
    contentsReadAt.value = 0;
    state.value = environment;
    contentsGroups.value = [];
    rpc.mockClear();
    startAgent.mockClear();
    applied.value = environment.approved;
    recurring.value = [];
    localImage.value = undefined;
    nixProfile.value = undefined;
    slug.value = `demo`;
    route.fullPath = `/sandbox/environment`;
    route.hash = ``;
    active.value = { id: `sb1`, tier: `owner` };
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

it(`offers both reads when the daemon can answer for its contents`, () => {
    const el = mount();
    expect([...el.querySelectorAll(`[role="tab"]`)].map((tab) => tab.textContent?.trim())).toEqual([`Contents`, `Recipe`]);
    expect(el.textContent).not.toContain(`Active overlay`);
});

it(`is drawn, as applied, for a Nix profile on a sandbox with no overlay, and not at all with neither`, () => {
    applied.value = undefined;
    state.value = { container: `intentic-sandbox-demo` };
    expect(mount().textContent).toBe(``);
    app?.unmount();
    nixProfile.value = { generation: 3 };
    const el = mount();
    expect(el.textContent).toContain(`Applied`);
    expect(el.textContent).not.toContain(`Awaiting review`);
});

it(`hands a pending overlay to the host executor on a sandbox the owner runs`, () => {
    pending.value = { content: OVERLAY, hash: `pending` };
    const el = mount();
    expect(el.querySelector(`[data-executor="host"]`)).not.toBeNull();
    expect(el.querySelector(`[data-executor="hosted"]`)).toBeNull();
});

it(`hands a pending overlay to the platform's builder on a hosted sandbox`, () => {
    pending.value = { content: OVERLAY, hash: `pending` };
    active.value = { id: `sb1`, tier: `owner`, hosted: { region: `iad`, warm: true } };
    const el = mount();
    expect(el.querySelector(`[data-executor="hosted"]`)).not.toBeNull();
    expect(el.querySelector(`[data-executor="host"]`)).toBeNull();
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
    app?.unmount();
    document.body.innerHTML = ``;

    localImage.value = { base: `intentic-sandbox:dev`, root: `/home/ada/intentic` };
    const el = mount();
    expect(el.querySelector(`[data-executor="host"]`)).toBeNull();
    expect(el.querySelector(`a[data-executor="checkout"]`)?.getAttribute(`href`)).toBe(
        insidePath(BOX, page.sandboxSettings(undefined, { hash: `#setting-overview-rebuild` })),
    );
    expect(el.querySelector(`button`)?.textContent ?? ``).not.toContain(`Rebuild from checkout`);
});

// Nothing pending: rebuilding from the checkout is only picking up code, which the Sandbox tab's Update card offers.
// The same button on two tabs read as two different actions, so this card leaves it there.
it(`leaves the checkout's rebuild to the Sandbox tab when nothing is pending`, () => {
    localImage.value = { base: `intentic-sandbox:dev`, root: `/home/ada/intentic` };
    const el = mount();
    expect(el.querySelector(`[data-executor="checkout"]`)).toBeNull();
    expect(el.querySelector(`[data-executor="host"]`)).toBeNull();
});

// THE STEP LEADS. Trailing the card, the rebuild sat right under "Installed at runtime" and read as an action on
// those rows, which carry decisions of their own; the card's own step is drawn first, and the list ends the card.
it(`puts the rebuild above the contents and the runtime installs, with no paragraph around it`, () => {
    pending.value = { content: OVERLAY, hash: `pending` };
    recurring.value = [{ tool: `chromium-headless-shell`, kind: `playwright`, sessions: 2, lastAt: 1_756_000_000_000, live: true }];
    const el = mount();
    const rebuild = el.querySelector(`[data-executor="host"]`);
    const runtime = [...el.querySelectorAll(`span`)].find((span) => span.textContent === `Installed at runtime`);
    // The innermost block that opens on the contents' own sentence: every wrapper around it opens on it too.
    const contents = [...el.querySelectorAll(`div`)].findLast((div) => div.textContent?.startsWith(`Nothing added on top of the stock image yet`));
    expect(rebuild?.compareDocumentPosition(runtime!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(rebuild?.compareDocumentPosition(contents!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(el.textContent).not.toContain(`To finish, rebuild your sandbox`);
});

// Approving changes what the rebuild builds, so a waiting proposal is decided first, and a rebuild offered beside it
// steps down a tier rather than competing with it.
it(`asks for the decision before the build, and draws the build a tier down while a proposal waits`, () => {
    pending.value = { content: OVERLAY, hash: `pending` };
    proposal.value = { content: `${OVERLAY}RUN apt-get install -y imagemagick\n`, hash: `proposed` };
    const el = mount();
    const approve = [...el.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Approve`));
    const rebuild = el.querySelector(`[data-executor="host"]`);
    expect(approve?.compareDocumentPosition(rebuild!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(rebuild?.getAttribute(`data-deferred`)).toBe(`true`);
});

// A change that only adds steps goes into the running sandbox without a restart where its machine can do that: the step
// is then an apply, and the card says so in its badge and in what arrives, rather than naming a rebuild over it.
it(`names the waiting step an apply where the change can go in live, and a rebuild where it cannot`, async () => {
    pending.value = { content: OVERLAY, hash: `pending` };
    contentsGroups.value = [
        {
            origin: `capability`,
            label: `From your capabilities`,
            items: [{ id: `capability:privacy`, name: `privacy`, origin: `capability`, source: `privacy`, originLabel: `the privacy shield`, state: `after-rebuild`, tools: [] }],
        },
    ];
    const before = mount();
    expect(before.querySelector(`[data-executor="host"]`)?.getAttribute(`data-deferred`)).toBe(`false`);
    expect(before.textContent).toContain(`Pending rebuild`);
    expect(before.textContent).toContain(`Arrives with the rebuild:`);
    app?.unmount();
    document.body.innerHTML = ``;

    liveOffered.value = true;
    const el = mount();
    expect(el.querySelectorAll(`[data-executor="host"]`)).toHaveLength(1);
    expect(el.textContent).toContain(`Ready to apply`);
    expect(el.textContent).not.toContain(`Pending rebuild`);
    expect(el.textContent).toContain(`Arrives when applied:`);

    liveWait.value = { phase: `rebuilding` };
    await nextTick();
    expect(el.textContent).toContain(`Applying`);
    expect(el.textContent).not.toContain(`Ready to apply`);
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

// Both waiting at once is the state the banner's reader sat in: the order is said, not only drawn.
it(`says to decide the proposal first when a recipe is also waiting to be built`, () => {
    pending.value = { content: OVERLAY, hash: `pending` };
    proposal.value = { content: `${OVERLAY}RUN apt-get install -y imagemagick\n`, hash: `proposed` };
    expect(mount().textContent).toContain(`Approve or reject the change above first`);
});

// "Rebuild needed" for an hour on a card that drew nothing: a container the installer did not start has no rebuild
// from here, and the card now says so instead of drawing a blank under the banner.
it(`says why there is no rebuild here for a container nobody here started`, () => {
    pending.value = { content: OVERLAY, hash: `pending` };
    slug.value = undefined;
    const el = mount();
    expect(el.querySelector(`[data-executor]`)).toBeNull();
    expect(el.querySelector(`#sandbox-rebuild`)?.textContent).toContain(`can't be rebuilt from here`);
});

// A capability's block arrives with no proposal, so the step names it; where it is turned off is its chip's card's to say
// (EnvironmentContents.test.ts), not a second link on this line.
it(`names what a waiting rebuild brings, with nothing to press beside the names`, () => {
    pending.value = { content: OVERLAY, hash: `pending` };
    slug.value = undefined;
    contentsGroups.value = [
        {
            origin: `capability`,
            label: `From your capabilities`,
            items: [
                { id: `capability:privacy`, name: `privacy`, origin: `capability`, source: `privacy`, originLabel: `the privacy shield`, state: `after-rebuild`, tools: [] },
                { id: `capability:docker`, name: `docker`, origin: `capability`, source: `capability`, state: `active`, tools: [] },
            ],
        },
    ];
    const arriving = mount().querySelector(`[data-environment-arriving]`);
    expect(arriving?.textContent).toContain(`Arrives with the rebuild:`);
    expect(arriving?.textContent).toContain(`privacy`);
    // Only what the rebuild brings: a block already built is not news.
    expect(arriving?.textContent).not.toContain(`docker`);
    expect(arriving?.querySelector(`a`)).toBeNull();
});

it(`says what arrives and where to build it on one line for a checkout-built sandbox`, () => {
    pending.value = { content: OVERLAY, hash: `pending` };
    localImage.value = { base: `intentic-sandbox:dev`, root: `/home/ada/intentic` };
    contentsGroups.value = [
        { origin: `capability`, label: `From your capabilities`, items: [{ id: `capability:grok`, name: `Grok build`, origin: `capability`, state: `after-rebuild`, tools: [] }] },
    ];
    const step = mount().querySelector(`#sandbox-rebuild`);
    expect(step?.querySelectorAll(`p`)).toHaveLength(1);
    expect(step?.querySelector(`p`)?.textContent?.replace(/\s+/g, ` `).trim()).toBe(`Arrives with the rebuild: Grok build · Go to rebuild ›`);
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

// The owner found the edit drawn as a paragraph per block, its YAML scrolling sideways and folded behind "Show all" at
// once: it is numbered steps, a few words over each thing to copy, every block wrapped and none folded. (2026-11-11) The
// whole file and the redeploy, where it was service keys, a hash line and the redeploy.
it(`hands a Compose-run sandbox its file as numbered steps to copy, wrapped and never folded`, async () => {
    state.value = { ...environment, manager: `compose` };
    pending.value = { content: `FROM ghcr.io/intentic/sandbox:stable\n# intentic:runtime --privileged\n`, hash: `f00d` };
    const el = mount();
    const steps = (): string[] => [...el.querySelectorAll(`[data-executor="compose"] ol > li`)].map((li) => li.querySelector(`p`)?.textContent?.trim() ?? ``);
    expect(steps()).toEqual([
        `Replace the sandbox's Compose file with this one (its .env stays) or run ic sandbox compose on its machine, which writes it with its .env`,
        `Redeploy or press Deploy in Komodo or Portainer`,
    ]);
    const blocks = [...el.querySelectorAll(`[data-executor="compose"] .ui-code`)];
    expect(blocks).toHaveLength(2);
    expect(blocks.every((code) => code.classList.contains(`ui-code-wrap`) && !code.classList.contains(`ui-code-clamp`))).toBe(true);
    // One Copy per step, in the step's own row.
    expect(el.querySelectorAll(`[data-executor="compose"] li > div button`)).toHaveLength(2);
    // A recipe with steps is built by Compose from the file itself.
    pending.value = { content: `FROM ghcr.io/intentic/sandbox:stable\nRUN true\n`, hash: `f00d` };
    await nextTick();
    expect(el.querySelector(`[data-executor="compose"]`)?.textContent).toContain(`pull_policy: build`);
});

// The daemon marks a block as arriving after a rebuild only while one is pending (contents.ts), so the card has no
// sentence for "arriving, yet nothing pending": that state once drew one, for a tool whose command sat off PATH.
it(`draws no rebuild step for contents while nothing approved waits to be built`, () => {
    contentsGroups.value = [
        { origin: `capability`, label: `From your capabilities`, items: [{ id: `capability:whisper`, name: `Whisper`, origin: `capability`, state: `after-rebuild`, tools: [] }] },
    ];
    expect(mount().querySelector(`#sandbox-rebuild`)).toBeNull();
});

it(`stays silent about rebuilding when nothing waits and nothing is arriving`, () => {
    expect(mount().querySelector(`#sandbox-rebuild`)).toBeNull();
});

// The banner's link lands on the rebuild itself: scrolled to, and its button focused, not the page's top.
it(`scrolls to the rebuild and focuses it when the banner's link brought the reader`, async () => {
    pending.value = { content: OVERLAY, hash: `pending` };
    slug.value = undefined;
    route.fullPath = `/sandbox/environment#sandbox-rebuild`;
    route.hash = `#sandbox-rebuild`;
    const scrolled = jest.fn();
    Element.prototype.scrollIntoView = scrolled;
    const el = mount();
    await nextTick();
    await nextTick();
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(el.querySelector(`#sandbox-rebuild`));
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
    expect(el.textContent).toContain(`Approve the proposed environment changes.`);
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

// The Recipe pill is the diff itself, drawn from the proposal the moment it is picked: nothing is left to load there.
it(`lets the proposal be approved from its diff while Contents is still loading`, async () => {
    proposal.value = { content: `${OVERLAY}RUN apt-get install -y imagemagick\n`, hash: `proposed` };
    contentsLoading.value = true;
    const el = mount();
    const approve = [...el.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Approve`))!;
    expect(approve.disabled).toBe(true);
    [...el.querySelectorAll<HTMLElement>(`[role="tab"]`)].find((tab) => tab.textContent?.trim() === `Recipe`)?.click();
    await nextTick();
    await nextTick();
    expect(approve.disabled).toBe(false);
});

// What the approval changes, said beside the button: the blocks Contents marks as awaiting it.
it(`names what the proposal changes next to Approve`, async () => {
    proposal.value = { content: `# ---- zcode ----\nRUN install zcode-v2\n`, hash: `proposed` };
    contentsGroups.value = [
        {
            origin: `custom`,
            label: `Added for this workspace`,
            items: [
                { id: `custom:zcode`, name: `Zcode`, origin: `custom`, state: `awaiting-approval`, tools: [] },
                { id: `custom:ffmpeg`, name: `ffmpeg`, origin: `custom`, state: `active`, tools: [] },
            ],
        },
    ];
    const el = mount();
    await nextTick();
    expect(el.textContent).toContain(`Approve changes to Zcode.`);
});

// One card, two places a decision is pressed: the proposal's at the top, a runtime install's at the foot of its list.
// A refusal is said beside whichever drew it, since the other one is a whole inventory away.
it(`says a refusal beside the button that drew it`, async () => {
    proposal.value = { content: `${OVERLAY}RUN apt-get install -y imagemagick\n`, hash: `proposed` };
    recurring.value = [{ tool: `chromium-headless-shell`, kind: `playwright`, sessions: 2, lastAt: 1_756_000_000_000, live: true }];
    const el = mount();
    const runtime = (): Element => [...el.querySelectorAll(`span`)].find((span) => span.textContent === `Installed at runtime`)!;
    const refusal = (): Element | undefined => [...el.querySelectorAll(`[role="alert"]`)].find((alert) => alert.textContent?.includes(`the daemon said no`));

    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Approve`))?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    expect(refusal()?.textContent).toContain(`Could not update the environment.`);
    expect(refusal()?.compareDocumentPosition(runtime())).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    el.querySelector<HTMLElement>(`section section button[aria-expanded]`)?.click();
    await nextTick();
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Dismiss`))?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    expect(refusal()?.compareDocumentPosition(runtime())).toBe(Node.DOCUMENT_POSITION_PRECEDING);
    // Other mounted queries in the worker can finish or retry through the shared HTTP module. Pin both decisions,
    // including their bodies, without counting those unrelated reads as another press on this card.
    const decisions = rpc.mock.calls.filter(([procedure]) => procedure === `environment.approve` || procedure === `environment.decideRuntimeInstall`);
    expect(decisions).toEqual([
        [`environment.approve`, { hash: `proposed` }],
        [`environment.decideRuntimeInstall`, { tool: `chromium-headless-shell`, decision: `dismiss` }],
    ]);
});

it(`stands down once the only runtime installs left are ones you dismissed`, () => {
    applied.value = undefined;
    recurring.value = [{ tool: `chromium-headless-shell`, kind: `playwright`, sessions: 2, lastAt: 1_756_000_000_000, live: true }];
    expect(mount().textContent).toContain(`Installed at runtime`);
    app?.unmount();
    document.body.innerHTML = ``;

    recurring.value = [{ ...recurring.value[0]!, declined: true }];
    expect(mount().textContent).toBe(``);
});

// E1: a tool an agent added is the owner's to take out, confirmed by its name first. A capability's cost has no such
// button (it goes with the capability), nor does a row from a sandbox too old to name its block. The opened chip's card
// is teleported to <body>, so the Remove is looked for there.
const chipOf = (el: HTMLElement, id: string): HTMLElement => el.querySelector<HTMLElement>(`[data-environment-chip="${id}"]`)!;
const bodyButton = (name: string): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll<HTMLButtonElement>(`button`)].findLast((button) => button.textContent?.trim() === name);

it(`takes one agent-added tool out, after a confirmation that names it`, async () => {
    contentsGroups.value = [
        {
            origin: `custom`,
            label: `Added for this workspace`,
            items: [{ id: `custom:zcode`, name: `Zcode`, origin: `custom`, state: `active`, tools: [], commands: `RUN install zcode`, block: `zcode` }],
        },
        {
            origin: `capability`,
            label: `Capabilities`,
            items: [{ id: `capability:docker`, name: `Docker`, origin: `capability`, state: `active`, tools: [], commands: `RUN install docker` }],
        },
    ];
    const el = mount();
    await nextTick();
    chipOf(el, `capability:docker`).click();
    await nextTick();
    expect(bodyButton(`Remove from environment`)).toBeUndefined();

    chipOf(el, `custom:zcode`).click();
    await nextTick();
    bodyButton(`Remove from environment`)?.click();
    await nextTick();
    expect(document.body.textContent).toContain(`Remove Zcode from the environment?`);
    expect(document.body.textContent).toContain(`Zcode stays installed until this sandbox is next rebuilt, and is gone after that.`);
    expect(rpc).not.toHaveBeenCalled();

    bodyButton(`Remove`)?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    expect(rpc).toHaveBeenCalledWith(`environment.remove`, { block: `zcode` });
    // The refusal is said under the list it was pressed in, not at the card's first row.
    expect([...el.querySelectorAll(`[role="alert"]`)].map((alert) => alert.textContent)).toEqual([expect.stringContaining(`the daemon said no`)]);
});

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

it(`says a request still waiting is only dropped, and offers no Remove to a reader who cannot decide`, async () => {
    contentsGroups.value = [
        {
            origin: `custom`,
            label: `Added for this workspace`,
            items: [{ id: `custom:sox`, name: `sox`, origin: `custom`, state: `awaiting-approval`, tools: [], commands: `RUN install sox`, block: `sox` }],
        },
    ];
    const el = mount();
    await nextTick();
    chipOf(el, `custom:sox`).click();
    await nextTick();
    bodyButton(`Remove from environment`)?.click();
    await nextTick();
    expect(document.body.textContent).toContain(`The request to add sox is dropped. Nothing is installed or rebuilt.`);
    app?.unmount();
    document.body.innerHTML = ``;

    active.value = { id: `sb1`, tier: `viewer` };
    const readOnly = mount();
    await nextTick();
    chipOf(readOnly, `custom:sox`).click();
    await nextTick();
    expect(document.body.textContent).not.toContain(`Remove from environment`);
});

it(`offers to move what Nix could carry to an agent, marked as its chips are, and not over a proposal or to a reader who cannot decide`, async () => {
    state.value = { ...environment, nixMigration: { blocks: [`ffmpeg`, `rust-tauri`] } };
    contentsGroups.value = [
        {
            origin: `custom`,
            label: `Added for this workspace`,
            items: [{ id: `custom:rust-tauri`, name: `Rust tauri`, origin: `custom`, state: `active`, tools: [], block: `rust-tauri` }],
        },
    ];
    const el = mount();
    await nextTick();
    const offer = el.querySelector(`[data-nix-migration]`);
    expect(offer?.textContent).toContain(`Updates stop reinstalling 2 tools`);
    expect([...(offer?.querySelectorAll(`[data-nix-tools] [aria-label]`) ?? [])].map((mark) => mark.getAttribute(`aria-label`))).toEqual([`ffmpeg`, `Rust tauri`]);
    offer?.querySelector<HTMLButtonElement>(`button`)?.click();
    expect(startAgent).toHaveBeenCalledTimes(1);
    expect(startAgent.mock.calls[0]?.[0]).toContain(`The blocks that could move: ffmpeg, rust-tauri.`);
    app?.unmount();
    proposal.value = { content: `# ---- sox ----\nRUN install sox\n`, hash: `p1` };
    expect(mount().querySelector(`[data-nix-migration]`)).toBeNull();
    app?.unmount();
    proposal.value = undefined;
    active.value = { id: `sb1`, tier: `viewer` };
    expect(mount().querySelector(`[data-nix-migration]`)).toBeNull();
});
