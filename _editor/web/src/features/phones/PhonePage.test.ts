// One page for whoever manages a phone and whoever carries it: what each may press, that management is asked about before it
// moves, and that agents which run commands keep it off.
import "@intentic/testing/dom";
import type { Member } from "@intentic/sandbox-contract/schemas/members";
import type { PhoneRulesState } from "@intentic/sandbox-contract/schemas/phone-rules";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { h, nextTick, shallowRef } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { rpcKey, SANDBOX_MEMBERS } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";
import { PHONE_RULES_API, type PhoneRulesApi } from "../../models/phone-rules/usePhoneRules";
import { provided } from "../../testing/inSetup";
import { mounting } from "../../testing/mounting";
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

const mounted = mounting();
const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] });
const mount = async (state: PhoneRulesState): Promise<void> => {
    phone.value = state;
    mounted(
        { render: () => h(PhonePage, { phone: phone.value }) },
        {},
        {
            provides: [provided(PHONE_RULES_API, api)],
            plugins: [(app) => app.use(router).use(PrimeVue).use(VueQueryPlugin, { queryClient })],
        },
    );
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
    queryClient.clear();
});

it(`gives whoever manages the phone the request first, answered for the minutes it asked`, async () => {
    await mount(managed());
    await press(`Give`);
    expect(answer).toHaveBeenCalledWith({ id: `galaxy`, ask: `a1`, answer: `give`, minutes: 40 });
    await press(`Refuse`);
    expect(answer).toHaveBeenLastCalledWith({ id: `galaxy`, ask: `a1`, answer: `refuse` });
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

it(`gives its user nothing to change: no switch, no answer, no early opening, no recovery code, and nothing of its exposure`, async () => {
    const state = managed({ closures: [CLOSED], exposed: true });
    await mount(state);
    await press(`Open now`);
    expect(open).toHaveBeenCalledWith({ id: `galaxy`, closure: `c1` });
    expect(document.body.querySelectorAll(`[data-phone-exposed]`)).toHaveLength(1);

    phone.value = { ...state, manages: false, manager: `Dana` };
    await nextTick();
    expect(document.body.querySelectorAll(`input[role="switch"], [data-phone-exposed]`)).toHaveLength(0);
    expect([`Add rule`, `Give`, `Refuse`, `Show`, `Open now`, `Close apps`].flatMap(buttons)).toEqual([]);
    expect(document.body.querySelector(`[data-phone-connection]`)).toBeNull();
    // It may ask for time: on the rule and the closure of nobody's request yet, never on the organisation's rule.
    expect(buttons(`Ask for more time`)).toHaveLength(2);
});

it(`closes apps for a while once some are picked`, async () => {
    await mount(managed({ asks: [] }));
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

const NONE = { shell: false, code: false };
it.each<[string, Partial<Member>, boolean]>([
    [`off while its user's agents run commands here`, {}, true],
    [`offered once they run none`, { tools: NONE }, false],
    [`offered where the role their assistant wears runs none`, { assistants: [`guide`] }, false],
])(`keeps management %s`, async (_what, access, held) => {
    people({ email: `noa@acme.dev`, tier: `guest`, agents: `home`, ...access });
    queryClient.setQueryData(rpcKey(`accessProfiles.list`), { profiles: [{ id: `guide`, roles: [`guide`], tools: NONE, origin: `sandbox` }] });
    const state = managed();
    await mount({ ...state, config: { ...state.config, managed: false } });
    expect(toggle(`Managed`)?.disabled).toBe(held);
});
