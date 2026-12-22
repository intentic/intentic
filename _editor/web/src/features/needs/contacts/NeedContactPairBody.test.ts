// A contact card for one of the reader's own sandboxes: the pairing sits in the card on the sandbox the agent named, one
// press makes the contact under the terms picked, and only then is the need answered. A sandbox too old for contacts,
// or a refusal over there, is said on the card and answers nothing.
import "@intentic/testing/dom";
import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import { type ContactPairNeed, type S2sContact, S2sGrantsSchema, type S2sPairingAnswer, type S2sPairingRequest, type SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, computed, createApp, h, ref } from "vue";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import type { ContactPairingApi } from "../../../components/contactPairing";
import * as actualSandboxes from "../../../components/ownSandboxes";

// The platform's row for each, as much of it as the picker reads.
const row = { tier: `owner`, hosted: null, hostReport: null, sleep: null, lastSeenAt: null };
const FAR = { ...row, id: `7e8d0ffa8bed`, name: `Ops box`, daemonUrl: `https://sandbox-7e8d0ffa8bed.sbx.test` };
const HERE = { ...row, id: `here`, name: `here`, daemonUrl: `https://sandbox-here.sbx.test` };

// What went where, in order; `far` refuses the pairing there when it is set.
const calls: string[] = [];
let asked: S2sPairingRequest | undefined;
let far: Error | undefined;
const contacts: ContactPairingApi = {
    me: async () => ({ document: unstubbed<SandboxIdentity>(`identity`, { sandbox: `here` }), domains: [], recovery: false, previousKeys: 0 }),
    identity: () => Promise.reject(new Error(`a maintainer's pairing reads the whole identity`)),
    pairAt: async (id, request) => {
        calls.push(`pair ${id} ${request.scope}`);
        if (far !== undefined) {
            throw far;
        }
        asked = { ...request, grants: S2sGrantsSchema.parse(request.grants), theirGrants: S2sGrantsSchema.parse(request.theirGrants) };
        return unstubbed<S2sPairingAnswer>(`answer`, { contact: `c-far` });
    },
    paired: async (made) => {
        calls.push(`keep ${made.scope}`);
        return unstubbed<S2sContact>(`contact`, { id: `c-here` });
    },
};
const answer = {
    mutateAsync: jest.fn(async (_input: { id: string; answer: { kind: string } }): Promise<void> => {
        calls.push(`answer`);
    }),
};
const maintains = ref(true);
// allow(editor-module-mock): the needs go to the sandbox on screen through its plain client; only the daemon stands in.
jest.doMock(`../../../models/needs/useNeeds`, () => ({ useNeeds: () => ({ answer }) }));
// allow(editor-module-mock): the reader's sandboxes and their tier here are the session's own singletons, with no seam to hand them by.
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ sandboxes: ref([FAR, HERE]), activeSandboxId: ref(`here`) }) }));
// allow(editor-module-mock): as above.
jest.doMock(`../../../client/sandbox/useTier`, () => ({ useTier: () => ({ canShip: computed(() => maintains.value) }) }));
// allow(editor-module-mock): the contacts are read again from the sandbox on screen through its plain client; only the daemon stands in.
jest.doMock(`../../../models/messages/useMessages`, () => ({ contactsChanged: async () => undefined }));
// Snapshotted before the mock replaces the module: a namespace is a live binding.
const realSandboxes = { ...actualSandboxes };
const rolesAt = jest.fn(async (_id: string) => [{ id: `reviewer`, label: `Reviewer` }]);
// allow(editor-module-mock): the roles are read from the other sandbox, under the reader's session there; only that sandbox stands in.
jest.doMock(`../../../components/ownSandboxes`, () => ({ ...realSandboxes, rolesAt }));

const { default: NeedContactPairBody } = await import("./NeedContactPairBody.vue");
const { CONTACT_PAIRING_API } = await import("../../../components/contactPairing");

const SUBJECT: ContactPairNeed = { kind: `contact-pair`, sandbox: `ops-box` };
const NEED: Need = { id: `need-3`, conversationId: `c-1`, title: `Make ops-box a contact`, subject: SUBJECT, status: `open`, createdAt: 1, updatedAt: 1 };

let app: App | undefined;
// A need of its own per case: the operations ledger keeps how each one's answer ended.
let asks = 0;
const needId = (): string => `need-${asks}`;
const mount = (subject: ContactPairNeed = SUBJECT): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    asks += 1;
    const need: Need = { ...NEED, id: needId(), subject };
    app = createApp({ render: () => h(NeedContactPairBody, { need, subject }) });
    app.use(PrimeVue);
    app.provide(CONTACT_PAIRING_API, contacts);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
    return el;
};
const addButton = (el: HTMLElement) => [...el.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `Add contact`);
const press = async (el: HTMLElement): Promise<void> => {
    await waitFor(() => expect(addButton(el)?.disabled).toBe(false));
    addButton(el)?.click();
};

beforeEach(() => {
    calls.length = 0;
    asked = undefined;
    far = undefined;
    maintains.value = true;
    rolesAt.mockClear();
    answer.mutateAsync.mockClear();
});
afterEach(() => {
    app?.unmount();
    document.body.innerHTML = ``;
});

it(`pairs the sandbox the agent named under the default terms, then answers the need, on one press`, async () => {
    const el = mount();
    expect(el.textContent).toContain(FAR.name);
    await press(el);
    await waitFor(() => expect(calls).toContain(`answer`));
    expect(calls).toEqual([`pair ${FAR.id} sandbox`, `keep sandbox`, `answer`]);
    expect(answer.mutateAsync).toHaveBeenCalledWith({ id: needId(), answer: { kind: `approve`, contact: `c-here` } });
    // There: tasks that each ask first, no records, no operating. Here: words back, and a wake.
    expect(asked?.grants).toEqual(S2sGrantsSchema.parse({ message: true, wake: true, task: { approve: true, turnsPerHour: 20 } }));
    expect(asked?.theirGrants).toEqual(S2sGrantsSchema.parse({ message: true, wake: true }));
});

// The named sandbox is chosen before the reader touches anything, so its roles have to be read without a change.
it(`reads the named sandbox's roles as the card opens`, async () => {
    mount();
    await waitFor(() => expect(rolesAt).toHaveBeenCalledWith(FAR.id));
});

it(`says a sandbox too old for contacts is to be updated, and answers nothing`, async () => {
    far = new SandboxHttpError(404, `not found`);
    const el = mount();
    await press(el);
    await waitFor(() => expect(el.textContent).toContain(`${FAR.name} runs a sandbox too old for contacts`));
    expect(calls).toEqual([`pair ${FAR.id} sandbox`]);
});

it(`passes any other refusal there on in its own words`, async () => {
    far = new SandboxHttpError(409, `here.sbx.test is blocked there: remove the block first`);
    const el = mount();
    await press(el);
    await waitFor(() => expect(el.textContent).toContain(`is blocked there: remove the block first`));
    expect(answer.mutateAsync).not.toHaveBeenCalled();
});

it(`offers no pairing below maintainer, and says whom it waits on`, () => {
    maintains.value = false;
    const el = mount();
    expect(addButton(el)).toBeUndefined();
    expect(el.querySelector(`[data-contact-waits]`)?.textContent).toContain(`Waiting for a maintainer`);
});
