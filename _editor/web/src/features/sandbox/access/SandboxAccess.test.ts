// Access tab's rendered text after an invite: which of its two writes (daemon grant, platform record/email) failed, and
// refusal vs silence, must all read differently on screen. The page is parts drawn as tabs (People, Bots, Shared access,
// Sign-in, Programs, Allowed); a test about one opens it as a reader would, by its tab.
import { WORKSPACE_ROOT } from "@intentic/constants";
import { SANDBOX_ROUTE_NAMES } from "@intentic/sandbox-contract";
import "@intentic/testing/dom";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import type { OwnerGrant, OwnerGrantKind, StandingGrants } from "@intentic/sandbox-contract/schemas/standing-grants";
import type { ScreenBrowserAnswer } from "@intentic/sandbox-contract/schemas/screen-browser";
import type { StackGrant } from "@intentic/sandbox-contract/schemas/stack-grants";
import { type OrgPolicyState, OrgPolicyStateSchema, type OrgSectionMode } from "@intentic/sandbox-contract/schemas/organisation";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, computed, createApp, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { waitFor } from "@intentic/testing/bun";
import { IconStub } from "@intentic/ui/testing";
import { formatDate } from "@intentic/ui/format";
import { storeJson } from "@intentic/ui/storage";
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import type { SandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import type { JsonObject } from "@intentic/sandbox-contract/protocol/tool-schemas/json";

type StandingConversation = StandingGrants["conversations"][number];

// Import chain touches the API client and a media query (UI barrel's useDevice) at module eval; hence jsdom.

// What the daemon answers a call nobody in the test cares about: the empty version of each answer, so an unanswered read
// is a quiet section.
const quiet = (procedure: string) => {
    switch (procedure) {
        case `passkeys.list`:
            return { passkeys: [], required: false };
        case `controlTokens.list`:
            return { tokens: [] };
        case `signIn.revokeSessions`:
            return { ok: true };
        case `peers.runners`:
            return { runners: [] };
        default:
            return { members: [] };
    }
};
// The calls the tab's own sections make, answered by the procedure's name.
const rpc = jest.fn(async (procedure: string, _input?: unknown): Promise<unknown> => quiet(procedure));
const asked =
    (procedure: string) =>
    async (input?: unknown): Promise<never> =>
        // SAFETY: a test answers each procedure as its contract would; the fake is typed by the client either way.
        (await rpc(procedure, input)) as never;
jest.doMock(`../../../client/sandbox/sandboxClient`, () => ({ sandboxJson: async () => ({ links: [] }) }));
// The door inventory's reads (automations, workflows, CI, devices) fail unless a test answers them, so a door counts as
// unknown by default.
const unread = async (): Promise<never> => {
    throw new Error(`not answered in this test`);
};
type Answer<G extends keyof SandboxRpc, P extends keyof SandboxRpc[G]> = SandboxRpc[G][P] extends (...args: never[]) => Promise<infer A> ? A : never;
const profileList = ref([{ id: `engineering`, label: `Engineering`, brief: `Build with the team`, origin: `sandbox` as const, agents: `run` as const }]);
const serviceList = ref([{ id: `nightly`, label: `Nightly review`, steward: `owner@example.com`, profile: `engineering` }]);
const saveProfile = jest.fn(async (_profile: unknown) => ({ ok: true as const, holders: [{ email: `guest@example.com`, tier: `collaborator` as const }] }));
const saveService = jest.fn(async (_service: unknown) => ({ ok: true as const }));
const removeService = jest.fn(async (_id: unknown) => {
    throw new Error(`Used by nightly automation`);
});
// Personal unless a test binds it to an organisation that holds Areas, which keeps a folders answer to the areas it handed out.
const orgPolicy = ref<OrgPolicyState>({ bound: false });
// No browser of the sandbox's was ever opened on the owner's screen, unless a test says so.
const NO_SCREEN_BROWSER: ScreenBrowserAnswer = { opened: false, paused: false, sites: [] };
let screenBrowser = NO_SCREEN_BROWSER;
const held = (mode: OrgSectionMode): OrgPolicyState =>
    OrgPolicyStateSchema.parse({
        bound: true,
        receivedAt: `2026-10-26T00:00:00.000Z`,
        policy: { orgId: `acme`, orgName: `Acme`, version: 1, sections: { areas: mode } },
    });
const doorReads = {
    automations: jest.fn(async (): Promise<Answer<`automations`, `list`>> => unread()),
    workflows: jest.fn(async (): Promise<Answer<`workflows`, `list`>> => unread()),
    ci: jest.fn(async (): Promise<Answer<`ci`, `runs`>> => unread()),
    devices: jest.fn(async (): Promise<Answer<`system`, `devices`>> => unread()),
};
// What the person dialog's reach lists: a connection a reach can hold back, one it cannot (Docker has no credential), and
// one value the owner keeps. No extension contributes a tile, so a connection is named by itself.
const connected = {
    capabilities: jest.fn(
        async (): Promise<Answer<`capabilities`, `list`>> => ({
            capabilities: [
                { id: `github`, kind: `cli`, status: { state: `active` }, config: { provider: `github` }, secrets: [`token`] },
                { id: `docker`, kind: `docker`, status: { state: `active` }, config: {}, secrets: [] },
            ],
            recommendations: [],
        }),
    ),
    inventory: jest.fn(async () => ({
        entries: [{ key: `DATABASE_URL`, kind: `env` as const, status: `set` as const, storedAt: `the sandbox`, revealable: true }],
    })),
};
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({
    sandboxRpc: fakeSandboxRpc({
        members: {
            list: asked(`members.list`),
            grant: asked(`members.grant`),
            revoke: asked(`members.revoke`),
            self: asked(`members.self`),
            requests: asked(`members.requests`),
            dismissRequest: asked(`members.dismissRequest`),
        },
        passkeys: { list: asked(`passkeys.list`) },
        controlTokens: { list: asked(`controlTokens.list`), mint: asked(`controlTokens.mint`) },
        signIn: { revokeSessions: asked(`signIn.revokeSessions`) },
        peers: { runners: asked(`peers.runners`) },
        accessProfiles: { list: async () => ({ profiles: profileList.value }), save: (profile: unknown) => saveProfile(profile) },
        services: {
            list: async () => ({ services: serviceList.value }),
            save: (service: unknown) => saveService(service),
            remove: (id: unknown) => removeService(id),
        },
        automations: { list: () => doorReads.automations() },
        workflows: { list: () => doorReads.workflows() },
        ci: { runs: () => doorReads.ci() },
        system: { devices: () => doorReads.devices(), screenBrowserAccess: async () => screenBrowser },
        capabilities: { list: () => connected.capabilities() },
        secrets: { inventory: () => connected.inventory() },
        extensions: { list: async () => ({ extensions: [], invalid: [], pending: [], updateDefaults: { updates: `notify`, advisories: `auto-disable` } }) },
        org: { policy: async () => orgPolicy.value },
        // The folders an access is given are picked off the workspace's tree: one a role starts in, one none does.
        workspace: {
            tree: async () => ({
                root: WORKSPACE_ROOT,
                hidden: 0,
                barren: [],
                tree: [
                    { name: `finance`, path: `finance`, type: `dir` as const },
                    { name: `support`, path: `support`, type: `dir` as const },
                ],
            }),
        },
        // Sign-in's Previews group reads who may open the previews; open to anyone, which no test here is about.
        ports: { previewGuard: async () => ({ scope: `off` as const }) },
    }),
}));

const create = jest.fn();
const list = jest.fn(async (): Promise<{ members: unknown[] }> => ({ members: [] }));
const setTier = jest.fn();
const resend = jest.fn();
jest.doMock(`../../../lib/useApi`, () => ({
    apiClient: {
        invite: {
            list: () => list(),
            create: (...a: unknown[]) => create(...a),
            setTier: (...a: unknown[]) => setTier(...a),
            resend: (...a: unknown[]) => resend(...a),
        },
    },
}));

jest.doMock(`../../../client/auth/useAuth`, () => ({ useAuth: () => ({ user: ref({ email: `owner@example.com` }) }) }));
const role = ref<MemberTier>(`owner`);
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({
        active: computed(() => ({ name: `radarsu-mig`, tier: role.value })),
        activeSandboxId: ref(`s1`),
        daemonUrl: ref(`https://sandbox-abc.example.test`),
        // The sandbox answers: the roster and the door counts are cache reads, asked only of a sandbox that does.
        reachable: ref(true),
    }),
}));
// One role, started in the support folder: which folders hand it over is read off where it starts, never picked.
const roles = ref([{ id: `support`, label: `Support`, capabilities: [], workspace: { startIn: `support` } }]);
jest.doMock(`../../../models/sandbox/roles/useRoles`, () => ({ useRoles: () => ({ roles, connected: ref([]), isConnected: () => false }) }));
// Two stored areas, one folder each: one the role above starts in, one no role starts in — the two answers a fence
// can give.
const areas = ref([
    { id: `support`, label: `Support guest`, folders: [`support`] },
    { id: `finance`, label: `Finance`, folders: [`finance`] },
]);
const idle = { mutateAsync: async () => ({ ok: true }), isPending: ref(false) };
jest.doMock(`../../../models/sandbox/access/useAreas`, () => ({
    useAreas: () => ({
        areas,
        labelOf: (id: string) => areas.value.find((area) => area.id === id)?.label ?? id,
        loaded: computed(() => ({ state: `ready`, data: areas.value, refreshing: false, refreshError: undefined })),
        save: idle,
        remove: idle,
    }),
}));
jest.doMock(`../../../workbench/presence/usePresence`, () => ({ presenceOthers: [], presenceActivity: () => `` }));
// Session module touches GIS/localStorage at eval; needs only its expiry. Fixed date avoids timezone drift.
const sessionExpiresAt = ref<number | undefined>(Date.parse(`2026-09-24T12:00:00.000Z`));
jest.doMock(`../../../client/session/sandboxSession`, () => ({ useSandboxSession: () => ({ sessionExpiresAt }) }));
// What conversations were allowed inside their access: none unless a test lists one. Its take-back is a vue-query
// mutation, and this page mounts without a query client.
const standing = ref<readonly StandingConversation[]>([]);
// Beside them the yeses that name no conversation, and the kinds of those this sandbox could not read.
const ownerWide = ref<readonly OwnerGrant[]>([]);
const unreadable = ref<readonly OwnerGrantKind[]>([]);
const stacks = ref<readonly StackGrant[]>([]);
// Whether that list has been read; the test about the wait holds it back.
const grantsRead = ref(true);
const takeBackGrant = jest.fn(async (..._args: unknown[]): Promise<void> => undefined);
jest.doMock(`./useStandingGrants`, () => ({
    useStandingGrants: () => ({
        conversations: standing,
        ownerWide,
        stacks,
        unreadable,
        error: ref(undefined),
        loaded: computed(() =>
            grantsRead.value
                ? { state: `ready`, data: undefined, refreshing: false, refreshError: undefined }
                : { state: `waiting`, since: 0, retry: undefined },
        ),
        revoke: { mutateAsync: (...args: unknown[]) => takeBackGrant(...args) },
    }),
}));

// The AI notice reads the sandbox's settings, which no test here is about.
const quietGroup = { default: { render: () => null } };
jest.doMock(`../ai-literacy/AiLiteracySettings.vue`, () => quietGroup);

// Most tests here are about a picker Simple keeps folded away, so the page opens on Advanced; the page's own tests switch
// back and leave it Advanced again.
storeJson(`intentic:agent-tools-detail`, { "page:access": `advanced` });

const { default: SandboxAccess } = await import("./SandboxAccess.vue");
// The parts the tests open, loaded ahead: a lazy part's first load (compiling its .vue) outlasts settle()'s ticks once
// Bun (1.5 on) runs a 0 ms timer at once.
await Promise.all([import("./parts/AccessPeople.vue"), import("./parts/AccessSignIn.vue")]);
const { setDaemonRoutes } = await import("../../../client/sandbox/useDaemonRoutes");
const { forgetOperations } = await import("../../../workbench/operations/operations");
const { forgetAutosaves } = await import("../../../workbench/autosave/autosave");
const { queryClient } = await import("../../../lib/queryPersistence");
const { SANDBOX_MEMBERS } = await import("../../../lib/queryKeys");
const { providerAccounts } = await import("../../../models/providers/providerAccounts");
// A read that fails is shown at once rather than after the retries a browser would give it.
queryClient.setDefaultOptions({ queries: { ...queryClient.getDefaultOptions().queries, retry: false } });

let app: App | undefined;
let router: Router | undefined;
const mount = (): void => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(SandboxAccess) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    app.use(VueQueryPlugin, { queryClient });
    // The folders field links to the page that fixes what it reports (Roles); any path resolves.
    router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] });
    app.use(router);
    app.mount(el);
};
// Mounted on an address of its own, as a link from somewhere else opens the page.
const mountAt = async (address: string): Promise<void> => {
    mount();
    await router?.push(address);
    await settle();
};

const shown = (): string => document.body.textContent ?? ``;

const buttonLabelled = (label: string): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === label);

// The People group's own add row: an address, and the Add press that sends it.
const addPerson = async (address: string): Promise<void> => {
    // The last card of the group, drawn once the roster has landed: pressed, it becomes the address field in place.
    await settle();
    [...document.body.querySelectorAll(`button`)].find((button) => button.textContent?.trim().startsWith(`Add person`))?.click();
    await settle();
    const field = document.body.querySelector<HTMLInputElement>(`input[type=email]`);
    if (field === null) {
        throw new Error(`no address field in the add row`);
    }
    field.value = address;
    field.dispatchEvent(new Event(`input`));
    await nextTick();
    field.closest(`form`)?.dispatchEvent(new Event(`submit`));
    await settle();
};

// A person's tile, pressed: their panel opens under the tiles.
const openPerson = async (address: string): Promise<void> => {
    [...document.body.querySelectorAll<HTMLButtonElement>(`[role=group] button`)].find((tile) => tile.textContent?.includes(address))?.click();
    await settle();
};
const panel = (): HTMLElement | null => document.body.querySelector(`section[aria-label]`);
// One part of the open panel, by the label over it.
// A part of the panel by its header: a kit <Section> (its <section>, header first) or a block a view drew itself.
const part = (label: string): HTMLElement | undefined =>
    [...(panel()?.querySelectorAll<HTMLElement>(`section, div`) ?? [])].find((block) => block.firstElementChild?.textContent?.trim() === label);
// The page's own tabs, by name (a count on one rides after its name), and one pressed: its part replaces the one open.
const pageTabs = (): string[] =>
    [...document.body.querySelectorAll<HTMLButtonElement>(`[role=tablist][aria-label="Part of Access"] [role=tab]`)].map((button) =>
        (button.textContent ?? ``).replace(/\d+$/u, ``).trim(),
    );
const openPart = async (label: string): Promise<void> => {
    [...document.body.querySelectorAll<HTMLButtonElement>(`[role=tablist][aria-label="Part of Access"] [role=tab]`)]
        .find((button) => button.textContent?.trim().startsWith(label))
        ?.click();
    await settle();
};
const tab = async (label: string, within?: HTMLElement): Promise<void> => {
    [...(within ?? document.body).querySelectorAll<HTMLButtonElement>(`[role=tab]`)].find((button) => button.textContent?.trim() === label)?.click();
    await nextTick();
};
// What a choice says of itself on hover: its accessible name folds the hover card in, since a phone never sees it.
const hintOf = (label: string, within?: HTMLElement): string | null | undefined =>
    [...(within ?? document.body).querySelectorAll<HTMLButtonElement>(`[role=tab]`)].find((button) => button.textContent?.trim() === label)?.getAttribute(`aria-label`);
const tickRow = async (name: string, within?: HTMLElement): Promise<void> => {
    [...(within ?? panel() ?? document.body).querySelectorAll<HTMLLabelElement>(`label`)]
        .find((row) => row.textContent?.includes(name))
        ?.querySelector<HTMLInputElement>(`input[type=checkbox]`)
        ?.click();
    await nextTick();
};
// A folder picked off the workspace's tree under a field's label: its opener is the field's last button, and the tree's
// rows land in an overlay on the document body. The overlay points at the field and closes on one of no size, which is
// every element jsdom lays out, so the field is given one.
const pickFolder = async (folder: string, field = `Folders`): Promise<void> => {
    const group = panel()?.querySelector<HTMLElement>(`[role="group"][aria-label="${field}"]`);
    if (group === null || group === undefined) {
        throw new Error(`no folder field labelled ${field}`);
    }
    group.getBoundingClientRect = () => new DOMRect(0, 0, 320, 32);
    [...group.querySelectorAll(`button`)].at(-1)?.click();
    await settle();
    [...document.body.querySelectorAll(`button`)].find((row) => row.textContent?.trim() === folder)?.click();
    await settle();
};
// The panel saves a moment after the last change, so a run of clicks is one write.
const autosaved = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 700));
    await settle();
};


// Both rosters land on their own promise, so a row exists a few ticks after mount, not on the next one; a write runs
// through the operations ledger, which lands its answer a task later.
const settle = async (): Promise<void> => {
    for (let tick = 0; tick < 5; tick += 1) {
        await nextTick();
    }
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
};

// The daemon roster's every read, and the grant a guest write answers with.
const daemonMembers = jest.fn((): unknown[] => []);

afterEach(() => {
    rpc.mockReset();
    rpc.mockImplementation(async (procedure) => quiet(procedure));
    queryClient.clear();
    for (const read of Object.values(doorReads)) {
        read.mockReset();
        read.mockImplementation(unread);
    }
    role.value = `owner`;
    orgPolicy.value = { bound: false };
    screenBrowser = NO_SCREEN_BROWSER;
    // Nothing advertised reads as every route answered: today's daemon.
    setDaemonRoutes(undefined);
    create.mockReset();
    setTier.mockReset();
    resend.mockReset();
    daemonMembers.mockReset();
    daemonMembers.mockReturnValue([]);
    list.mockReset();
    list.mockResolvedValue({ members: [] });
    sessionExpiresAt.value = Date.parse(`2026-09-24T12:00:00.000Z`);
    standing.value = [];
    ownerWide.value = [];
    unreadable.value = [];
    grantsRead.value = true;
    stacks.value = [];
    takeBackGrant.mockReset();
    app?.unmount();
    app = undefined;
    forgetOperations();
    forgetAutosaves();
    document.body.innerHTML = ``;
});

it(`blames the sandbox only when the sandbox is what failed`, async () => {
    rpc.mockRejectedValue(new Error(`Request failed (500).`));
    mount();
    await addPerson(`guest@example.com`);

    expect(shown()).toContain(`Couldn't grant access on the sandbox`);
    expect(create).not.toHaveBeenCalled();
});

it(`does not ask whether the sandbox is online when the platform is what failed`, async () => {
    create.mockRejectedValue(new Error(`Internal server error`));
    mount();
    await addPerson(`guest@example.com`);

    expect(shown()).not.toMatch(/online\?/);
    expect(shown()).toContain(`recording the invite failed`);
});

it(`hands the owner the link when the email did not carry it`, async () => {
    const writeText = jest.fn(async () => undefined);
    Object.defineProperty(globalThis.navigator, `clipboard`, { value: { writeText }, configurable: true });
    create.mockResolvedValue({
        members: [{ email: `guest@example.com`, tier: `collaborator`, status: `pending`, invitedAt: `2026-08-18T00:00:00.000Z` }],
        link: `https://localhost:47145/invite/tok`,
        delivery: `local-link`,
    });
    mount();
    await addPerson(`guest@example.com`);

    expect(shown()).toContain(`Invited.`);
    expect(shown()).toContain(`https://localhost:47145/invite/tok`);

    const copy = [...document.body.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `Copy link`);
    copy?.click();
    await nextTick();
    expect(writeText).toHaveBeenCalledWith(`https://localhost:47145/invite/tok`);
});

// The link is the invite when mail did not carry it, and it can be read nowhere else: leaving the tab to open a chat
// app and coming back must still find it.
it(`keeps the link to carry across the tab closing and opening again`, async () => {
    create.mockResolvedValue({
        members: [{ email: `guest@example.com`, tier: `collaborator`, status: `pending`, invitedAt: `2026-08-18T00:00:00.000Z` }],
        link: `https://localhost:47145/invite/tok`,
        delivery: `local-link`,
    });
    mount();
    await addPerson(`guest@example.com`);
    app?.unmount();
    document.body.innerHTML = ``;

    mount();
    await settle();
    expect(shown()).toContain(`https://localhost:47145/invite/tok`);
});

it(`shows what the mail provider said when it refused`, async () => {
    create.mockResolvedValue({
        members: [],
        link: `https://app.test/invite/tok`,
        delivery: `refused`,
        reason: `Resend rejected the email (429): daily quota reached`,
    });
    mount();
    await addPerson(`guest@example.com`);

    expect(shown()).toContain(`The email was refused`);
    expect(shown()).toContain(`daily quota reached`);
    expect(shown()).toContain(`https://app.test/invite/tok`);
});

it(`names this browser and nothing it cannot list`, async () => {
    mount();
    await openPart(`Sign-in`);

    expect(shown()).toContain(`This browser`);
    // The date is formatted through the kit, in the READER's zone, so a fixture at 12:00Z prints as the 24th in
    // Europe and the 25th at UTC+14. Asserted through the same formatter the row uses rather than spelled out: a
    // hardcoded day here tests where the suite runs, not what the row says.
    expect(shown()).toContain(`owner@example.com · signed in until ${formatDate(sessionExpiresAt.value as number)}`);
    expect(shown()).not.toContain(`Other browsers`);
});

// undefined pass expiry means a daemon predating the session exchange, not merely absent.
it(`says only that this browser is signed in when there is no pass to date`, async () => {
    sessionExpiresAt.value = undefined;
    mount();
    await openPart(`Sign-in`);

    expect(shown()).toContain(`owner@example.com · signed in`);
    expect(shown()).not.toMatch(/signed in until/);
});

it(`arms sign-out-everywhere before firing it, and says who it hits`, async () => {
    mount();
    await openPart(`Sign-in`);

    buttonLabelled(`Sign out all browsers`)?.click();
    await nextTick();
    expect(rpc.mock.calls.some(([procedure]) => procedure === `signIn.revokeSessions`)).toBe(false);
    expect(shown()).toContain(`has to sign in again`);

    buttonLabelled(`Cancel`)?.click();
    await nextTick();
    expect(shown()).not.toContain(`has to sign in again`);
});

it(`revokes only on the confirming click, then reports it`, async () => {
    mount();
    await openPart(`Sign-in`);

    buttonLabelled(`Sign out all browsers`)?.click();
    await nextTick();
    // Two buttons share this label once armed; the confirm's is last.
    const confirm = [...document.body.querySelectorAll(`button`)].findLast((button) => button.textContent?.trim() === `Sign out all browsers`);
    confirm?.click();
    await settle();

    expect(rpc.mock.calls.some(([procedure]) => procedure === `signIn.revokeSessions`)).toBe(true);
    expect(shown()).toContain(`Every browser has been signed out`);
});

it(`mints an API token as the owner and shows it once with its snippet`, async () => {
    rpc.mockImplementation(async (procedure) => {
        if (procedure === `controlTokens.mint`) {
            return { id: `ct-1`, token: `ict_shown-once` };
        }
        if (procedure === `controlTokens.list`) {
            return {
                tokens: [
                    { id: `ct-1`, label: `nightly CI`, scope: `read`, createdAt: Date.parse(`2026-09-01T00:00:00Z`), createdBy: `owner@example.com` },
                ],
            };
        }
        return quiet(procedure);
    });
    mount();
    await openPart(`Programs`);
    await waitFor(() => expect(shown()).toContain(`nightly CI`));
    expect(shown()).toContain(`API tokens`);
    expect(shown()).toContain(`never used`);
    // The form is asked for, not standing open over the list.
    expect(buttonLabelled(`Mint token`)).toBeUndefined();

    buttonLabelled(`New token`)?.click();
    await nextTick();
    buttonLabelled(`Mint token`)?.click();
    await waitFor(() => expect(shown()).toContain(`ict_shown-once`));
    expect(shown()).toContain(`Shown once`);
    const mintCall = rpc.mock.calls.find(([procedure]) => procedure === `controlTokens.mint`);
    if (mintCall === undefined) {
        throw new Error(`no mint request reached the sandbox`);
    }
    const body = mintCall[1] as { scope: string; expiresAt?: number };
    expect(body.scope).toBe(`read`);
    expect(body.expiresAt).toBeGreaterThan(Date.now());
    // Minted, the form gives way to the value it made, and New token is offered again.
    expect(buttonLabelled(`Mint token`)).toBeUndefined();
    expect(buttonLabelled(`New token`)?.disabled).toBe(false);
});

it(`says what a token is for when there is none, rather than drawing an empty card`, async () => {
    mount();
    await openPart(`Programs`);
    await waitFor(() => expect(shown()).toContain(`No API tokens.`));
    buttonLabelled(`New token`)?.click();
    await nextTick();
    expect(shown()).not.toContain(`No API tokens.`);
    buttonLabelled(`Cancel`)?.click();
    await nextTick();
    expect(buttonLabelled(`Mint token`)).toBeUndefined();
});

// The grants the daemon was sent, in order.
const grantsSent = (): unknown[] => rpc.mock.calls.filter(([procedure]) => procedure === `members.grant`).map(([, grant]) => grant);

const accepted = (tier: string) => ({ email: `guest@example.com`, tier, status: `accepted`, invitedAt: `2026-08-18T00:00:00.000Z` });
// A member the platform and the daemon both know, the daemon answering whatever `daemonMembers` holds.
const withMember = (tier: string, row: Record<string, unknown> = {}): void => {
    list.mockResolvedValue({ members: [accepted(tier)] });
    daemonMembers.mockReturnValue([{ email: `guest@example.com`, tier, ...row }]);
    rpc.mockImplementation(async (procedure) => (procedure === `members.list` || procedure === `members.grant` ? { members: daemonMembers() } : quiet(procedure)));
};

/* ADDING A PERSON: an address alone, and they start able to see and nothing more. */

it(`adds a person read-only with nothing to spend, and opens them`, async () => {
    create.mockResolvedValue({
        members: [{ email: `dee@corp.example`, tier: `viewer`, status: `pending`, invitedAt: `2026-08-18T00:00:00.000Z` }],
        link: `https://localhost:47145/invite/tok`,
        delivery: `sent`,
    });
    mount();
    await settle();
    await addPerson(`dee@corp.example`);

    expect(grantsSent()).toEqual([
        { email: `dee@corp.example`, tier: `viewer`, emailSignIn: true, agents: `off`, credentials: { capabilities: [], secrets: [] }, aiAccounts: `all`, manages: [] },
    ]);
    expect(create).toHaveBeenCalledWith({ sandboxId: `s1`, email: `dee@corp.example`, tier: `viewer`, manages: [] });
    // Their tile says what they can do, and their panel is open for the rest.
    expect(shown()).toContain(`Can see`);
    expect(panel()?.textContent).toContain(`Invite pending`);
});

/* THE PANEL: each change saves a moment after it is made, as one grant; an answer the daemon would refuse waits, said. */

// A person who only chats reaches the roles that start in their folders and nothing else, so the daemon refuses one with
// no folder or one whose folders no role starts in; the panel holds it until it is one the daemon takes, then sends it whole.
it(`holds a move to chatting until its folders reach a role, then saves it`, async () => {
    withMember(`collaborator`);
    setTier.mockResolvedValue({ members: [accepted(`guest`)] });
    mount();
    await settle();
    await openPerson(`guest@example.com`);
    await tab(`Chat with roles`);
    await autosaved();
    expect(shown()).toContain(`Not saved`);
    expect(shown()).toContain(`they talk to the roles that start there`);
    expect(grantsSent()).toEqual([]);

    await pickFolder(`support`);
    expect(shown()).not.toContain(`No role starts in these folders.`);
    // Who they will talk to is read off the folders, never picked.
    expect(panel()?.querySelector(`[data-talks-to]`)?.textContent).toContain(`Support`);
    daemonMembers.mockReturnValue([{ email: `guest@example.com`, tier: `guest`, agents: `chat`, areas: [`support`] }]);
    await autosaved();

    expect(grantsSent()).toEqual([
        { email: `guest@example.com`, tier: `guest`, emailSignIn: false, agents: `chat`, areas: [`support`], credentials: `all`, aiAccounts: `all`, manages: [] },
    ]);
    expect(setTier).toHaveBeenCalledWith({ sandboxId: `s1`, email: `guest@example.com`, tier: `guest`, manages: [] });
});

// Every roster write runs one at a time under one ledger key, which turns a second away. A save is no press anybody can
// make again: it used to be turned away unheard while the panel said Saved. It waits for the write ahead of it now, and
// the panel says Saving until its own write has landed.
it(`saves a change made while a resend is on its way once the resend ends, and says Saving until then`, async () => {
    withMember(`collaborator`);
    list.mockResolvedValue({ members: [{ ...accepted(`collaborator`), status: `pending` }] });
    setTier.mockResolvedValue({ members: [{ ...accepted(`writer`), status: `pending` }] });
    let resent: (answer: unknown) => void = () => undefined;
    resend.mockImplementation(() => new Promise((resolve) => (resent = resolve)));
    mount();
    await settle();
    await openPerson(`guest@example.com`);
    await tab(`Off`, part(`Agents`));
    buttonLabelled(`Resend`)?.click();
    await autosaved();

    expect(resend).toHaveBeenCalledTimes(1);
    expect(grantsSent()).toEqual([]);
    expect(shown()).toContain(`Saving`);

    resent({ members: [{ ...accepted(`collaborator`), status: `pending` }], link: `https://localhost:47145/invite/tok`, delivery: `sent` });
    await waitFor(() => expect(grantsSent()).toHaveLength(1));
    expect(grantsSent()[0]).toMatchObject({ email: `guest@example.com`, agents: `off` });
    await waitFor(() => expect(shown()).toContain(`Saved`));
});

// The refusal the owner cannot read off the fence itself: real folders can still hand over nobody.
it(`will not save a chat in folders no role starts in, and says so`, async () => {
    withMember(`collaborator`);
    mount();
    await settle();
    await openPerson(`guest@example.com`);
    await tab(`Chat with roles`);
    await pickFolder(`finance`);
    await autosaved();

    expect(shown()).toContain(`No role starts in these folders.`);
    expect(grantsSent()).toEqual([]);
    expect(setTier).not.toHaveBeenCalled();
});

// Seeing and editing are separate answers: someone may read the whole workspace and change files in one area by hand,
// with agents off, which is a writer that drives nothing. A folder picked is held as the area already naming it alone.
it(`lets a person edit some folders by hand, see everything, and run no agents`, async () => {
    withMember(`collaborator`);
    setTier.mockResolvedValue({ members: [accepted(`writer`)] });
    mount();
    await settle();
    await openPerson(`guest@example.com`);
    await tab(`Off`, part(`Agents`));
    await tab(`Only these folders`, part(`Can edit by hand`));
    await pickFolder(`support`, `Can edit by hand`);
    await autosaved();

    expect(grantsSent()).toEqual([
        { email: `guest@example.com`, tier: `writer`, emailSignIn: false, agents: `off`, edit: [`support`], credentials: `all`, aiAccounts: `all`, manages: [] },
    ]);
    expect(setTier).toHaveBeenCalledWith({ sandboxId: `s1`, email: `guest@example.com`, tier: `writer`, manages: [] });
});

// What their agents may spend is in the same panel, sent in the same grant, and enforced by the sandbox. Narrowing
// starts from nothing ticked, lists only what a reach can hold back, and names the rest as always available.
it(`limits what a person's agents may use`, async () => {
    withMember(`collaborator`);
    mount();
    await settle();
    await openPerson(`guest@example.com`);
    await tab(`Only these`, part(`Connections and secrets`));
    await settle();
    expect(shown()).toContain(`0 of 2 picked`);
    expect(hintOf(`Only these`, part(`Connections and secrets`))).toContain(`Always available Docker`);
    await tickRow(`github`);
    await autosaved();

    expect(grantsSent()).toEqual([
        {
            email: `guest@example.com`,
            tier: `collaborator`,
            emailSignIn: false,
            agents: `run`,
            credentials: { capabilities: [`github`], secrets: [] },
            aiAccounts: `all`,
            manages: [],
        },
    ]);
    expect(setTier).not.toHaveBeenCalled();
});

// Which AI accounts pay for their turns is its own answer beside what their agents work with: narrowing it starts from
// nothing ticked, and the grant names the accounts as the daemon keys them, so a turn on any other is refused there.
it(`limits which AI accounts a person's conversations run on`, async () => {
    providerAccounts.value = {
        ...providerAccounts.value,
        claude: [
            { id: `home`, label: `Home`, connectedAt: 0 },
            { id: `work`, label: `Work`, connectedAt: 1 },
        ],
    };
    try {
        withMember(`collaborator`);
        mount();
        await settle();
        await openPerson(`guest@example.com`);
        const accounts = part(`AI accounts`);
        expect(hintOf(`All`, accounts)).toContain(`Every AI account`);
        await tab(`Only these`, accounts);
        await settle();
        expect(shown()).toContain(`Pick at least one AI account their agents can run on.`);
        await tickRow(`Work`, part(`AI accounts`));
        await autosaved();

        expect(grantsSent()).toEqual([
            { email: `guest@example.com`, tier: `collaborator`, emailSignIn: false, agents: `run`, credentials: `all`, aiAccounts: [`claude:work`], manages: [] },
        ]);
    } finally {
        providerAccounts.value = { ...providerAccounts.value, claude: [] };
    }
});

// Managing is every other answer at once, so it is asked first; the panel then says what it hands over rather than
// drawing controls that would mean nothing. What their conversations spend is still asked beneath it.
it(`gives a person full access with the first choice`, async () => {
    withMember(`viewer`);
    setTier.mockResolvedValue({ members: [accepted(`maintainer`)] });
    mount();
    await settle();
    await openPerson(`guest@example.com`);
    await tab(`Full access`, part(`Access`));
    expect(shown()).toContain(`People and access (their own too), secrets, the privacy shield, AI accounts`);
    expect(shown()).toContain(`Every setting and connection, and publishing`);
    expect(hintOf(`Chat with roles`)).toBeUndefined();
    expect(hintOf(`All`, part(`AI accounts`))).toContain(`Every AI account`);
    expect(part(`Connections and secrets`)?.textContent).toContain(`Only these`);
    expect(shown()).not.toContain(`can lift them`);
    await autosaved();

    expect(grantsSent()).toEqual([{ email: `guest@example.com`, tier: `maintainer`, emailSignIn: false, credentials: `all`, aiAccounts: `all` }]);
    expect(setTier).toHaveBeenCalledWith({ sandboxId: `s1`, email: `guest@example.com`, tier: `maintainer` });
});

// Managing the sandbox and paying for every turn are separate answers: someone may change every setting, add providers
// included, while their own turns run only on the accounts picked for them. The AI accounts picked before carry across.
it(`gives a person full access on only some AI accounts`, async () => {
    providerAccounts.value = {
        ...providerAccounts.value,
        claude: [
            { id: `home`, label: `Home`, connectedAt: 0 },
            { id: `work`, label: `Work`, connectedAt: 1 },
        ],
    };
    try {
        withMember(`collaborator`);
        setTier.mockResolvedValue({ members: [accepted(`maintainer`)] });
        mount();
        await settle();
        await openPerson(`guest@example.com`);
        await tab(`Only these`, part(`AI accounts`));
        await tickRow(`Work`, part(`AI accounts`));
        await tab(`Full access`, part(`Access`));
        expect(shown()).toContain(`can lift them`);
        await autosaved();

        expect(grantsSent().at(-1)).toEqual({ email: `guest@example.com`, tier: `maintainer`, emailSignIn: false, credentials: `all`, aiAccounts: [`claude:work`] });
    } finally {
        providerAccounts.value = { ...providerAccounts.value, claude: [] };
    }
});

// With no role starting in any folder, nobody can be set to chat; that is said once, before any folder is tried.
it(`tells the owner up front when no role starts in a folder to chat with`, async () => {
    const homed = roles.value;
    roles.value = [];
    try {
        withMember(`viewer`);
        mount();
        await settle();
        await openPerson(`guest@example.com`);
        await tab(`Chat with roles`);
        expect(shown()).toContain(`No role starts in a folder yet.`);
    } finally {
        roles.value = homed;
    }
});

// A grant replaces the member's whole row on the daemon, so one sent while that roster is unread would drop what the
// row holds and widen what the person gets; the tab says so and opens nobody to rewrite.
it(`opens nobody while it cannot read what each person may do`, async () => {
    list.mockResolvedValue({ members: [accepted(`collaborator`)] });
    rpc.mockImplementation(async (procedure) => {
        if (procedure === `members.list`) {
            throw new Error(`Request failed (503).`);
        }
        return quiet(procedure);
    });
    mount();
    await settle();

    expect(shown()).toContain(`guest@example.com`);
    expect(shown()).toContain(`Couldn't read what each person may do, so nobody's access can be changed until the sandbox answers.`);
    await openPerson(`guest@example.com`);
    expect(panel()).toBeNull();
    expect(grantsSent()).toEqual([]);
});

// The tile names a person by what they can do, from the daemon's own row.
it(`names each person by what they can do`, async () => {
    withMember(`writer`, { areas: [`support`], agents: `off`, edit: [`support`] });
    mount();
    await settle();
    expect(shown()).toContain(`Edits`);
});


// Writer is the tier just under the maintainer floor these surfaces share, so it is the one a looser gate would let in.
it(`keeps the token surfaces off the tab of a member below maintainer`, async () => {
    role.value = `writer`;
    mount();
    await settle();
    // Their own card and their own passkeys: Programs and Allowed are not theirs to open.
    expect(pageTabs()).toEqual([`People`, `Sign-in`]);
    await openPart(`Sign-in`);
    expect(shown()).toContain(`Passkeys`);
    expect(shown()).not.toContain(`Signed-in browsers`);
    // Who may open the previews is read by every member, and changed by whoever runs people and access.
    await waitFor(() => expect(shown()).toContain(`The owner, Full access, or someone given People and access changes who can open previews.`));
    // An address naming a part they are not drawn opens their first.
    app?.unmount();
    document.body.innerHTML = ``;
    await mountAt(`/?section=programs`);
    expect(shown()).not.toContain(`API tokens`);
    expect(shown()).toContain(`The owner, Full access, or someone given People and access invites people and changes access.`);
});

// Full access holds the owner's operating authority whole: the credential and door surfaces, and the roster too, which
// it reads, invites to and changes like the owner.
it(`gives Full access the token, sign-out and door surfaces, and the roster`, async () => {
    role.value = `maintainer`;
    mount();
    await settle();

    expect(pageTabs()).toEqual([`People`, `Bots`, `Shared access`, `Sign-in`, `Programs`, `Allowed`]);
    expect(list).toHaveBeenCalledTimes(1);
    expect(buttonLabelled(`Add person`)?.disabled).toBe(false);
    expect(shown()).not.toContain(`invites people and changes access`);

    await openPart(`Programs`);
    expect(shown()).toContain(`API tokens`);
    expect(buttonLabelled(`New token`)?.disabled).toBe(false);
    expect(shown()).toContain(`Other ways in`);

    await openPart(`Sign-in`);
    expect(shown()).toContain(`Signed-in browsers`);
    expect(buttonLabelled(`Sign out all browsers`)?.disabled).toBe(false);
});

// Every door read answers "none in use": a zero is a door nobody opened, so the group has nothing to say and is not drawn.
it(`leaves out the other ways in when no door is in use`, async () => {
    doorReads.automations.mockResolvedValue({ automations: [] });
    doorReads.workflows.mockResolvedValue({ workflows: [] });
    doorReads.ci.mockResolvedValue({ repos: [], runs: [] });
    doorReads.devices.mockResolvedValue({ devices: [] });
    rpc.mockImplementation(async (procedure) => quiet(procedure));
    mount();
    await openPart(`Programs`);
    await settle();

    expect(shown()).toContain(`API tokens`);
    expect(shown()).not.toContain(`Other ways in`);
});

// Only the doors in use are rows, and a paired machine is counted rather than described; a door the daemon could not
// read stays, since an unread door is not a closed one.
it(`lists only the doors in use, with paired machines counted`, async () => {
    doorReads.automations.mockResolvedValue({ automations: [] });
    doorReads.ci.mockResolvedValue({ repos: [], runs: [] });
    doorReads.devices.mockResolvedValue({ devices: [{ key: `laptop`, label: `laptop` }, { key: `desk`, label: `desk` }] });
    rpc.mockImplementation(async (procedure) => quiet(procedure));
    mount();
    await openPart(`Programs`);
    await settle();

    expect(shown()).toContain(`Other ways in`);
    expect(shown()).not.toContain(`Webhooks`);
    expect(shown()).not.toContain(`CI notifications`);
    expect(shown()).toContain(`Release gates`);
    expect(shown()).toContain(`2 devices, each holding its own enrollment key.`);
    expect(shown()).not.toContain(`0 runners`);
});

// What a conversation was allowed is taken back here, where the rest of who-reaches-this-box is: the Needs you inbox's
// Allowed tab until 2026-10-12. Nothing standing draws nothing.
it(`lists what conversations were allowed, each with Revoke`, async () => {
    mount();
    await openPart(`Allowed`);
    expect(shown()).not.toContain(`Conversation permissions`);
    // Nothing standing is said, not drawn as a blank part.
    await waitFor(() => expect(shown()).toContain(`Nothing is allowed past the rules`));
    app?.unmount();
    document.body.innerHTML = ``;

    standing.value = [
        { conversationId: `c1`, installs: false, secrets: [`GITHUB_TOKEN`], tools: [], everything: false, autoApprove: false, rules: [], releases: [] },
    ];
    mount();
    await openPart(`Allowed`);

    expect(shown()).not.toContain(`Nothing is allowed past the rules`);
    expect(shown()).toContain(`Conversation permissions`);
    expect(shown()).toContain(`May send GITHUB_TOKEN to any host, not only its own`);
    expect(buttonLabelled(`Revoke`)?.disabled).toBe(false);
});

// The sites agents may use in the browser this sandbox shows on the owner's screen: said only once it opened one there.
// Before, "agents can't use it" read as the owner's own browser or the agents' (2026-12-23).
it(`says nothing about a sandbox browser on the owner's screen until one was opened there`, async () => {
    mount();
    await openPart(`Allowed`);
    expect(shown()).toContain(`Nothing is allowed past the rules`);
    expect(document.body.querySelector(`[data-screen-browser]`)).toBeNull();
    app?.unmount();
    document.body.innerHTML = ``;
    queryClient.clear();

    screenBrowser = { opened: true, paused: false, sites: [] };
    mount();
    await openPart(`Allowed`);
    expect(document.body.querySelector(`[data-screen-browser]`)?.textContent).toContain(`Sandbox browser on your screen`);
});

// Said while the list was still being read, it stood for a moment over the yeses about to land (2026-12-23).
it(`does not say nothing is allowed before the list has been read`, async () => {
    grantsRead.value = false;
    mount();
    await openPart(`Allowed`);
    expect(shown()).not.toContain(`Nothing is allowed past the rules`);

    grantsRead.value = true;
    await waitFor(() => expect(shown()).toContain(`Nothing is allowed past the rules`));
});

// The yeses that name no conversation sit above the conversations, in a group of their own: a policy line allowed with
// Always, an approved hook set, an approved extension, a managed stack's secrets. Each is revoked by what names it, the
// policy line itself, the set's digest, the extension's id, the stack on its computer.
it(`lists the owner-wide yeses above the conversations, and takes each back by its own name`, async () => {
    const digest = `a`.repeat(64);
    ownerWide.value = [
        { kind: `extension`, id: `acme.toolbox`, powers: [`runs a backend bundle inside the daemon's extension host`], at: Date.now() - 60_000 },
        { kind: `command-policy`, line: `Deleting build directories under /work is fine.`, at: Date.now() - 120_000, by: `ada@acme.dev` },
        { kind: `hook-set`, digest, hooks: [`PreToolUse (Bash): ./guard.sh`], at: Date.now() - 180_000 },
    ];
    stacks.value = [{ repo: `shop`, stack: `web`, device: `rog`, secrets: [`DB_URL`], grantedBy: `ada@acme.dev`, grantedAt: new Date(Date.now() - 240_000).toISOString() }];
    standing.value = [{ conversationId: `c1`, installs: false, secrets: [`GITHUB_TOKEN`], tools: [], everything: false, autoApprove: false, rules: [], releases: [] }];
    mount();
    await openPart(`Allowed`);

    expect(shown()).toContain(`web on rog may receive DB_URL`);
    expect(shown()).toContain(`Sandbox-wide permissions`);
    expect(shown()).toContain(`Conversation permissions`);
    expect(shown()).toContain(`Safety policy: Deleting build directories under /work is fine.`);
    expect(shown()).toContain(`allowed by ada@acme.dev`);
    expect(shown()).toContain(`Claude Code hooks may run: PreToolUse (Bash): ./guard.sh`);
    expect(shown()).toContain(`Extension acme.toolbox may run`);
    expect(shown()).toContain(`approved to: runs a backend bundle inside the daemon's extension host`);
    // The conversation's own yes is still there, after them.
    expect(shown().indexOf(`May send GITHUB_TOKEN to any host, not only its own`)).toBeGreaterThan(shown().indexOf(`Extension acme.toolbox may run`));

    const revokes = [...document.body.querySelectorAll(`button`)].filter((button) => button.textContent?.trim() === `Revoke`);
    expect(revokes).toHaveLength(5);
    for (const button of revokes.slice(0, 4)) {
        button.click();
        await settle();
    }
    expect(takeBackGrant.mock.calls).toEqual([
        [{ kind: `extension`, what: `acme.toolbox` }],
        [{ kind: `command-policy`, what: `Deleting build directories under /work is fine.` }],
        [{ kind: `hook-set`, what: digest }],
        [{ kind: `stack`, repo: `shop`, stack: `web`, device: `rog` }],
    ]);
});

// (2026-12-14) Starting agent runs spends the owner's subscriptions, so an extension approved for it says so first.
it(`leads an approved extension's powers with starting agent runs`, async () => {
    ownerWide.value = [
        {
            kind: `extension`,
            id: `acme.refund-desk`,
            powers: [`runs a backend bundle inside the daemon's extension host`, `starts agent runs on your models and subscriptions`],
            at: Date.now() - 60_000,
        },
    ];
    mount();
    await openPart(`Allowed`);

    expect(shown()).toContain(
        `approved to: starts agent runs on your models and subscriptions; runs a backend bundle inside the daemon's extension host`,
    );
});

it(`says which owner-wide records could not be read, and draws the list for them alone`, async () => {
    unreadable.value = [`hook-set`, `extension`];
    mount();
    await openPart(`Allowed`);
    expect(shown()).toContain(`Sandbox-wide permissions`);
    expect(shown()).not.toContain(`Conversation permissions`);
    expect(shown()).toContain(`none of it stands until the file is fixed: hook sets, extensions.`);
});

/* EMAIL SIGN-IN: whether intentic's word for an address opens this sandbox for its person, decided with the invite and
   switched in the panel afterwards. */

// Google already vouches for its own addresses: a second road for one is one the owner did not ask for.
it(`leaves email-code sign-in off for an address Google holds`, async () => {
    create.mockResolvedValue({ members: [], link: `https://localhost:47145/invite/tok`, delivery: `sent` });
    mount();
    await settle();
    const address = [`dee`, `gmail.com`].join(`@`);
    await addPerson(address);

    expect(grantsSent()).toEqual([
        { email: address, tier: `viewer`, emailSignIn: false, agents: `off`, credentials: { capabilities: [], secrets: [] }, aiAccounts: `all`, manages: [] },
    ]);
});

// Changing how somebody signs in is one daemon write that carries the rest of their access as it stands (a grant
// replaces the row whole), and nothing for the platform, whose record has no way in to hold.
it(`changes a person's email sign-in with the rest of their access kept, at the sandbox alone`, async () => {
    withMember(`collaborator`, { areas: [`support`] });
    mount();
    await settle();
    await openPerson(`guest@example.com`);
    const toggle = [...(panel()?.querySelectorAll<HTMLInputElement>(`input[role="switch"]`) ?? [])].at(-1);
    expect(toggle?.checked).toBe(false);
    toggle?.click();
    await autosaved();

    expect(grantsSent()).toEqual([
        { email: `guest@example.com`, tier: `collaborator`, emailSignIn: true, agents: `run`, areas: [`support`], credentials: `all`, aiAccounts: `all`, manages: [] },
    ]);
    expect(setTier).not.toHaveBeenCalled();
});

// A grant replaces the row whole, and the panel used to send it from the row as it was when opened: what another manager,
// a second window or an agent changed meanwhile was taken back by the next change here. The panel follows the roster
// wherever it has not changed an answer, sending nothing for that, and its own change goes on top of what is stored.
it(`keeps what another manager changed in an open person's access when this panel's own change saves`, async () => {
    withMember(`collaborator`, { areas: [`support`] });
    mount();
    await settle();
    await openPerson(`guest@example.com`);

    daemonMembers.mockReturnValue([{ email: `guest@example.com`, tier: `collaborator`, areas: [`support`], credentials: { capabilities: [`github`], secrets: [] } }]);
    await queryClient.refetchQueries({ queryKey: SANDBOX_MEMBERS.every });
    await autosaved();
    expect(grantsSent()).toEqual([]);

    [...(panel()?.querySelectorAll<HTMLInputElement>(`input[role="switch"]`) ?? [])].at(-1)?.click();
    await autosaved();

    expect(grantsSent()).toEqual([
        {
            email: `guest@example.com`,
            tier: `collaborator`,
            emailSignIn: true,
            agents: `run`,
            areas: [`support`],
            credentials: { capabilities: [`github`], secrets: [] },
            aiAccounts: `all`,
            manages: [],
        },
    ]);
});

// A grant names the revision of the row the panel's draft stands on. The daemon refuses one made from a row since
// replaced with the row as it now stands (409); the draft is moved onto that row and sent
// once more, naming it, and the next grant names the revision that one left.
const refusingOnceAsStale = (current: JsonObject): void => {
    let refused = false;
    rpc.mockImplementation(async (procedure, grant) => {
        if (procedure === `members.grant`) {
            if (!refused) {
                refused = true;
                throw new SandboxHttpError(409, `their access changed since it was read`, {}, { reason: `stale`, current });
            }
            // The row the grant makes, as the daemon stores one: every AI account and every credential as no list at all.
            // SAFETY: the grant is the one useRosterWrites sent, an object.
            const { revision: _named, credentials, aiAccounts, ...row } = grant as Record<string, unknown>;
            const kept = Object.entries({ credentials, aiAccounts }).filter(([, value]) => value !== `all`);
            daemonMembers.mockReturnValue([{ ...row, ...Object.fromEntries(kept), revision: `r3` }]);
        }
        return procedure === `members.list` || procedure === `members.grant` ? { members: daemonMembers() } : quiet(procedure);
    });
};

it(`moves a grant refused as made from a replaced row onto the row as stored, and sends it once more`, async () => {
    withMember(`collaborator`, { areas: [`support`], revision: `r1` });
    refusingOnceAsStale({ email: `guest@example.com`, tier: `collaborator`, areas: [`support`], credentials: { capabilities: [`github`], secrets: [] }, revision: `r2` });
    mount();
    await settle();
    await openPerson(`guest@example.com`);

    [...(panel()?.querySelectorAll<HTMLInputElement>(`input[role="switch"]`) ?? [])].at(-1)?.click();
    await autosaved();
    await waitFor(() => expect(grantsSent()).toHaveLength(2));

    const mine = { email: `guest@example.com`, tier: `collaborator`, emailSignIn: true, agents: `run`, areas: [`support`], aiAccounts: `all`, manages: [] };
    expect(grantsSent()).toEqual([
        { ...mine, credentials: `all`, revision: `r1` },
        { ...mine, credentials: { capabilities: [`github`], secrets: [] }, revision: `r2` },
    ]);
    expect(shown()).not.toContain(`changed elsewhere`);

    [...(panel()?.querySelectorAll<HTMLInputElement>(`input[role="switch"]`) ?? [])].at(-1)?.click();
    await autosaved();
    await waitFor(() => expect(grantsSent()).toHaveLength(3));
    expect(grantsSent()[2]).toMatchObject({ emailSignIn: false, credentials: { capabilities: [`github`], secrets: [] }, revision: `r3` });
});

// An answer the reader changed that another manager changed too keeps the reader's, and is the one thing the panel says.
it(`says which of a person's answers changed elsewhere too`, async () => {
    withMember(`collaborator`, { revision: `r1` });
    refusingOnceAsStale({ email: `guest@example.com`, tier: `collaborator`, agents: `home`, revision: `r2` });
    setTier.mockResolvedValue({ members: [accepted(`viewer`)] });
    mount();
    await settle();
    await openPerson(`guest@example.com`);

    await tab(`Off`, part(`Agents`));
    await autosaved();
    await waitFor(() => expect(grantsSent()).toHaveLength(2));
    expect(grantsSent()[1]).toMatchObject({ agents: `off`, revision: `r2` });
    await waitFor(() => expect(panel()?.textContent).toContain(`Also changed elsewhere: Agents. Your version was saved.`));
});

/* THE PARTS: People opens first, every other part is a tab and an address, and the links made before the parts had names
   still land where they meant. */

it(`opens on People, and keeps the part it was switched to in the address`, async () => {
    mount();
    await settle();
    expect(pageTabs()).toEqual([`People`, `Bots`, `Shared access`, `Sign-in`, `Programs`, `Allowed`]);
    expect(shown()).toContain(`Add person`);
    expect(shown()).not.toContain(`Passkeys`);

    await openPart(`Sign-in`);
    expect(router?.currentRoute.value.query[`section`]).toBe(`sign-in`);
    expect(shown()).toContain(`Passkeys`);
    expect(shown()).not.toContain(`Add person`);

    // Back on the first part, the address names none.
    await openPart(`People`);
    expect(router?.currentRoute.value.query[`section`]).toBeUndefined();
});

// Linked sandboxes left Programs for Messages ▸ Older sandboxes (2026-12-19): the addresses a waiting linked task named
// (the section's anchor, a daemon's `?section=links` push) open the Messages page, where that task is answered now.
it(`opens Messages from a waiting linked task's old addresses`, async () => {
    const access = (query: Record<string, string>, hash = ``): string => insidePath(`s1`, page.sandboxSettings(`access`, { query, hash }));
    // The harness's router names no sandbox in its routes, so the page is placed in the one open, as the app's is.
    activeSandboxId.value = `s1`;
    for (const address of [access({}, `linked-sandboxes`), access({ section: `links` }), access({ section: `programs` }, `linked-sandboxes`)]) {
        await mountAt(address);
        await waitFor(() => expect(router?.currentRoute.value.fullPath).toBe(insidePath(`s1`, page.messages())));
        app?.unmount();
        document.body.innerHTML = ``;
    }
    activeSandboxId.value = undefined;
});

it(`counts what stands on the Allowed tab, so it is seen from any part`, async () => {
    ownerWide.value = [{ kind: `command-policy`, line: `Deleting build directories under /work is fine.`, at: Date.now() - 120_000, by: `ada@acme.dev` }];
    standing.value = [{ conversationId: `c1`, installs: false, secrets: [`GITHUB_TOKEN`], tools: [], everything: false, autoApprove: false, rules: [], releases: [] }];
    mount();
    await settle();
    const allowed = [...document.body.querySelectorAll(`[role=tab]`)].find((button) => button.textContent?.trim().startsWith(`Allowed`));
    expect(allowed?.textContent?.trim()).toBe(`Allowed2`);
});


// Areas and Profiles were parts of their own until 2026-12-19: both are Shared access now, and an old address for either
// lands there. An organisation holding the Areas section keeps its areas: a folders answer offers only those, by name.
it(`opens Shared access from the old Areas and Profiles addresses, and keeps an organisation's areas`, async () => {
    await mountAt(`/?section=areas`);
    await waitFor(() => expect(shown()).toContain(`Engineering`));
    expect(buttonLabelled(`New access`)).toBeDefined();
    app?.unmount();
    document.body.innerHTML = ``;

    await mountAt(`/?section=profiles`);
    await waitFor(() => expect(shown()).toContain(`Engineering`));
    app?.unmount();
    document.body.innerHTML = ``;

    queryClient.clear();
    orgPolicy.value = held(`locked`);
    withMember(`collaborator`, { areas: [`support`] });
    mount();
    await settle();
    await openPerson(`guest@example.com`);
    // Named as the organisation named it, where a folder picked off the tree would read as its path.
    await waitFor(() => expect(part(`Folders`)?.textContent).toContain(`Support guest`));
});

it(`hides shared access and bots on older daemons`, async () => {
    // A daemon from before access profiles advertises every route but theirs.
    setDaemonRoutes(SANDBOX_ROUTE_NAMES.filter((name) => !name.startsWith(`accessProfiles.`) && !name.startsWith(`services.`)));
    mount();
    await settle();
    expect(pageTabs()).toEqual([`People`, `Sign-in`, `Programs`, `Allowed`]);
    await openPart(`Programs`);
    expect(shown()).not.toContain(`New bot`);
    expect(shown()).not.toContain(`Runs as`);
});

// A shared access and a bot are named, never given an id or a purpose: a new one's id is folded from its name, a name
// already in the list is held back with the reason, and renaming one keeps the id every holder points at.
const fill = async (field: HTMLInputElement, value: string): Promise<void> => {
    field.value = value;
    field.dispatchEvent(new Event(`input`));
    await settle();
};
const formFields = (): HTMLInputElement[] => [...document.body.querySelectorAll<HTMLInputElement>(`form input:not([type=checkbox]):not([role=switch])`)];

it(`names a new profile, and derives its id from that name`, async () => {
    saveProfile.mockClear();
    mount();
    await openPart(`Shared access`);
    await waitFor(() => expect(shown()).toContain(`Engineering`));
    buttonLabelled(`New access`)?.click();
    await settle();
    expect(shown()).not.toContain(`Purpose`);
    const [name] = formFields();
    expect(name?.placeholder).toBe(`e.g. Interns`);

    await fill(name!, `engineering`);
    expect(shown()).toContain(`An access named engineering already exists.`);
    expect(buttonLabelled(`Save`)?.disabled).toBe(true);

    await fill(name!, `Księgowość`);
    buttonLabelled(`Save`)?.click();
    await waitFor(() => expect(saveProfile).toHaveBeenCalledWith(expect.objectContaining({ id: `ksiegowosc`, label: `Księgowość` })));
});

it(`keeps a profile's id when it is renamed, and drops the purpose it carried`, async () => {
    saveProfile.mockClear();
    mount();
    await openPart(`Shared access`);
    await waitFor(() => expect(shown()).toContain(`Engineering`));
    expect(shown()).not.toContain(`Build with the team`);
    buttonLabelled(`Edit`)?.click();
    await settle();
    await fill(formFields()[0]!, `Platform team`);
    buttonLabelled(`Save`)?.click();
    await waitFor(() => expect(saveProfile).toHaveBeenCalledTimes(1));
    expect(saveProfile.mock.calls[0]?.[0]).toMatchObject({ id: `engineering`, label: `Platform team` });
    expect(saveProfile.mock.calls[0]?.[0]).not.toHaveProperty(`brief`);
});

it(`names a new service, and derives the id automations run as from that name`, async () => {
    saveService.mockClear();
    // A service acts for a steward, the owner unless one is picked, so the roster names one.
    rpc.mockImplementation(async (procedure) => {
        const answer = quiet(procedure);
        return `members` in answer ? { ...answer, owner: `owner@example.com` } : answer;
    });
    mount();
    await openPart(`Bots`);
    await waitFor(() => expect(shown()).toContain(`Nightly review`));
    buttonLabelled(`New bot`)?.click();
    await settle();
    const [name] = formFields();
    await fill(name!, `Nightly review`);
    expect(shown()).toContain(`A bot named Nightly review already exists.`);
    await fill(name!, `Marketing bot`);
    buttonLabelled(`Save`)?.click();
    await waitFor(() => expect(saveService).toHaveBeenCalledWith(expect.objectContaining({ id: `marketing-bot`, label: `Marketing bot` })));
});

it(`shows profiles, their tier and service holders, then synchronizes changed holder tiers`, async () => {
    list.mockResolvedValue({ members: [{ email: `guest@example.com`, tier: `viewer` }] });
    setTier.mockResolvedValue({ members: [] });
    mount();
    await openPart(`Shared access`);
    await waitFor(() => expect(shown()).toContain(`Engineering`));
    expect(shown()).toContain(`the bot Nightly review`);
    expect(shown()).toContain(`Runs agents`);
    buttonLabelled(`Edit`)?.click();
    await settle();
    buttonLabelled(`Save`)?.click();
    await waitFor(() => expect(saveProfile).toHaveBeenCalledWith(expect.objectContaining({ id: `engineering`, label: `Engineering` })));
    await waitFor(() => expect(setTier).toHaveBeenCalledWith({ sandboxId: `s1`, email: `guest@example.com`, tier: `collaborator` }));
});

it(`shows a service deletion refusal with the named dependency`, async () => {
    mount();
    await openPart(`Bots`);
    await waitFor(() => expect(shown()).toContain(`Nightly review`));
    buttonLabelled(`Delete`)?.click();
    await waitFor(() => expect(shown()).toContain(`Used by nightly automation`));
});


it(`grants a named profile with its tier and hides editable inline answers`, async () => {
    // The profile picker's overlay measures its anchor and closes on one of no size, which is every element jsdom lays
    // out (components/pick/MultiPick.test.ts does the same); with sizes, a skeleton imprint then reads text lines, which jsdom's
    // Range lacks (design-system/await.test.ts stubs it the same way).
    const realRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function rect(): DOMRect {
        return { x: 0, y: 0, top: 0, left: 0, right: 320, bottom: 32, width: 320, height: 32, toJSON: () => ({}) };
    };
    Range.prototype.getClientRects = (): DOMRectList => Object.assign([], { item: () => null });
    try {
        withMember(`viewer`);
        mount();
        await settle();
        await openPerson(`guest@example.com`);
        await waitFor(() => expect(document.querySelector(`button[aria-label="Shared access"]`)).not.toBeNull());
        document.querySelector<HTMLButtonElement>(`button[aria-label="Shared access"]`)?.click();
        await settle();
        [...document.querySelectorAll<HTMLElement>(`[role=option]`)].find((option) => option.textContent?.includes(`Engineering`))?.click();
        await autosaved();
        expect(grantsSent()).toEqual([{ email: `guest@example.com`, tier: `collaborator`, profile: `engineering`, emailSignIn: false, manages: [] }]);
        // The profile's own answers are drawn held still inside the panel's fieldset, which stays open to its owner.
        expect([...(panel()?.querySelectorAll(`fieldset`) ?? [])].map((set) => set.disabled)).toEqual([false, true]);
    } finally {
        HTMLElement.prototype.getBoundingClientRect = realRect;
        Reflect.deleteProperty(Range.prototype, `getClientRects`);
    }
});

it(`does not re-grade a profile holder whose platform tier already agrees`, async () => {
    list.mockResolvedValue({ members: [{ email: `guest@example.com`, tier: `collaborator` }] });
    mount();
    await openPart(`Shared access`);
    await waitFor(() => expect(shown()).toContain(`Engineering`));
    buttonLabelled(`Edit`)?.click();
    await settle();
    buttonLabelled(`Save`)?.click();
    await waitFor(() => expect(document.querySelector(`main form`)).toBeNull());
    expect(setTier).not.toHaveBeenCalled();
});

/* RIGHTS: under custom access, the parts of the sandbox a person also runs, one at a time; Full access runs every one. */

// A switch row per part, sent as one list on the person's row and on the platform's record, which moves with them.
it(`hands out the parts of the sandbox one at a time under custom access`, async () => {
    withMember(`collaborator`);
    setTier.mockResolvedValue({ members: [accepted(`collaborator`)] });
    mount();
    await settle();
    await openPerson(`guest@example.com`);
    const rights = part(`Can also manage`);
    expect(rights?.textContent).toContain(`People and access`);
    expect(rights?.textContent).toContain(`Invite people and change their access, short of Full access`);
    expect(rights?.textContent).toContain(`Their own AI accounts`);
    [...(rights?.querySelectorAll<HTMLLabelElement>(`label`) ?? [])]
        .find((label) => label.textContent?.includes(`Secrets`))
        ?.parentElement?.querySelector<HTMLInputElement>(`input[role="switch"]`)
        ?.click();
    await autosaved();

    expect(grantsSent()).toEqual([
        { email: `guest@example.com`, tier: `collaborator`, emailSignIn: false, agents: `run`, credentials: `all`, aiAccounts: `all`, manages: [`secrets`] },
    ]);
    // The tier did not move, the rights did: the platform's record is brought along.
    expect(setTier).toHaveBeenCalledWith({ sandboxId: `s1`, email: `guest@example.com`, tier: `collaborator`, manages: [`secrets`] });
});

// Someone who only chats holds no rights at all; AI accounts of their own mean nothing while agents are off.
it(`offers rights only where the way of working can carry them`, async () => {
    withMember(`guest`, { agents: `chat`, areas: [`support`] });
    mount();
    await settle();
    await openPerson(`guest@example.com`);
    expect(part(`Can also manage`)).toBeUndefined();
    await tab(`Off`, part(`Agents`));
    expect(part(`Can also manage`)?.textContent).toContain(`Privacy shield`);
    expect(part(`Can also manage`)?.textContent).not.toContain(`Their own AI accounts`);
});

/* PEOPLE & ACCESS below Full access: changes anyone's access below Full access but their own, hands out only what it holds. */

const PEOPLE_HOLDER = { tier: `collaborator`, agents: `run`, edit: `none`, manages: [`people`] };
const asPeopleHolder = (): void => {
    role.value = `collaborator`;
    const records = [
        accepted(`collaborator`),
        { email: `max@example.com`, tier: `maintainer`, status: `accepted`, invitedAt: `2026-08-18T00:00:00.000Z` },
        { email: `owner@example.com`, tier: `collaborator`, manages: [`people`], status: `accepted`, invitedAt: `2026-08-18T00:00:00.000Z` },
    ];
    list.mockResolvedValue({ members: records });
    daemonMembers.mockReturnValue([
        { email: `guest@example.com`, tier: `collaborator` },
        { email: `max@example.com`, tier: `maintainer` },
        { email: `owner@example.com`, tier: `collaborator`, manages: [`people`] },
    ]);
    rpc.mockImplementation(async (procedure) => {
        if (procedure === `members.self`) {
            return PEOPLE_HOLDER;
        }
        return procedure === `members.list` || procedure === `members.grant` ? { members: daemonMembers() } : quiet(procedure);
    });
};

it(`lets someone given People & access invite and change access, short of Full access`, async () => {
    asPeopleHolder();
    mount();
    await waitFor(() => expect(shown()).toContain(`guest@example.com`));
    expect(pageTabs()).toEqual([`People`, `Shared access`, `Sign-in`]);
    expect(buttonLabelled(`Add person`)?.disabled).toBe(false);
    expect(shown()).not.toContain(`invites people and changes access`);

    await openPerson(`guest@example.com`);
    const full = [...(part(`Access`)?.querySelectorAll<HTMLButtonElement>(`[role=tab]`) ?? [])].find((button) => button.textContent?.trim() === `Full access`);
    expect(full?.getAttribute(`aria-disabled`)).toBe(`true`);
    expect(full?.getAttribute(`aria-label`)).toContain(`Only Full access grants this`);
    full?.click();
    await nextTick();
    expect(part(`Can also manage`)?.textContent).toContain(`People and access`);
    const switches = [...(part(`Can also manage`)?.querySelectorAll<HTMLInputElement>(`input[role="switch"]`) ?? [])].map((input) => input.disabled);
    // People & access is theirs to hand out; secrets, the privacy shield and AI accounts of their own are not.
    expect(switches).toEqual([false, true, true, true]);
    expect(shown()).toContain(`You can hand out only the parts you manage yourself.`);
    expect(buttonLabelled(`Remove`)?.disabled).toBe(false);
});

// Their own access and a Full access person's are drawn whole, held still, with whose they are to change.
it(`keeps a People & access holder's own panel and a Full access person's read-only`, async () => {
    asPeopleHolder();
    mount();
    await waitFor(() => expect(shown()).toContain(`max@example.com`));

    await openPerson(`max@example.com`);
    expect(panel()?.textContent).toContain(`Full access is changed by the owner or someone else with Full access.`);
    expect(panel()?.querySelector(`fieldset`)?.disabled).toBe(true);
    expect(buttonLabelled(`Remove`)).toBeUndefined();

    await openPerson(`owner@example.com`);
    expect(panel()?.textContent).toContain(`Your own access is changed by the owner or someone with Full access.`);
    expect(panel()?.querySelector(`fieldset`)?.disabled).toBe(true);
    expect(buttonLabelled(`Remove`)).toBeUndefined();
    await autosaved();
    expect(grantsSent()).toEqual([]);
});

/* SIMPLE | ADVANCED: one switch for the page, kept for the next visit. */

// The page's one switch, drawn by the page itself where no hub draws it beside the title.
const pageSwitch = (): HTMLElement | null => document.body.querySelector(`[data-detail-switch="page"]`);

// Simple keeps who sees which folders and whether they run agents; what their agents spend folds into one line, and a
// press on it opens Advanced where it is picked. Switching saves nothing: it is how the panel is drawn, not an answer.
it(`folds what a person's agents spend into a line in Simple, and opens Advanced from it`, async () => {
    withMember(`collaborator`);
    mount();
    await settle();
    await openPerson(`guest@example.com`);
    expect(panel()?.querySelector(`[data-detail-switch]`)).toBeNull();
    await tab(`Simple`);
    expect(part(`Folders`)).toBeDefined();
    expect(part(`Can edit by hand`)).toBeUndefined();
    expect(part(`Connections and secrets`)).toBeUndefined();
    expect(part(`Can also manage`)).toBeUndefined();
    expect(panel()?.textContent).toContain(`Every AI account`);

    buttonLabelled(`Every connection`)?.click();
    await settle();
    expect(part(`Connections and secrets`)).toBeDefined();
    expect(part(`Can edit by hand`)).toBeDefined();
    expect(pageSwitch()?.querySelector(`[aria-selected="true"]`)?.textContent?.trim()).toBe(`Advanced`);
    await autosaved();
    expect(grantsSent()).toEqual([]);
});

// Only the two editors have an Advanced side: the switch is offered on People and Shared access, not on a part drawn the
// same either way.
it(`offers the page's switch only on the parts it changes`, async () => {
    mount();
    await settle();
    expect(pageSwitch()).not.toBeNull();
    await openPart(`Bots`);
    expect(pageSwitch()).toBeNull();
    await openPart(`Sign-in`);
    expect(pageSwitch()).toBeNull();
    await openPart(`Shared access`);
    expect(pageSwitch()).not.toBeNull();
});

// A request for AI accounts is reviewed on the person's AI accounts, which only Advanced draws: an address naming that
// card opens the page Advanced for the visit, and leaves Simple stored for the next one.
it(`opens Advanced for the visit when the address names a card only Advanced draws`, async () => {
    withMember(`collaborator`);
    mount();
    await settle();
    await tab(`Simple`);
    app?.unmount();
    document.body.innerHTML = ``;

    await mountAt(`/?open=guest%40example.com#setting-access-person-ai-accounts`);
    await openPerson(`guest@example.com`);
    expect(panel()?.querySelector(`[data-setting="access-person-ai-accounts"]`)).not.toBeNull();
    expect(panel()?.querySelector(`[data-setting="access-person-edit"]`)).not.toBeNull();
    app?.unmount();
    document.body.innerHTML = ``;

    mount();
    await settle();
    await openPerson(`guest@example.com`);
    expect(part(`Can edit by hand`)).toBeUndefined();
    await tab(`Advanced`);
    expect(panel()?.querySelector(`[data-setting="access-person-edit"]`)).not.toBeNull();
});
