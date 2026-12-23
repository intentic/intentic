// A capability need's card picks its answer by the kind's slots (kinds/kindSlots.ts): the fleet is allowed in one press,
// beside the way to the full form; a kind whose form alone finishes the setup carries that form; anything that pairs a
// device goes to its own page instead. The Allow's own notice gives way to the need's own.
// A card whose sign-in is the whole setup leads with it, the rest folded.
import "@intentic/testing/dom";
import type { CapabilityNeed, Need } from "@intentic/sandbox-contract/schemas/needs";
import { IconStub } from "@intentic/ui/testing";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { createApp, defineComponent, h, nextTick, ref } from "vue";

const needNotice = ref<{ tone: string; title: string } | undefined>(undefined);
jest.doMock(`../../models/needs/useNeeds`, () => ({ useNeeds: () => ({ answer: { mutateAsync: jest.fn() } }) }));
jest.doMock(`./needAnswer`, () => ({
    useNeedAnswer: () => ({ busy: ref(false), notice: needNotice, run: ref(undefined), meter: ref(undefined), refused: ref(false), answer: jest.fn(async () => ({ state: `done` })) }),
}));
jest.doMock(`../../models/capabilities/useCapabilities`, () => ({ useCapabilities: () => ({ capabilities: ref([]), add: jest.fn(), remove: jest.fn() }) }));
// The form's key and secret fields read the daemon's secrets; here only whether the form is drawn matters.
const field = { default: defineComponent({ setup: () => () => h(`span`) }) };
jest.doMock(`../../parts/capabilities/SshKeyField.vue`, () => field);
jest.doMock(`../../parts/capabilities/SecretField.vue`, () => field);
// Google Workspace's card, as its extension contributes it (the parts the card reads).
const google = {
    id: `google`,
    kind: `cli`,
    catalog: { name: `Google Workspace`, logo: `google`, description: `Mail, calendar, files.`, category: `communication` },
    fields: [
        { key: `mode`, label: `Connect as`, default: `user`, options: [{ value: `user`, label: `Your Google account` }, { value: `domain`, label: `Whole company (Workspace admin)` }] },
        { key: `access`, label: `What the agent may do`, default: `write`, options: [{ value: `write`, label: `Read & write` }, { value: `read`, label: `Read only` }] },
        { key: `refreshToken`, label: `Google account`, secret: true, optional: true, signIn: `google`, when: `mode == 'user'` },
        { key: `email`, label: `Account address` },
        { key: `clientId`, label: `Your own OAuth client ID`, optional: true, advanced: true, when: `mode == 'user'` },
    ],
};
const enabled = ref<unknown[]>([]);
jest.doMock(`../../models/extensions/useExtensions`, () => ({ useExtensions: () => ({ enabled, contributionOf: () => undefined }) }));

jest.doMock(`../../components/ChatDecisionButton.vue`, () => ({
    default: defineComponent({ setup: (_props, { slots }) => () => h(`button`, { type: `button` }, slots[`default`]?.()) }),
}));
// The one-press part has its own suite; here it says what it was drawn with and raises its notice on a press.
const part = (name: string) =>
    defineComponent({
        name,
        props: { save: { type: Function, default: undefined } },
        emits: [`notice`],
        setup:
            (props, { emit }) =>
            () =>
                h(`div`, { "data-part": name, "data-saves": String(props.save !== undefined) }, [
                    h(`button`, { "data-raise": name, onClick: () => emit(`notice`, { tone: `danger`, title: `${name} refused` }) }),
                ]),
    });
jest.doMock(`../capabilities/connect/FleetAllow.vue`, () => ({ default: part(`FleetAllow`) }));

const { default: NeedCapabilityBody } = await import("./NeedCapabilityBody.vue");

const mount = (subject: CapabilityNeed): HTMLElement => {
    const need: Need = { id: `need-1`, conversationId: `c-1`, title: subject.name, subject, status: `open`, createdAt: 1, updatedAt: 1 };
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({ render: () => h(NeedCapabilityBody, { need, subject }) });
    app.use(PrimeVue);
    app.use(VueQueryPlugin, { queryClient: new QueryClient({ defaultOptions: { queries: { enabled: false } } }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
    return el;
};
const connect = (entry: string, extra: Partial<CapabilityNeed> = {}): CapabilityNeed => ({ kind: `capability`, entry, name: entry, mode: `connect`, ...extra });
const raise = async (el: HTMLElement, name: string): Promise<void> => {
    el.querySelector<HTMLButtonElement>(`[data-raise="${name}"]`)?.click();
    await nextTick();
};

beforeEach(() => {
    needNotice.value = undefined;
    enabled.value = [];
    document.body.innerHTML = ``;
});

it(`allows the fleet in one press, its mint's notice giving way to the need's own`, async () => {
    const el = mount(connect(`fleet`));

    expect(el.querySelector(`[data-part="FleetAllow"]`)?.getAttribute(`data-saves`)).toBe(`true`);
    expect(el.textContent).toContain(`Full form`);
    expect(el.querySelector(`form`)).toBeNull();

    await raise(el, `FleetAllow`);
    expect(el.textContent).toContain(`FleetAllow refused`);
    needNotice.value = { tone: `danger`, title: `the need's own` };
    await nextTick();
    expect(el.textContent).not.toContain(`FleetAllow refused`);
});

it(`carries the form for a kind it alone finishes, and sends one that dials a tunnel to its own page`, () => {
    const ssh = mount(connect(`ssh`));
    expect(ssh.querySelector(`form`)).not.toBeNull();
    expect(ssh.querySelector(`[data-part]`)).toBeNull();

    const vpn = mount(connect(`vpn`));
    expect(vpn.textContent).toContain(`set up on its own page`);
    expect(vpn.querySelector(`form`)).toBeNull();
    expect(vpn.querySelector(`[data-part]`)).toBeNull();
});

it(`draws no one-press part outside a connect`, () => {
    const el = mount({ kind: `capability`, entry: `fleet`, name: `fleet`, mode: `remove`, instance: `fleet` });
    expect(el.querySelector(`[data-part]`)).toBeNull();
});

it(`leads Google Workspace with its sign-in and the read-only switch, folding the rest`, () => {
    enabled.value = [{ manifest: { contributes: { capabilities: [google] } } }];
    const el = mount(connect(`google`, { name: `Google Workspace` }));

    expect(el.textContent).toContain(`Connect Google`);
    expect(el.textContent).toContain(`Read only`);
    // The address the sign-in writes, the long choice and Advanced wait in the fold; no Connect before the sign-in.
    const fold = el.querySelector(`form > fieldset > details`);
    expect(fold?.hasAttribute(`open`)).toBe(false);
    expect(fold?.textContent).toContain(`Account address`);
    expect(fold?.textContent).toContain(`Your own OAuth client ID`);
    expect(el.textContent).not.toContain(`Connect Google Workspace`);
});
