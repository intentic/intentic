// A contact card for one of the reader's own sandboxes: the pairing sits in the card on the sandbox the agent named, one
// press makes the contact under the terms picked, and only then is the need answered. A sandbox too old for contacts,
// or a refusal over there, is said on the card and answers nothing.
import "@intentic/testing/dom";
import { type ContactPairNeed, type S2sContact, S2sGrantsSchema, type S2sPairingAnswer, type S2sPairingRequest, type SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { computed, ref } from "vue";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import type { ContactPairingApi } from "../../../components/contactPairing";
import { provided } from "../../../testing/inSetup";
import { buttonOf, needCards } from "../../../testing/needCard";
import * as actualSandboxes from "../../../components/ownSandboxes";

// The platform's row for each, as much of it as the picker reads.
const row = { tier: `owner`, hosted: null, hostReport: null, sleep: null, lastSeenAt: null };
const FAR = { ...row, id: `7e8d0ffa8bed`, name: `Ops box`, daemonUrl: `https://sandbox-7e8d0ffa8bed.sbx.test` };
const HERE = { ...row, id: `here`, name: `here`, daemonUrl: `https://sandbox-here.sbx.test` };

let asked: S2sPairingRequest | undefined;
let far: Error | undefined;
const { steps, answer, draw } = needCards();
const contacts = unstubbed<ContactPairingApi>(`contacts`, {
    me: async () => ({ document: unstubbed<SandboxIdentity>(`identity`, { sandbox: `here` }), domains: [], recovery: false, previousKeys: 0 }),
    pairAt: async (id, request) => {
        steps.push(`pair ${id} ${request.scope}`);
        if (far !== undefined) {
            throw far;
        }
        asked = { ...request, grants: S2sGrantsSchema.parse(request.grants), theirGrants: S2sGrantsSchema.parse(request.theirGrants) };
        return unstubbed<S2sPairingAnswer>(`answer`, { contact: `c-far` });
    },
    paired: async (made) => {
        steps.push(`keep ${made.scope}`);
        return unstubbed<S2sContact>(`contact`, { id: `c-here` });
    },
});
const maintains = ref(true);
jest.doMock(`../../../models/needs/useNeeds`, () => ({ useNeeds: () => ({ answer }) }));
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ sandboxes: ref([FAR, HERE]), activeSandboxId: ref(`here`) }) }));
jest.doMock(`../../../client/sandbox/useTier`, () => ({ useTier: () => ({ canShip: computed(() => maintains.value) }) }));
jest.doMock(`../../../models/messages/useMessages`, () => ({ contactsChanged: async () => undefined }));
// Snapshotted before the mock replaces the module: a namespace is a live binding.
const realSandboxes = { ...actualSandboxes };
const rolesAt = jest.fn(async (_id: string) => [{ id: `reviewer`, label: `Reviewer` }]);
jest.doMock(`../../../components/ownSandboxes`, () => ({ ...realSandboxes, rolesAt }));

const { default: NeedContactPairBody } = await import("./NeedContactPairBody.vue");
const { CONTACT_PAIRING_API } = await import("../../../components/contactPairing");

const SUBJECT: ContactPairNeed = { kind: `contact-pair`, sandbox: `ops-box` };
const card = (): HTMLElement => draw(NeedContactPairBody, SUBJECT, [provided(CONTACT_PAIRING_API, contacts)]);
const press = async (el: HTMLElement): Promise<void> => {
    await waitFor(() => expect(buttonOf(el, `Add contact`)?.disabled).toBe(false));
    buttonOf(el, `Add contact`)?.click();
};

beforeEach(() => {
    far = undefined;
    maintains.value = true;
});

it(`pairs the sandbox the agent named under the default terms, then answers the need, on one press`, async () => {
    const el = card();
    // The named sandbox is chosen before the reader touches anything, so its roles have to be read without a change.
    await waitFor(() => expect(rolesAt).toHaveBeenCalledWith(FAR.id));
    await press(el);
    await waitFor(() => expect(steps).toEqual([`pair ${FAR.id} sandbox`, `keep sandbox`, { kind: `approve`, contact: `c-here` }]));
    // There: tasks that each ask first, no records, no operating. Here: words back, and a wake.
    expect(asked?.grants).toEqual(S2sGrantsSchema.parse({ message: true, wake: true, task: { approve: true, turnsPerHour: 20 } }));
    expect(asked?.theirGrants).toEqual(S2sGrantsSchema.parse({ message: true, wake: true }));
});

it.each([
    [`a sandbox too old for contacts`, 404, `not found`, `${FAR.name} runs a sandbox too old for contacts`],
    [`any other refusal, in its own words`, 409, `is blocked there: remove the block first`, `is blocked there: remove the block first`],
])(`says %s, and answers nothing`, async (_name, status, reason, said) => {
    far = new SandboxHttpError(status, reason);
    const el = card();
    await press(el);
    await waitFor(() => expect(el.textContent).toContain(said));
    expect(steps).toEqual([`pair ${FAR.id} sandbox`]);
});

it(`offers no pairing below maintainer`, () => {
    maintains.value = false;
    expect(buttonOf(card(), `Add contact`)).toBeUndefined();
});
