// A role's reach: the one control over which access holds it, the rows that change it, and every way it is only read.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { AccessProfile, AccessProfileEntry } from "@intentic/sandbox-contract/schemas/access-profiles";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, computed, createApp, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { setDaemonRoutes } from "../../../../client/sandbox/useDaemonRoutes";
import { type DetailLevel, PAGE_DETAIL } from "../../../../parts/sandbox/detailLevel";

const profiles = ref<AccessProfileEntry[]>([]);
const available = ref(true);
const refused = ref<string | undefined>();
// The daemon's upsert: an access saved is there, new or not.
interface Change {
    readonly next: AccessProfile;
    readonly from?: AccessProfileEntry | undefined;
}
const upsert = async ({ next }: Change): Promise<unknown> => {
    const held = profiles.value.find((entry) => entry.id === next.id);
    profiles.value = [...profiles.value.filter((entry) => entry.id !== next.id), { ...next, origin: held?.origin ?? `sandbox`, holders: held?.holders }];
    return { ok: true, holders: [] };
};
const save = jest.fn<(change: Change) => Promise<unknown>>();
// As it goes over the wire: plain, with nothing in it that is not set.
const written = (): AccessProfile[] => save.mock.calls.map(([{ next }]) => JSON.parse(JSON.stringify(next)));
// The daemon's one write of which access holds a role: that one and no other of the sandbox's own.
interface Held {
    readonly role: string;
    readonly profile: string | undefined;
}
const move = async ({ role, profile }: Held): Promise<unknown> => {
    profiles.value = profiles.value.map((entry) => {
        const others = (entry.roles ?? []).filter((each) => each !== role);
        return entry.origin === `org` ? entry : { ...entry, roles: entry.id === profile ? [...others, role] : others };
    });
    return { ok: true };
};
const hold = jest.fn<(held: Held) => Promise<unknown>>();
jest.doMock(`../../../../models/sandbox/access/useAccessProfiles`, () => ({
    useAccessProfiles: () => ({
        available,
        loaded: computed(() =>
            refused.value === undefined
                ? { state: `ready`, data: profiles.value, refreshing: false, refreshError: undefined }
                : { state: `failed`, error: refused.value },
        ),
        profiles,
        save: { mutateAsync: save, isPending: ref(false) },
        hold: { mutateAsync: hold, isPending: ref(false) },
    }),
    useProfileList: () => profiles,
}));
const runsPeople = ref(true);
const tier = ref(`owner`);
jest.doMock(`../../../../client/sandbox/access/useAccess`, () => ({ useAccess: () => ({ holds: () => runsPeople.value, tier }) }));
const self = ref<{ profile?: string }>({});
jest.doMock(`../../../../client/sandbox/useMembers`, () => ({
    selfMember: () => self,
    selfAiAccounts: () => ref(undefined),
}));
const ROLES: Role[] = [
    { id: `review`, label: `Reviewer`, capabilities: [] },
    { id: `triage`, label: `Triage`, capabilities: [] },
];
jest.doMock(`../../../../models/sandbox/roles/useRoles`, () => ({ useRoles: () => ({ roles: ref(ROLES) }) }));
jest.doMock(`../../../../models/extensions/useExtensions`, () => ({ useExtensions: () => ({ extensions: ref([]), enabled: ref([]) }) }));
jest.doMock(`../../access/useConnections`, () => ({
    useConnections: () => ({
        connections: ref([`github`, `sentry`].map((id) => ({ id, family: id, service: undefined, logo: undefined, icon: `globe` }))),
        alwaysShared: ref([]),
        pending: ref(false),
    }),
}));
jest.doMock(`../../access/ai-accounts/useAiAccountRows`, () => ({
    useAiAccountRows: () => ref({ entries: [{ value: `claude:work`, label: `Work` }], providerOf: new Map([[`claude:work`, `claude`]]) }),
}));

const { default: RoleReach } = await import("./RoleReach.vue");
const { forgetOperations } = await import("../../../../workbench/operations/operations");
const { useNotifications } = await import("../../../../workbench/notifications/notifications");

let app: App | undefined;
const level = ref<DetailLevel>(`simple`);
const mount = async (): Promise<HTMLElement> => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(RoleReach, { roleId: `review` }) });
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.provide(PAGE_DETAIL, { level: computed({ get: () => level.value, set: (next) => (level.value = next) }), land: () => undefined });
    app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] }));
    app.mount(el);
    await nextTick();
    return el;
};

const text = (el: Element | null | undefined): string => (el?.textContent ?? ``).replace(/\s+/gu, ` `).trim();
const picker = (el: HTMLElement): HTMLButtonElement | null => el.querySelector(`button[aria-haspopup="listbox"][aria-label^="Access:"]`);
const facet = (el: HTMLElement, key: string): HTMLElement | null => el.querySelector(`[data-facet="${key}"]`);
const facetKeys = (el: HTMLElement): (string | undefined)[] =>
    [...el.querySelectorAll<HTMLElement>(`[data-facet]`)].map((row) => row.dataset[`facet`]);
const lit = (el: HTMLElement, key: string): (string | undefined)[] =>
    [...facet(el, key)!.querySelectorAll<HTMLElement>(`[data-on="true"]`)].map((mark) => mark.dataset[`mark`]);
const button = (el: ParentNode, label: string): HTMLButtonElement | undefined =>
    [...el.querySelectorAll(`button`)].find((entry) => text(entry) === label);
const pill = (el: HTMLElement, label: string): HTMLElement =>
    [...el.querySelectorAll<HTMLElement>(`[role="tab"]`)].find((entry) => text(entry) === label)!;
const openFacet = async (el: HTMLElement, key: string): Promise<void> => {
    facet(el, key)!.querySelector(`button`)!.click();
    await nextTick();
};
const pickAccess = async (el: HTMLElement, label: string): Promise<void> => {
    const trigger = picker(el)!;
    // The panel closes on a trigger with no size, which is every element jsdom lays out.
    trigger.getBoundingClientRect = () => new DOMRect(0, 0, 288, 32);
    trigger.click();
    const option = await waitFor(() => {
        const found = [...document.body.querySelectorAll<HTMLElement>(`[role="option"]`)].find((entry) => text(entry).startsWith(label));
        expect(found, `no option labelled ${label}`).toEqual(expect.any(Object));
        return found!;
    });
    option.click();
    await nextTick();
};

beforeEach(() => {
    profiles.value = [];
    available.value = true;
    refused.value = undefined;
    runsPeople.value = true;
    tier.value = `owner`;
    self.value = {};
    level.value = `simple`;
    save.mockReset();
    save.mockImplementation(upsert);
    hold.mockReset();
    hold.mockImplementation(move);
    setDaemonRoutes(undefined);
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    // A move is kept past the tab, so past a test too.
    forgetOperations();
    setDaemonRoutes(undefined);
    document.body.innerHTML = ``;
});

const TEAM: AccessProfileEntry = {
    id: `team`,
    label: `Team`,
    areas: [`docs/`],
    credentials: { capabilities: [`github`], secrets: [] },
    roles: [`review`, `triage`],
    origin: `sandbox`,
    holders: [
        { kind: `person`, id: `jo@acme.dev`, name: `jo@acme.dev` },
        { kind: `bot`, id: `nightly`, name: `Nightly review` },
        { kind: `role`, id: `review`, name: `Reviewer` },
        { kind: `role`, id: `triage`, name: `Triage` },
    ],
    revision: `r1`,
};

describe(`what a role reaches`, () => {
    it(`draws everything lit where nothing limits it, and in Simple leaves out what is not limited`, async () => {
        const el = await mount();
        expect(text(picker(el))).toBe(`No limit`);
        expect(facetKeys(el)).toEqual([`folders`, `connections`, `tools`]);
        expect(lit(el, `connections`)).toEqual([`github`, `sentry`]);
        expect(el.querySelector(`[data-on="false"]`)).toBeNull();
        level.value = `advanced`;
        await nextTick();
        expect(facetKeys(el)).toEqual([`folders`, `connections`, `ai`, `tools`, `extensions`]);
    });

    it(`shows an account limit in Simple, and what an access withholds as unlit`, async () => {
        profiles.value = [{ ...TEAM, aiAccounts: [`claude:work`], tools: { files: `read`, shell: false, code: false } }];
        const el = await mount();
        expect(facetKeys(el)).toEqual([`folders`, `connections`, `ai`, `tools`]);
        expect(text(facet(el, `folders`))).toContain(`docs`);
        expect(lit(el, `connections`)).toEqual([`github`]);
        expect(lit(el, `tools`)).not.toContain(`change`);
        expect(text(facet(el, `tools`))).toContain(`Read-only`);
    });
});

describe(`changing it`, () => {
    it(`makes a role with no access one of its own on the first limit saved, and nothing before`, async () => {
        const el = await mount();
        await openFacet(el, `tools`);
        pill(el, `Read-only`).click();
        await nextTick();
        expect(text(picker(el))).toBe(`Limits of its own`);
        expect(save).not.toHaveBeenCalled();
        button(el, `Save`)!.click();
        await waitFor(() => expect(el.querySelector(`[data-role-reach-save]`)).toBeNull());
        expect(written()).toEqual([{ id: `reviewer`, label: `Reviewer`, roles: [`review`], tools: { files: `read`, shell: false, code: false } }]);
        expect(text(picker(el))).toBe(`Reviewer`);
    });

    it(`puts a change back on Cancel`, async () => {
        const el = await mount();
        await openFacet(el, `tools`);
        pill(el, `Read-only`).click();
        await nextTick();
        button(el, `Cancel`)!.click();
        await nextTick();
        expect(text(picker(el))).toBe(`No limit`);
        expect(text(facet(el, `tools`))).toContain(`Every tool`);
        expect(save).not.toHaveBeenCalled();
    });

    it(`names everyone else a shared access reaches, before a change and beside its Save`, async () => {
        profiles.value = [TEAM];
        const el = await mount();
        expect(text(el.querySelector(`[data-shared-with]`))).toContain(`Shared with jo@acme.dev, Nightly review, Triage`);
        await openFacet(el, `tools`);
        pill(el, `No commands`).click();
        await nextTick();
        const foot = el.querySelector(`[data-role-reach-save]`)!;
        expect(text(foot)).toContain(`Changes for them too`);
        expect(foot.querySelector(`[role="img"]`)?.getAttribute(`aria-label`)).toBe(`jo@acme.dev, Nightly review, Triage`);
    });

    it(`takes a role off a shared access with a copy of its limits, made before it leaves`, async () => {
        profiles.value = [TEAM];
        const el = await mount();
        await pickAccess(el, `Limits of its own`);
        await waitFor(() => expect(hold).toHaveBeenCalledTimes(1));
        expect(written()).toEqual([{ id: `reviewer`, label: `Reviewer`, roles: [`review`], areas: [`docs/`], credentials: TEAM.credentials }]);
        expect(hold).toHaveBeenCalledWith({ role: `review`, profile: `reviewer` });
        expect(profiles.value.map(({ id, roles }) => ({ id, roles }))).toEqual([
            { id: `team`, roles: [`triage`] },
            { id: `reviewer`, roles: [`review`] },
        ]);
    });

    it(`leaves the role on the access it had when the second half of that is refused, and says so to a reader who has left`, async () => {
        const { receipt } = useNotifications();
        for (const refusal of [undefined, `the disk is full`]) {
            profiles.value = [TEAM];
            save.mockReset();
            hold.mockReset();
            hold.mockImplementation(async (held) => {
                if (refusal !== undefined) {
                    throw new Error(refusal);
                }
                return await move(held);
            });
            const el = await mount();
            const first = Promise.withResolvers<void>();
            save.mockImplementationOnce(async (change) => {
                await first.promise;
                return await upsert(change);
            });
            await pickAccess(el, `Limits of its own`);
            await waitFor(() => expect(picker(el)?.disabled).toBe(true));
            app?.unmount();
            app = undefined;
            el.remove();
            expect(receipt.value).toBeUndefined();
            first.resolve();
            await waitFor(() => expect(hold).toHaveBeenCalledTimes(1));
            await new Promise((resolve) => setTimeout(resolve));
            expect(receipt.value?.detail).toBe(refusal);
            expect(profiles.value.find(({ id }) => id === `team`)?.roles?.includes(`review`)).toBe(refusal !== undefined);
        }
        expect(receipt.value).toMatchObject({ tone: `problem`, title: `Couldn’t change the role’s access` });
    });

    // Two whole saves until 2026-12-27, between which the role stood on no access, reaching everything.
    it(`moves a role to another shared access in one write`, async () => {
        profiles.value = [TEAM, { id: `ops`, label: `Ops`, origin: `sandbox` }];
        const el = await mount();
        await pickAccess(el, `Ops`);
        await waitFor(() => expect(text(picker(el))).toBe(`Ops`));
        expect(hold.mock.calls).toEqual([[{ role: `review`, profile: `ops` }]]);
        expect(save).not.toHaveBeenCalled();
    });

    it(`draws several accesses as only what they all leave, and puts the role on the one picked`, async () => {
        profiles.value = [
            TEAM,
            { id: `ops`, label: `Ops`, credentials: { capabilities: [`github`, `sentry`], secrets: [] }, roles: [`review`], origin: `sandbox` },
        ];
        const el = await mount();
        expect(text(picker(el))).toBe(`Team + Ops`);
        expect(lit(el, `connections`)).toEqual([`github`]);
        expect(el.querySelector(`[data-facet] button:not([disabled])`)).toBeNull();
        await pickAccess(el, `Ops`);
        await waitFor(() => expect(lit(el, `connections`)).toEqual([`github`, `sentry`]));
        expect(hold.mock.calls).toEqual([[{ role: `review`, profile: `ops` }]]);
    });

    it(`names the access a save was made from, so one changed since is not written over`, async () => {
        profiles.value = [TEAM];
        const el = await mount();
        await openFacet(el, `tools`);
        pill(el, `Read-only`).click();
        await nextTick();
        button(el, `Save`)!.click();
        await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
        expect(save.mock.calls[0]?.[0].from).toMatchObject({ id: `team`, revision: `r1` });
    });

    it(`says why a move was refused, and leaves the role where it was`, async () => {
        profiles.value = [TEAM];
        hold.mockRejectedValue(new Error(`the disk is full`));
        const el = await mount();
        await pickAccess(el, `No limit`);
        await waitFor(() => expect(text(el)).toContain(`the disk is full`));
        expect(text(picker(el))).toBe(`Team`);
    });

    it(`keeps an unsaved change and says why when the save is refused`, async () => {
        const el = await mount();
        await openFacet(el, `tools`);
        pill(el, `Read-only`).click();
        await nextTick();
        save.mockRejectedValue(new Error(`the disk is full`));
        button(el, `Save`)!.click();
        await waitFor(() => expect(text(el)).toContain(`the disk is full`));
        expect(text(facet(el, `tools`))).toContain(`Read-only`);
        expect(button(el, `Save`)?.disabled).toBe(false);
    });
});

describe(`where it is only read`, () => {
    const readOnly = (el: HTMLElement): void => {
        expect(picker(el)).toBeNull();
        expect(el.querySelector(`[data-facet] button:not([disabled])`)).toBeNull();
    };

    it(`draws an organisation's access and what it leaves the role`, async () => {
        profiles.value = [{ ...TEAM, origin: `org` }];
        const el = await mount();
        readOnly(el);
        expect(text(el)).toContain(`Managed by the organisation`);
        expect(lit(el, `connections`)).toEqual([`github`]);
    });

    it(`says so to someone who does not run people and access`, async () => {
        runsPeople.value = false;
        profiles.value = [TEAM];
        const el = await mount();
        readOnly(el);
        expect(text(el)).toContain(`Only someone who runs people and access changes what a role may reach.`);
    });

    it(`keeps the reader's own access theirs to read`, async () => {
        tier.value = `collaborator`;
        self.value = { profile: `team` };
        profiles.value = [TEAM];
        const el = await mount();
        readOnly(el);
        expect(text(el)).toContain(`Read-only. Your own access comes from this one, so the owner or someone with Full access changes it.`);
    });

    it(`offers no change on a sandbox too old to move a role in one write`, async () => {
        setDaemonRoutes([`accessProfiles.list`, `accessProfiles.save`]);
        profiles.value = [TEAM];
        const el = await mount();
        readOnly(el);
        expect(text(el)).toContain(`Limits are changed here once the sandbox updates.`);
    });

    it(`says it cannot be read below Full access, and why it could not be when the read failed`, async () => {
        available.value = false;
        const el = await mount();
        expect(facetKeys(el)).toEqual([]);
        expect(el.querySelector(`[data-role-reach]`)).not.toBeNull();
        available.value = true;
        refused.value = `The sandbox did not answer.`;
        await waitFor(() => expect(text(el)).toContain(`The sandbox did not answer.`));
        expect(facetKeys(el)).toEqual([]);
    });
});
