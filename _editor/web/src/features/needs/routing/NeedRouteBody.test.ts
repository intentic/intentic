// A person's leave for this sandbox to act as them in another: only that person's press, from an editor signed in to
// both, makes their contact between the two, and only then answers the need; anyone else reads whom it waits on.
import "@intentic/testing/dom";
import type { Need, RouteNeed } from "@intentic/sandbox-contract/schemas/needs";
import type { S2sContact, S2sPairingAnswer, SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { computed, createApp, defineComponent, h, ref } from "vue";
import type { ContactPairingApi } from "../../../components/contactPairing";

const calls: string[] = [];
const answer = {
    mutateAsync: jest.fn(async (_input: { id: string; answer: { kind: string } }): Promise<void> => {
        calls.push(`answer`);
    }),
};
const contacts: ContactPairingApi = {
    me: () => Promise.reject(new Error(`a member's own contact needs no maintainer's read`)),
    identity: async () => {
        calls.push(`identity`);
        return unstubbed<SandboxIdentity>(`identity`, { sandbox: `aaaaaaaaaaaa` });
    },
    pairAt: jest.fn(async (id: string, request: { scope: string }) => {
        calls.push(`pair ${id} ${request.scope}`);
        return unstubbed<S2sPairingAnswer>(`answer`, { contact: `c-far` });
    }),
    paired: async (made: { scope: string }) => {
        calls.push(`keep ${made.scope}`);
        return unstubbed<S2sContact>(`contact`, { id: `c-here` });
    },
};
// Whether this sandbox's daemon takes contacts.
const takesContacts = ref(true);
const user = ref<{ email: string } | null>({ email: `Ada@Acme.test` });
const active = ref({ id: `sbx-here`, name: `ops` });
const sandboxes = ref([
    { id: `sbx-here`, name: `ops`, daemonUrl: `https://sandbox-aaaaaaaaaaaa.sbx.test` },
    { id: `sbx-far`, name: `app`, daemonUrl: `https://sandbox-bbbbbbbbbbbb.sbx.test` },
]);
jest.doMock(`../../../models/needs/useNeeds`, () => ({ useNeeds: () => ({ answer }) }));
jest.doMock(`../../../client/auth/useAuth`, () => ({ useAuth: () => ({ user }) }));
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ active, sandboxes }) }));
jest.doMock(`../../../client/sandbox/useDaemonRoutes`, () => ({ supportsRoute: () => takesContacts.value }));
jest.doMock(`../../../client/sandbox/useTier`, () => ({ useTier: () => ({ canShip: computed(() => false) }) }));
jest.doMock(`../needAnswer`, () => ({
    useNeedAnswer: () => ({
        busy: ref(false),
        notice: ref(undefined),
        answer: async (options: { task: () => Promise<void> }): Promise<{ state: `done` }> => {
            await options.task();
            return { state: `done` };
        },
    }),
}));
jest.doMock(`@intentic/ui`, () => ({ Notice: defineComponent({ setup: () => () => h(`div`) }) }));
jest.doMock(`../../../components/ChatDecisionButton.vue`, () => ({
    default: defineComponent({
        props: { disabled: Boolean },
        emits: [`click`],
        setup: (props, { slots, emit }) => () => h(`button`, { type: `button`, disabled: props.disabled, onClick: () => emit(`click`) }, slots[`default`]?.()),
    }),
}));

const { default: NeedRouteBody } = await import("./NeedRouteBody.vue");
const { CONTACT_PAIRING_API } = await import("../../../components/contactPairing");

const SUBJECT: RouteNeed = {
    kind: `route`,
    target: `bbbbbbbbbbbb`,
    targetName: `app`,
    person: `ada@acme.test`,
    scopes: [`drop`, `task`],
    address: `https://sandbox-bbbbbbbbbbbb.sbx.test`,
    from: `aaaaaaaaaaaa`,
};
const NEED: Need = { id: `need-7`, conversationId: `c-1`, title: `Let this sandbox act as ada@acme.test in app`, subject: SUBJECT, status: `open`, createdAt: 1, updatedAt: 1 };

const mount = (subject: RouteNeed = SUBJECT) => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({ render: () => h(NeedRouteBody, { need: { ...NEED, subject }, subject }) });
    app.provide(CONTACT_PAIRING_API, contacts);
    app.mount(el);
    return {
        el,
        done: (): void => {
            app.unmount();
            el.remove();
        },
    };
};

const allowButton = (el: HTMLElement) => [...el.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `Allow`);

beforeEach(() => {
    calls.length = 0;
    answer.mutateAsync.mockClear();
    takesContacts.value = true;
    user.value = { email: `Ada@Acme.test` };
});

it("pairs the two sandboxes as the person's contacts, then answers the need, on the person's one press", async () => {
    const { el, done } = mount();
    expect(el.textContent).toContain(`ada@acme.test`);
    allowButton(el)?.click();
    await waitFor(() => expect(calls).toContain(`answer`));
    expect(calls).toEqual([`identity`, `pair sbx-far person`, `keep person`, `answer`]);
    expect(answer.mutateAsync).toHaveBeenCalledWith({ id: `need-7`, answer: { kind: `approve` } });
    done();
});

it("offers no press on a sandbox from before contacts, and says to update it", () => {
    takesContacts.value = false;
    const { el, done } = mount();
    expect(allowButton(el)).toBeUndefined();
    expect(el.querySelector(`[data-route-old]`)?.textContent).toContain(`ops runs a build too old`);
    done();
});

it("offers no press to anyone but the person, and says whom it waits on", () => {
    user.value = { email: `owner@acme.test` };
    const { el, done } = mount();
    expect(allowButton(el)).toBeUndefined();
    expect(el.querySelector(`[data-route-waits]`)?.textContent).toContain(`ada@acme.test`);
    done();
});

it("says so when the target is not among the reader's sandboxes here", () => {
    const { el, done } = mount({ ...SUBJECT, address: `https://sandbox-cccccccccccc.sbx.test`, targetName: `elsewhere` });
    expect(allowButton(el)).toBeUndefined();
    expect(el.querySelector(`[data-route-unreachable]`)?.textContent).toContain(`elsewhere`);
    done();
});
