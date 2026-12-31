// Access as its reader works it: what an invite and a change of somebody's access send to the daemon and the platform,
// what is held back or refused, and which parts each tier is drawn. How answers make a grant is accessGrant.test.ts.
import "@intentic/testing/dom";
import type { SandboxSummary } from "@intentic/api-contract";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { SANDBOX_ROUTE_NAMES } from "@intentic/sandbox-contract";
import type { JsonObject } from "@intentic/sandbox-contract/protocol/tool-schemas/json";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import type { StandingGrant } from "@intentic/sandbox-contract/schemas/standing-grants";
import { waitFor } from "@intentic/testing/bun";
import { remember } from "@intentic/ui";
import { storeJson } from "@intentic/ui/storage";
import { IconStub } from "@intentic/ui/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, computed, createApp, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { namedSandboxRpc } from "../../../testing/sandboxRpcFake";
import { sandboxSummary } from "../../../testing/sandboxSummary";

// What the daemon answers a call the test at hand is not about.
const QUIET: Record<string, unknown> = {
    "passkeys.list": { passkeys: [], required: false },
    "controlTokens.list": { tokens: [] },
    "peers.runners": { runners: [] },
    "accessProfiles.list": {
        profiles: [{ id: `engineering`, label: `Engineering`, brief: `Build with the team`, origin: `sandbox`, agents: `run` }],
    },
    "services.list": { services: [] },
    "automations.list": { automations: [] },
    "workflows.list": { workflows: [] },
    "ci.runs": { repos: [], runs: [] },
    "system.devices": { devices: [] },
    "system.screenBrowserAccess": { opened: false, paused: false, sites: [] },
    "capabilities.list": { capabilities: [], recommendations: [] },
    "secrets.inventory": { entries: [] },
    "extensions.list": { extensions: [], invalid: [], pending: [], updateDefaults: { updates: `notify`, advisories: `auto-disable` } },
    "org.policy": { bound: false },
    "workspace.tree": { root: WORKSPACE_ROOT, hidden: 0, barren: [], tree: [{ name: `support`, path: `support`, type: `dir` }] },
    "ports.previewGuard": { scope: `off` },
};
const quiet = async (procedure: string): Promise<unknown> => QUIET[procedure] ?? { members: [] };
const rpc = jest.fn(async (procedure: string, _input?: unknown): Promise<unknown> => quiet(procedure));
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: namedSandboxRpc((procedure, input) => rpc(procedure, input)) }));

const invite = { create: jest.fn(), list: jest.fn(), setTier: jest.fn(), resend: jest.fn(), revoke: jest.fn() };
jest.doMock(`../../../lib/useApi`, () => ({ apiClient: { invite } }));
jest.doMock(`../../../client/auth/useAuth`, () => ({ useAuth: () => ({ user: ref({ email: `owner@example.com` }) }) }));
const role = ref<MemberTier>(`owner`);
const sandboxes = ref<SandboxSummary[]>([]);
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({
        sandboxes,
        active: computed(() => ({ name: `radarsu-mig`, tier: role.value })),
        activeSandboxId: ref(`s1`),
        daemonUrl: ref(`https://sandbox-abc.example.test`),
        reachable: ref(true),
    }),
}));
// Which folders hand a role over is read off where it starts.
const roles = ref([{ id: `support`, label: `Support`, capabilities: [], workspace: { startIn: `support` } }]);
jest.doMock(`../../../models/sandbox/roles/useRoles`, () => ({ useRoles: () => ({ roles, connected: ref([]), isConnected: () => false }) }));
jest.doMock(`../../../workbench/presence/usePresence`, () => ({ presenceOthers: [], presenceActivity: () => `` }));
jest.doMock(`../../../client/session/sandboxSession`, () => ({ useSandboxSession: () => ({ sessionExpiresAt: ref(undefined) }) }));
const ownerWide = ref<readonly StandingGrant[]>([]);
const stacks = ref<readonly StandingGrant[]>([]);
const takeBackGrant = jest.fn(async (_grant: unknown): Promise<void> => undefined);
jest.doMock(`./useStandingGrants`, () => ({
    useStandingGrants: () => ({
        conversations: ref([]),
        ownerWide,
        stacks,
        unreadable: ref([]),
        error: ref(undefined),
        loaded: ref({ state: `ready`, data: undefined, refreshing: false, refreshError: undefined }),
        revoke: { mutateAsync: takeBackGrant },
    }),
}));
jest.doMock(`../ai-literacy/AiLiteracySettings.vue`, () => ({ default: { render: () => null } }));

// Simple folds most of the pickers away.
storeJson(`intentic:agent-tools-detail`, { "page:access": `advanced` });

const { default: SandboxAccess } = await import("./SandboxAccess.vue");
// The parts the tests open, loaded ahead: compiling a lazy part's .vue outlasts settle()'s ticks.
await Promise.all([import("./parts/AccessPeople.vue"), import("./parts/AccessWaysIn.vue")]);
const { assistantLivesIn, leaveAssistantUnsaid } = await import("../../../models/home/assistantSandbox");
const { assistantMoving } = await import("../../../models/home/assistantQuestion");
const { setDaemonRoutes } = await import("../../../client/sandbox/useDaemonRoutes");
const { forgetOperations } = await import("../../../workbench/operations/operations");
const { flushAutosave, forgetAutosaves } = await import("../../../workbench/autosave/autosave");
const { queryClient } = await import("../../../lib/queryPersistence");
const { SANDBOX_MEMBERS } = await import("../../../lib/queryKeys");
const { providerAccounts } = await import("../../../models/providers/providerAccounts");
const { accessWantHash } = await import("../../../models/sandbox/sandboxNav");
queryClient.setDefaultOptions({ queries: { ...queryClient.getDefaultOptions().queries, retry: false } });

let app: App | undefined;
// `open` as the hub hands down the person an address names, beside the address itself.
const mount = async (address = `/`, open?: string): Promise<void> => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(SandboxAccess, { open }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    app.use(VueQueryPlugin, { queryClient });
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] });
    await router.push(address);
    app.use(router);
    app.mount(el);
    await settle();
};
const unmount = (): void => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
};
// Both rosters land on their own promise, and a write's answer a task after it.
const settle = async (): Promise<void> => {
    for (let tick = 0; tick < 5; tick += 1) {
        await nextTick();
    }
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
};
// Sends whatever the panel still holds back after the last change, for a test about what is NOT sent.
const pastAutosave = async (): Promise<void> => {
    void flushAutosave();
    await settle();
};

const shown = (): string => document.body.textContent ?? ``;
const labelled = <E extends HTMLElement>(selector: string, label: string, within: ParentNode = document.body): E | undefined =>
    [...within.querySelectorAll<E>(selector)].find((element) => element.textContent?.trim() === label);
const buttonLabelled = (label: string): HTMLButtonElement | undefined => labelled(`button`, label);
const type = async (field: HTMLInputElement | null | undefined, value: string): Promise<void> => {
    if (field === null || field === undefined) {
        throw new Error(`no field to type ${value} into`);
    }
    field.value = value;
    field.dispatchEvent(new Event(`input`));
    await settle();
};
const addPerson = async (address: string): Promise<void> => {
    buttonLabelled(`Add person`)?.click();
    await settle();
    const field = document.body.querySelector<HTMLInputElement>(`input[type=email]`);
    await type(field, address);
    field?.closest(`form`)?.dispatchEvent(new Event(`submit`));
    await settle();
};
const openPerson = async (address: string): Promise<void> => {
    [...document.body.querySelectorAll<HTMLButtonElement>(`[role=group] button`)].find((tile) => tile.textContent?.includes(address))?.click();
    await settle();
};
const panel = (): HTMLElement | null => document.body.querySelector(`section[aria-label]`);
// What an access reaches is a row per kind of thing, each opening on its picker.
const openRow = async (facet: string): Promise<HTMLElement> => {
    const row = panel()?.querySelector<HTMLElement>(`[data-facet="${facet}"]`);
    if (row === null || row === undefined) {
        throw new Error(`no ${facet} row in the panel`);
    }
    if (row.querySelector(`fieldset`) === null) {
        row.querySelector(`button`)?.click();
        await settle();
    }
    return row;
};
// A part of the panel by the header over it.
const part = (label: string): HTMLElement => {
    const found = [...(panel()?.querySelectorAll<HTMLElement>(`section, div`) ?? [])].find(
        (block) => block.firstElementChild?.textContent?.trim() === label,
    );
    if (found === undefined) {
        throw new Error(`no ${label} in the panel`);
    }
    return found;
};
const PAGE_TABS = `[role=tablist][aria-label="Part of Access"] [role=tab]`;
// A count on a tab rides after its name.
const pageTabs = (): string[] =>
    [...document.body.querySelectorAll(PAGE_TABS)].map((button) => (button.textContent ?? ``).replace(/\d+$/u, ``).trim());
const openPart = async (label: string): Promise<void> => {
    [...document.body.querySelectorAll<HTMLButtonElement>(PAGE_TABS)].find((button) => button.textContent?.trim().startsWith(label))?.click();
    await settle();
};
const choose = async (label: string, within?: HTMLElement): Promise<void> => {
    labelled<HTMLButtonElement>(`[role=tab]`, label, within)?.click();
    await settle();
};
const switchIn = (block: ParentNode | null, row: string): HTMLInputElement | null | undefined =>
    [...(block?.querySelectorAll(`label`) ?? [])]
        .find((label) => label.textContent?.includes(row))
        ?.parentElement?.querySelector(`input[role="switch"]`);
// The panel's last switch: whether intentic's word for the address signs them in.
const toggleEmailSignIn = (): void => [...(panel()?.querySelectorAll<HTMLInputElement>(`input[role="switch"]`) ?? [])].at(-1)?.click();

// As they go over the wire: plain, with nothing in them that is not set.
const grantsSent = (): unknown[] =>
    rpc.mock.calls.filter(([procedure]) => procedure === `members.grant`).map(([, grant]) => JSON.parse(JSON.stringify(grant)));
const guest = (tier: string, over: object = {}) => ({
    email: `guest@example.com`,
    tier,
    status: `accepted`,
    invitedAt: `2026-08-18T00:00:00.000Z`,
    ...over,
});
let daemonRows: unknown[] = [];
const answerRoster = async (procedure: string): Promise<unknown> =>
    procedure === `members.list` || procedure === `members.grant` ? { members: daemonRows } : quiet(procedure);
// A member the platform and the daemon both know, their panel open.
const openMember = async (tier: string, row: object = {}, record: object = {}): Promise<void> => {
    invite.list.mockResolvedValue({ members: [guest(tier, record)] });
    daemonRows = [{ email: `guest@example.com`, tier, ...row }];
    rpc.mockImplementation(answerRoster);
    await mount();
    await openPerson(`guest@example.com`);
};
// The whole grant of someone below Full access that nobody narrowed.
const OPEN_GRANT = {
    email: `guest@example.com`,
    tier: `collaborator`,
    emailSignIn: false,
    agents: `run`,
    credentials: `all`,
    aiAccounts: `all`,
    tools: `all`,
    manages: [],
};

beforeEach(() => {
    // The forms a case leaves half filled are kept, as a reader's are.
    remember(`access.person`, `draft`, undefined);
    remember(`access.shared`, `draft`, undefined);
    rpc.mockReset();
    rpc.mockImplementation(quiet);
    for (const call of Object.values(invite)) {
        call.mockReset();
        call.mockResolvedValue({ members: [] });
    }
});
afterEach(() => {
    unmount();
    queryClient.clear();
    role.value = `owner`;
    setDaemonRoutes(undefined);
    ownerWide.value = [];
    stacks.value = [];
    forgetOperations();
    forgetAutosaves();
});

describe(`an invite`, () => {
    it(`says which of its two writes failed, and records nothing at the platform for a grant the sandbox refused`, async () => {
        rpc.mockRejectedValue(new Error(`Request failed (500).`));
        await mount();
        await addPerson(`guest@example.com`);
        expect(shown()).toContain(`Couldn't grant access on the sandbox`);
        expect(invite.create).not.toHaveBeenCalled();
        unmount();

        rpc.mockImplementation(quiet);
        invite.create.mockRejectedValue(new Error(`Internal server error`));
        await mount();
        await addPerson(`guest@example.com`);
        expect(shown()).toContain(`recording the invite failed`);
    });

    // The link is the invite when mail did not carry it, and it can be read nowhere else.
    it(`starts a person read-only, and keeps the link the email did not carry across the tab closing`, async () => {
        invite.create.mockResolvedValue({
            members: [guest(`viewer`, { status: `pending` })],
            link: `https://localhost:47145/invite/tok`,
            delivery: `local-link`,
        });
        await mount();
        await addPerson(`guest@example.com`);
        expect(grantsSent()).toEqual([
            { ...OPEN_GRANT, tier: `viewer`, emailSignIn: true, agents: `off`, credentials: { capabilities: [], secrets: [] } },
        ]);
        expect(invite.create).toHaveBeenCalledWith({ sandboxId: `s1`, email: `guest@example.com`, tier: `viewer`, manages: [] });

        unmount();
        await mount();
        expect(shown()).toContain(`https://localhost:47145/invite/tok`);
    });
});

// Whoever is let in could use what the owner's assistant reaches in their other sandboxes.
describe(`where the owner's assistant lives`, () => {
    const warning = (): HTMLElement | null => document.body.querySelector(`[data-access-assistant]`);
    afterEach(() => {
        sandboxes.value = [];
        leaveAssistantUnsaid();
    });

    it(`says so as somebody is let in, and moves it on a press`, async () => {
        sandboxes.value = [sandboxSummary({ id: `s1`, daemonUrl: `https://s1.example.test`, lastSeenAt: `2026-12-27T00:00:00.000Z` })];
        await mount();
        buttonLabelled(`Add person`)?.click();
        await settle();
        expect(warning()).toBeNull();
        assistantLivesIn(`s1`);
        await settle();
        expect(warning()?.textContent).toContain(`Your assistant lives here`);
        buttonLabelled(`Move your assistant`)?.click();
        await settle();
        expect(assistantMoving.value).toBe(true);
    });
});

describe(`taking somebody's access away`, () => {
    const remove = async (answer: object): Promise<void> => {
        await openMember(`maintainer`);
        invite.revoke.mockResolvedValue({ members: [] });
        rpc.mockImplementation(async (procedure: string) => (procedure === `members.revoke` ? { members: [], ...answer } : answerRoster(procedure)));
        buttonLabelled(`Remove`)?.click();
        await settle();
        buttonLabelled(`Remove access`)?.click();
        await settle();
        expect(invite.revoke).toHaveBeenCalledWith({ sandboxId: `s1`, email: `guest@example.com` });
    };

    it(`says what ended with it, and first which computers still let in may be theirs`, async () => {
        await remove({ ended: { unnamed: [`old-laptop`], computers: [`guest-pc`], stopped: [`c1`, `c2`] } });
        expect(shown()).toContain(`may be theirs: old-laptop`);
        expect(shown()).toContain(`Disconnected: guest-pc. Stopped 2 chats`);
    });

    it(`says nothing where nothing did, as a sandbox from before it answers`, async () => {
        await remove({});
        expect(shown()).not.toContain(`Disconnected`);
        expect(shown()).not.toContain(`may be theirs`);
    });
});

// What was typed into a form of this page went when its writer left it with Back (2026-12-26).
describe(`a form left half filled`, () => {
    const addressField = (): HTMLInputElement | null => document.body.querySelector(`input[type=email]`);

    it(`is there again with its words, shut or not, until they are taken out`, async () => {
        await mount();
        buttonLabelled(`Add person`)?.click();
        await settle();
        await type(addressField(), `guest@exam`);
        unmount();

        await mount();
        expect(addressField()?.value).toBe(`guest@exam`);
        addressField()?.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Escape` }));
        await settle();
        expect(addressField()).toBeNull();
        buttonLabelled(`Add person`)?.click();
        await settle();
        expect(addressField()?.value).toBe(`guest@exam`);

        await type(addressField(), ``);
        addressField()?.dispatchEvent(new Event(`blur`));
        unmount();
        await mount();
        expect(addressField()).toBeNull();
    });

    it(`is not opened again by a visit that typed nothing`, async () => {
        await mount();
        unmount();
        await mount();
        expect(addressField()).toBeNull();
    });
});

describe(`a person's panel`, () => {
    it(`holds a move to chatting until its folders reach a role, then sends it whole to both sides`, async () => {
        invite.setTier.mockResolvedValue({ members: [guest(`guest`)] });
        await openMember(`collaborator`);
        await choose(`Chat with roles`);
        await pastAutosave();
        expect(shown()).toContain(`Not saved`);
        expect(grantsSent()).toEqual([]);

        // The tree's overlay points at the field and closes on one of no size, which is every element jsdom lays out.
        const folders = panel()?.querySelector<HTMLElement>(`[role="group"][aria-label="Folders"]`);
        folders!.getBoundingClientRect = () => new DOMRect(0, 0, 320, 32);
        [...folders!.querySelectorAll(`button`)].at(-1)?.click();
        await settle();
        buttonLabelled(`support`)?.click();
        await waitFor(() => expect(invite.setTier).toHaveBeenCalledWith({ sandboxId: `s1`, email: `guest@example.com`, tier: `guest`, manages: [] }));
        expect(grantsSent()).toEqual([{ ...OPEN_GRANT, tier: `guest`, agents: `chat`, assistants: `all`, areas: [`support/`] }]);
    });

    it(`narrows the AI accounts, hands out a right, and keeps the accounts under Full access`, async () => {
        providerAccounts.value = {
            ...providerAccounts.value,
            claude: [
                { id: `home`, label: `Home`, connectedAt: 0 },
                { id: `work`, label: `Work`, connectedAt: 1 },
            ],
        };
        invite.setTier.mockResolvedValue({ members: [guest(`collaborator`)] });
        try {
            await openMember(`collaborator`);
            const accounts = await openRow(`ai`);
            await choose(`Only these`, accounts);
            [...accounts.querySelectorAll(`label`)]
                .find((row) => row.textContent?.includes(`Work`))
                ?.querySelector(`input`)
                ?.click();
            switchIn(part(`Can also manage`), `Secrets`)?.click();
            // The tier did not move but the rights did, so the platform's record is brought along.
            await waitFor(() =>
                expect(invite.setTier).toHaveBeenCalledWith({
                    sandboxId: `s1`,
                    email: `guest@example.com`,
                    tier: `collaborator`,
                    manages: [`secrets`],
                }),
            );
            expect(grantsSent().at(-1)).toEqual({ ...OPEN_GRANT, aiAccounts: [`claude:work`], manages: [`secrets`] });

            await choose(`Full access`);
            await waitFor(() => expect(invite.setTier).toHaveBeenLastCalledWith({ sandboxId: `s1`, email: `guest@example.com`, tier: `maintainer` }));
            expect(grantsSent().at(-1)).toEqual({
                email: `guest@example.com`,
                tier: `maintainer`,
                emailSignIn: false,
                credentials: `all`,
                aiAccounts: [`claude:work`],
            });
        } finally {
            providerAccounts.value = { ...providerAccounts.value, claude: [] };
        }
    });

    // The mark a link lands on is on the picker itself, which is there only once its row is open.
    it.each([
        [`one kept to some of it`, `collaborator`],
        [`one with Full access`, `maintainer`],
    ])(`opens the AI accounts where the Review of what somebody asked for lands, %s`, async (_, tier) => {
        invite.list.mockResolvedValue({ members: [guest(tier)] });
        daemonRows = [{ email: `guest@example.com`, tier }];
        rpc.mockImplementation(answerRoster);
        const hash = accessWantHash(`aiAccounts`);
        await mount(`/${hash}`, `guest@example.com`);
        const id = hash.replace(`#setting-`, ``);
        await waitFor(() => expect(document.body.querySelectorAll(`[data-facet="ai"] [data-setting="${id}"]`)).toHaveLength(1));
    });

    // Roster writes run one at a time under one ledger key, which turns a second away; a save waits for the write ahead.
    it(`saves a change made while a resend is on its way once the resend ends, and says Saving until then`, async () => {
        let resent: (answer: unknown) => void = () => undefined;
        invite.resend.mockImplementation(() => new Promise((resolve) => (resent = resolve)));
        await openMember(`collaborator`, {}, { status: `pending` });
        await choose(`Off`, part(`Agents`));
        buttonLabelled(`Resend`)?.click();
        await pastAutosave();
        expect(invite.resend).toHaveBeenCalledTimes(1);
        expect(grantsSent()).toEqual([]);
        expect(shown()).toContain(`Saving`);

        resent({ members: [guest(`collaborator`, { status: `pending` })], link: `https://localhost:47145/invite/tok`, delivery: `sent` });
        invite.setTier.mockResolvedValue({ members: [guest(`viewer`)] });
        await waitFor(() => expect(grantsSent()).toMatchObject([{ email: `guest@example.com`, agents: `off` }]));
        await waitFor(() => expect(shown()).toContain(`Saved`));
    });

    // A grant replaces the member's whole row, so one sent while the roster is unread would drop what the row holds.
    it(`opens nobody while it cannot read what each person may do`, async () => {
        invite.list.mockResolvedValue({ members: [guest(`collaborator`)] });
        rpc.mockImplementation(async (procedure) => {
            if (procedure === `members.list`) {
                throw new Error(`Request failed (503).`);
            }
            return quiet(procedure);
        });
        await mount();
        await openPerson(`guest@example.com`);
        expect(shown()).toContain(`Couldn't read what each person may do`);
        expect(panel()).toBeNull();
    });

    // The panel once sent the row as it was when opened, taking back what another manager changed meanwhile.
    it(`keeps what another manager changed meanwhile when this panel's own change saves, and sends nothing for theirs`, async () => {
        await openMember(`collaborator`, { areas: [`support/`] });
        const narrowed = { capabilities: [`github`], secrets: [] };
        daemonRows = [{ email: `guest@example.com`, tier: `collaborator`, areas: [`support/`], credentials: narrowed }];
        await queryClient.refetchQueries({ queryKey: SANDBOX_MEMBERS.every });
        await pastAutosave();
        expect(grantsSent()).toEqual([]);

        toggleEmailSignIn();
        await waitFor(() => expect(grantsSent()).toEqual([{ ...OPEN_GRANT, emailSignIn: true, areas: [`support/`], credentials: narrowed }]));
        expect(invite.setTier).not.toHaveBeenCalled();
    });

    // A grant names the revision of the row its draft stands on; the daemon refuses one made from a row since replaced
    // with the row as it now stands.
    const refusingOnceAsStale = (current: JsonObject): void => {
        let refused = false;
        rpc.mockImplementation(async (procedure, grant) => {
            if (procedure === `members.grant`) {
                if (!refused) {
                    refused = true;
                    throw new SandboxHttpError(409, `their access changed since it was read`, {}, { reason: `stale`, current });
                }
                // As the daemon stores a row: every AI account and every credential as no list at all.
                daemonRows = [Object.fromEntries(Object.entries({ ...(grant as object), revision: `r3` }).filter(([, value]) => value !== `all`))];
            }
            return answerRoster(procedure);
        });
    };

    it(`moves a grant refused as stale onto the row as stored and sends it once more`, async () => {
        const narrowed = { capabilities: [`github`], secrets: [] };
        await openMember(`collaborator`, { areas: [`support/`], revision: `r1` });
        refusingOnceAsStale({ email: `guest@example.com`, tier: `collaborator`, areas: [`support/`], credentials: narrowed, revision: `r2` });
        toggleEmailSignIn();
        const mine = { ...OPEN_GRANT, emailSignIn: true, areas: [`support/`] };
        await waitFor(() =>
            expect(grantsSent()).toEqual([
                { ...mine, revision: `r1` },
                { ...mine, credentials: narrowed, revision: `r2` },
            ]),
        );
        expect(shown()).not.toContain(`changed elsewhere`);

        await settle();
        toggleEmailSignIn();
        await waitFor(() => expect(grantsSent()[2]).toMatchObject({ emailSignIn: false, credentials: narrowed, revision: `r3` }));
    });

    it(`keeps this reader's answer where both changed the same one, and says which`, async () => {
        invite.setTier.mockResolvedValue({ members: [guest(`viewer`)] });
        await openMember(`collaborator`, { revision: `r1` });
        refusingOnceAsStale({ email: `guest@example.com`, tier: `collaborator`, agents: `home`, revision: `r2` });
        await choose(`Off`, part(`Agents`));
        await waitFor(() => expect(grantsSent()[1]).toMatchObject({ agents: `off`, revision: `r2` }));
        await waitFor(() => expect(panel()?.textContent).toContain(`Also changed elsewhere: Agents. Your version was saved.`));
    });
});

describe(`who may do what`, () => {
    const PARTS = [`People`, `Shared access`, `Ways in`, `Allowed`];
    it.each<[string, MemberTier, readonly string[]]>([
        [`a member below Full access`, `writer`, [`People`, `Ways in`]],
        [`Full access`, `maintainer`, PARTS],
        [`the owner`, `owner`, PARTS],
    ])(`draws %s only the parts their tier runs`, async (_who, tier, parts) => {
        role.value = tier;
        await mount();
        expect(pageTabs()).toEqual([...parts]);
        await openPart(`Ways in`);
        expect(shown().includes(`Signed-in browsers`)).toBe(tier !== `writer`);
    });

    it(`leaves shared access out on a daemon from before them`, async () => {
        setDaemonRoutes(SANDBOX_ROUTE_NAMES.filter((name) => !name.startsWith(`accessProfiles.`)));
        await mount();
        expect(pageTabs()).toEqual([`People`, `Ways in`, `Allowed`]);
    });

    it(`lets a People & access holder change someone short of Full access, and holds their own panel and a Full access person's still`, async () => {
        role.value = `collaborator`;
        const people = [
            { email: `guest@example.com`, tier: `collaborator` },
            { email: `max@example.com`, tier: `maintainer` },
            { email: `owner@example.com`, tier: `collaborator`, manages: [`people`] },
        ];
        invite.list.mockResolvedValue({ members: people.map((person) => ({ ...guest(person.tier), ...person })) });
        daemonRows = people;
        rpc.mockImplementation(async (procedure) =>
            procedure === `members.self` ? { tier: `collaborator`, agents: `run`, edit: `none`, manages: [`people`] } : answerRoster(procedure),
        );
        await mount();
        expect(pageTabs()).toEqual([`People`, `Shared access`, `Ways in`]);

        await openPerson(`guest@example.com`);
        expect(labelled(`[role=tab]`, `Full access`, part(`Access`))?.getAttribute(`aria-disabled`)).toBe(`true`);
        const rights = [...part(`Can also manage`).querySelectorAll<HTMLInputElement>(`input[role="switch"]`)];
        expect(rights.map((right) => right.disabled)).toEqual([false, true, true, true]);
        expect(buttonLabelled(`Remove`)?.disabled).toBe(false);

        for (const held of [`max@example.com`, `owner@example.com`]) {
            await openPerson(held);
            expect(panel()?.querySelector(`fieldset`)?.disabled).toBe(true);
            expect(buttonLabelled(`Remove`)).toBeUndefined();
        }
    });
});

it(`signs every browser out only on the confirming click`, async () => {
    const signedOut = (): boolean => rpc.mock.calls.some(([procedure]) => procedure === `signIn.revokeSessions`);
    await mount();
    await openPart(`Ways in`);
    buttonLabelled(`Sign them out`)?.click();
    await settle();
    expect(signedOut()).toBe(false);
    // Two buttons share this label once armed; the confirm's is last.
    [...document.body.querySelectorAll(`button`)].findLast((button) => button.textContent?.trim() === `Sign them out`)?.click();
    await settle();
    expect(signedOut()).toBe(true);
});

it(`mints a read token that expires, and shows it once`, async () => {
    rpc.mockImplementation(async (procedure) => (procedure === `controlTokens.mint` ? { id: `ct-1`, token: `ict_shown-once` } : quiet(procedure)));
    await mount();
    await openPart(`Ways in`);
    await waitFor(() => expect(buttonLabelled(`New token`)).not.toBeUndefined());
    buttonLabelled(`New token`)?.click();
    await settle();
    buttonLabelled(`Mint token`)?.click();
    await waitFor(() => expect(shown()).toContain(`ict_shown-once`));
    const minted = rpc.mock.calls.find(([procedure]) => procedure === `controlTokens.mint`)?.[1] as { scope: string; expiresAt?: number };
    expect(minted.scope).toBe(`read`);
    expect(minted.expiresAt).toBeGreaterThan(Date.now());
});

it(`takes each owner-wide yes back by its own name`, async () => {
    ownerWide.value = [
        { id: `x1`, kind: `extension`, what: `acme.toolbox`, covers: [`runs a backend bundle inside the daemon's extension host`], at: 3 },
        { id: `p1`, kind: `command-policy`, what: `Deleting build directories under /work is fine.`, at: 2, by: `ada@acme.dev` },
        { id: `h1`, kind: `hook-set`, what: `a`.repeat(64), covers: [`PreToolUse (Bash): ./guard.sh`], at: 1 },
    ];
    stacks.value = [
        { id: `s1`, kind: `stack`, repo: `shop`, stack: `web`, device: `rog`, covers: [`DB_URL`], by: `ada@acme.dev`, at: 0 },
    ];
    await mount();
    await openPart(`Allowed`);
    await waitFor(() => expect(shown()).toContain(`web on rog`));

    // A closed row says what the grant reaches, not every name it holds. The exact inventories are one press away.
    expect(shown()).toContain(`acme.toolbox`);
    expect(shown()).toContain(`1 permission`);
    expect(shown()).not.toContain(`runs a backend bundle inside the daemon's extension host`);
    expect(shown()).toContain(`1 secret`);
    expect(shown()).not.toContain(`DB_URL`);
    expect(shown()).toContain(`Claude Code hooks`);
    expect(shown()).toContain(`1 hook`);
    expect(shown()).not.toContain(`./guard.sh`);

    const toggle = (name: string): HTMLButtonElement | undefined =>
        [...document.body.querySelectorAll<HTMLButtonElement>(`button[aria-expanded]`)].find((button) => button.textContent?.includes(name));
    toggle(`acme.toolbox`)?.click();
    await settle();
    expect(shown()).toContain(`runs a backend bundle inside the daemon's extension host`);
    toggle(`Claude Code hooks`)?.click();
    await settle();
    expect(shown()).not.toContain(`runs a backend bundle inside the daemon's extension host`);
    expect(shown()).toContain(`./guard.sh`);
    toggle(`web on rog`)?.click();
    await settle();
    expect(shown()).not.toContain(`./guard.sh`);
    expect(shown()).toContain(`Allowed secrets`);
    expect(shown()).toContain(`DB_URL`);

    for (const button of [...document.body.querySelectorAll(`button`)].filter((each) => each.textContent?.trim() === `Revoke`)) {
        button.click();
        await settle();
    }
    expect(takeBackGrant.mock.calls.map(([grant]) => grant)).toEqual([...ownerWide.value, ...stacks.value]);
});

// Kept as it was half changed, one opened days later still held the rights it had then, and Save gave back what had been
// taken since (2026-12-26). A new one holds nobody's rights yet, so its words are kept.
it(`keeps the words of a new shared access, and never a copy of one that exists`, async () => {
    const nameField = (): HTMLInputElement | null => document.body.querySelector(`form input[required]`);
    await mount();
    await openPart(`Shared access`);
    buttonLabelled(`Edit`)?.click();
    await settle();
    await type(nameField(), `Engineering and support`);
    unmount();

    await mount();
    await openPart(`Shared access`);
    expect(nameField()).toBeNull();
    buttonLabelled(`New access`)?.click();
    await settle();
    expect(nameField()?.value).toBe(``);
    await type(nameField(), `Contractors`);
    unmount();

    await mount();
    await openPart(`Shared access`);
    expect(nameField()?.value).toBe(`Contractors`);
    // Another opened over it leaves the new one's words for its own button.
    buttonLabelled(`Edit`)?.click();
    await settle();
    expect(nameField()?.value).toBe(`Engineering`);
    buttonLabelled(`Cancel`)?.click();
    await settle();
    expect(nameField()).toBeNull();
    buttonLabelled(`New access`)?.click();
    await settle();
    expect(nameField()?.value).toBe(`Contractors`);
});

// Every holder points at a shared access by id, and the platform's record of each holder's tier moves with it.
it(`keeps a shared access's id when it is renamed, and re-grades only a holder whose tier moved`, async () => {
    const holders = [
        { email: `guest@example.com`, tier: `collaborator` },
        { email: `same@example.com`, tier: `collaborator` },
    ];
    invite.list.mockResolvedValue({ members: [guest(`viewer`), guest(`collaborator`, { email: `same@example.com` })] });
    rpc.mockImplementation(async (procedure) => (procedure === `accessProfiles.save` ? { ok: true, holders } : quiet(procedure)));
    await mount();
    await openPart(`Shared access`);
    await waitFor(() => expect(buttonLabelled(`Edit`)).not.toBeUndefined());
    buttonLabelled(`Edit`)?.click();
    await settle();
    await type(document.body.querySelector<HTMLInputElement>(`form input:not([type=checkbox]):not([role=switch])`), `Platform team`);
    buttonLabelled(`Save`)?.click();
    await waitFor(() => expect(invite.setTier).toHaveBeenCalledTimes(1));
    expect(rpc.mock.calls.find(([procedure]) => procedure === `accessProfiles.save`)?.[1]).toMatchObject({
        id: `engineering`,
        label: `Platform team`,
    });
    expect(invite.setTier.mock.calls).toEqual([[{ sandboxId: `s1`, email: `guest@example.com`, tier: `collaborator` }]]);
});
