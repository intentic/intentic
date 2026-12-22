// One page for whoever manages a phone and whoever carries it: what each may press, that management is asked about before it
// moves, and that agents which run commands keep it off.
import "@intentic/testing/dom";
import type { Member } from "@intentic/sandbox-contract/schemas/members";
import type { PhoneRulesState } from "@intentic/sandbox-contract/schemas/phone-rules";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { IconStub } from "@intentic/ui/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick, shallowRef } from "vue";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { rpcKey, SANDBOX_MEMBERS } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";
import { PHONE_RULES_API, type PhoneRulesApi } from "../../models/phone-rules/usePhoneRules";
import { RouterLinkStub } from "../../testing/routerLinkStub";
import PhonePage from "./PhonePage.vue";

const NOW = Date.now();
const phone = shallowRef<PhoneRulesState>({} as PhoneRulesState);
const answer = jest.fn(async (_given: Parameters<PhoneRulesApi[`answer`]>[0]) => phone.value);
const save = jest.fn(async (_config: Parameters<PhoneRulesApi[`save`]>[0]) => phone.value);
const close = jest.fn(async (_closure: Parameters<PhoneRulesApi[`close`]>[0]) => phone.value);
const open = jest.fn(async (_closure: Parameters<PhoneRulesApi[`open`]>[0]) => phone.value);
const api = unstubbed<PhoneRulesApi>(`phoneRules`, { answer, save, close, open, recovery: async () => ({ code: `4182 0937` }) });
// The sandbox is out of reach here, so what the page reads for itself is what stands in the cache: its people, and nothing
// of the phone's own facts or reports.
const people = (...members: Member[]): void => {
    queryClient.setQueryData(SANDBOX_MEMBERS.of(), { members, owner: `ada@acme.dev` });
};

const managed = (overrides: Partial<PhoneRulesState> = {}): PhoneRulesState => ({
    phone: `galaxy`,
    config: {
        user: `noa@acme.dev`,
        managed: true,
        rules: [
            { id: `videos`, kind: `limit`, enabled: true, apps: { only: [`com.google.android.youtube`] }, act: `stop`, minutes: 60 },
            { id: `night`, kind: `hours`, name: `Night`, enabled: true, apps: { except: [] }, act: `stop`, from: `21:30`, to: `07:00` },
        ],
        report: { usage: true, apps: false },
        agent: { minutesPerDay: 0, tighten: false },
    },
    organisation: [{ id: `org:store`, kind: `block`, enabled: true, apps: { only: [`com.android.vending`] }, act: `stop` }],
    exceptions: [],
    closures: [],
    asks: [{ id: `a1`, rule: `videos`, minutes: 40, why: `The final runs until ten`, at: NOW, by: `phone` }],
    revision: 2,
    givenToday: 0,
    held: { revision: 2, management: `accepted`, enforcement: `managed`, watching: true },
    supported: true,
    heardAt: NOW,
    manages: true,
    ...overrides,
});

let app: App | undefined;
const mount = async (state: PhoneRulesState): Promise<void> => {
    phone.value = state;
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(PhonePage, { phone: phone.value }) });
    app.provide(PHONE_RULES_API, api);
    app.component(`Icon`, IconStub);
    app.component(`RouterLink`, RouterLinkStub);
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    app.use(VueQueryPlugin, { queryClient });
    app.mount(el);
    await nextTick();
};

const text = (): string => (document.body.textContent ?? ``).replaceAll(`\u00a0`, ` `);
const buttons = (name: string): HTMLButtonElement[] =>
    [...document.body.querySelectorAll(`button`)].filter((button) => (button.getAttribute(`aria-label`) ?? button.textContent)?.trim() === name);
const press = async (name: string): Promise<void> => {
    const [button] = buttons(name);
    if (button === undefined) {
        throw new Error(`no button "${name}" in: ${text()}`);
    }
    button.click();
    await nextTick();
    await nextTick();
};
const toggle = (name: string): HTMLInputElement | undefined =>
    document.body.querySelector<HTMLInputElement>(`input[role="switch"][aria-label="${name}"]`) ?? undefined;

beforeEach(() => {
    activeSandboxId.value = `demo`;
    people();
    answer.mockClear();
    save.mockClear();
    close.mockClear();
    open.mockClear();
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    queryClient.clear();
    document.body.innerHTML = ``;
});

it(`gives whoever manages the phone the request first, answered for the minutes it asked`, async () => {
    await mount(managed());
    expect(text()).toContain(`40 min more: YouTube`);
    expect(text()).toContain(`The final runs until ten`);
    await press(`Give`);
    expect(answer).toHaveBeenCalledWith({ id: `galaxy`, ask: `a1`, answer: `give`, minutes: 40 });
    await press(`Refuse`);
    expect(answer).toHaveBeenLastCalledWith({ id: `galaxy`, ask: `a1`, answer: `refuse` });
});

it(`shows its user who manages it and the same rules, with nothing to change but asking for time`, async () => {
    await mount(managed({ manages: false, manager: `Dana` }));
    for (const said of [`Managed by Dana`, `YouTube`, `1 h a day, then closed`, `Night`, `Google Play`, `Time in each app, once a day`]) {
        expect(text()).toContain(said);
    }
    expect(document.body.querySelectorAll(`input[role="switch"]`)).toHaveLength(0);
    expect([`Add rule`, `Give`, `Refuse`, `Show`].flatMap(buttons)).toEqual([]);
    // One rule already has a request waiting, so only the other offers one; the organisation's offers none.
    expect(text()).toContain(`Asked for 40 min, no answer yet`);
    expect(buttons(`Ask for more time`)).toHaveLength(1);
    expect(text()).not.toContain(`Apps installed and removed`);
});

it(`lets its user take time by themselves while nobody manages the phone`, async () => {
    const state = managed({ manages: false, asks: [] });
    await mount({ ...state, config: { ...state.config, managed: false } });
    expect(buttons(`Take more time`)).toHaveLength(2);
    expect(buttons(`Ask for more time`)).toEqual([]);
});

const CLOSED = {
    id: `c1`,
    apps: { only: [`com.instagram.android`] },
    from: NOW - 60_000,
    until: NOW + 30 * 60_000,
    by: `agent` as const,
    why: `Two hours of reels today`,
    instead: { label: `Draw something`, url: `https://example.com/draw` },
};

it(`shows both what is closed for a while, why and what to do instead, and lets only its manager open it early`, async () => {
    await mount(managed({ asks: [], closures: [CLOSED] }));
    for (const said of [`Closed for a while`, `Instagram`, `Two hours of reels today`, `By an agent`]) {
        expect(text()).toContain(said);
    }
    expect([...document.body.querySelectorAll(`a`)].find((each) => each.textContent === `Draw something`)?.getAttribute(`href`)).toBe(`https://example.com/draw`);
    await press(`Open now`);
    expect(open).toHaveBeenCalledWith({ id: `galaxy`, closure: `c1` });
    app?.unmount();
    document.body.innerHTML = ``;
    // Its user sees the same and asks for more time on it, as on a rule; a request waiting on it is named by its apps.
    await mount(managed({ manages: false, asks: [], closures: [CLOSED] }));
    expect(text()).toContain(`Two hours of reels today`);
    expect(buttons(`Open now`)).toEqual([]);
    expect(buttons(`Close apps`)).toEqual([]);
    expect(buttons(`Ask for more time`)).toHaveLength(3);
    app?.unmount();
    document.body.innerHTML = ``;
    await mount(managed({ asks: [{ id: `a2`, rule: `c1`, minutes: 15, at: NOW, by: `phone` }], closures: [CLOSED] }));
    expect(text()).toContain(`15 min more: Instagram`);
});

it(`closes apps for a while once some are picked`, async () => {
    await mount(managed({ asks: [] }));
    expect(text()).not.toContain(`Closed for a while`);
    await press(`Close apps`);
    await press(`Close`);
    expect(close).not.toHaveBeenCalled();
    expect(text()).toContain(`Pick at least one app`);
    await press(`All except these`);
    await press(`Now`);
    await press(`30\u00a0min`);
    await press(`Close`);
    expect(close).toHaveBeenCalledWith({ id: `galaxy`, apps: { except: [] }, after: 0, minutes: 30 });
    await waitFor(() => expect(text()).not.toContain(`Pick at least one app`));
});

it(`asks before management moves, and puts the switch back when it is left`, async () => {
    await mount(managed({ asks: [] }));
    toggle(`Managed`)?.click();
    await nextTick();
    expect(save).not.toHaveBeenCalled();
    await press(`Cancel`);
    expect(toggle(`Managed`)?.checked).toBe(true);
    expect(save).not.toHaveBeenCalled();
});

it(`keeps the recovery code within reach of a phone let go that has not heard of it, and tells its user the same`, async () => {
    const state = managed();
    const letting = { ...state, config: { ...state.config, managed: false }, revision: 3 };
    await mount(letting);
    expect(document.body.querySelector(`[data-holding]`)?.getAttribute(`data-holding`)).toBe(`releasing`);
    expect(toggle(`Managed`)?.checked).toBe(false);
    await press(`Show`);
    await waitFor(() => expect(text()).toContain(`4182 0937`));
    phone.value = { ...letting, held: { revision: 3, management: `none`, enforcement: `basic`, watching: true } };
    await nextTick();
    expect(text()).not.toContain(`Recovery code`);
    phone.value = { ...letting, manages: false };
    await nextTick();
    expect(text()).toContain(`ManagedNot released yet`);
});

it(`keeps management off while its user's agents run commands here, and says where that is changed`, async () => {
    people({ email: `noa@acme.dev`, tier: `guest`, agents: `home` });
    const state = managed();
    await mount({ ...state, config: { ...state.config, managed: false } });
    expect(toggle(`Managed`)?.disabled).toBe(true);
    expect(text()).toContain(`noa@acme.dev’s agents can run commands here`);
    const link = [...document.body.querySelectorAll(`a`)].find((each) => each.textContent === `Open their access`);
    expect(link?.getAttribute(`href`)).toBe(`/s/demo/settings/access?open=noa%40acme.dev`);
});

it(`reads the access of the role their assistant wears, where they were given one`, async () => {
    const none = { shell: false, code: false };
    people({ email: `noa@acme.dev`, tier: `guest`, agents: `home`, assistants: [`guide`] });
    queryClient.setQueryData(rpcKey(`accessProfiles.list`), { profiles: [{ id: `guide`, roles: [`guide`], tools: none, origin: `sandbox` }] });
    const state = managed();
    await mount({ ...state, config: { ...state.config, managed: false } });
    expect(toggle(`Managed`)?.disabled).toBe(false);
});

it(`offers it once they do not`, async () => {
    people({ email: `noa@acme.dev`, tier: `guest`, agents: `home`, tools: { shell: false, code: false } });
    const state = managed();
    await mount({ ...state, config: { ...state.config, managed: false } });
    expect(toggle(`Managed`)?.disabled).toBe(false);
    expect(text()).not.toContain(`can run commands here`);
});

it(`warns once over a managed phone that came to be exposed, and tells its user nothing of it`, async () => {
    await mount(managed({ exposed: true }));
    expect(document.body.querySelectorAll(`[data-phone-exposed]`)).toHaveLength(1);
    app?.unmount();
    document.body.innerHTML = ``;
    await mount(managed({ exposed: true, manages: false }));
    expect(document.body.querySelectorAll(`[data-phone-exposed]`)).toHaveLength(0);
});

it(`sets nothing up on a phone whose app cannot hold rules and has none`, async () => {
    const state = managed({ asks: [], organisation: [], supported: false });
    await mount({ ...state, config: { ...state.config, managed: false, rules: [] } });
    expect(text()).toContain(`The app on this phone cannot hold rules`);
    expect(buttons(`Add rule`)).toEqual([]);
    expect(document.body.querySelectorAll(`input[role="switch"]`)).toHaveLength(0);
});
