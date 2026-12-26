import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import { computed, ref } from "vue";
import type { AccessReason } from "../../client/sandbox/access/accessReason";

// Who may answer a need, and who it waits on for anyone else: a maintainer's answer, except a release, which its
// approvers answer whatever their tier, and a stack's secrets, which whoever manages the secrets answers.

const known = ref(true);
const refused = ref<AccessReason | undefined>(undefined);
const email = ref<string | undefined>(`viewer@acme.dev`);
const tier = ref<MemberTier | undefined>(undefined);
jest.doMock("../../client/sandbox/access/useAccess", () => ({
    useAccess: () => ({
        known,
        tier: computed(() => tier.value),
        refusal: () => refused.value,
        can: () => known.value && refused.value === undefined,
    }),
}));
jest.doMock("../../client/session/sandboxSession", () => ({ useSandboxSession: () => ({ presentedEmail: email }) }));

const orgAdmin = ref(false);
jest.doMock("../../client/sandbox/access/useOrgPolicy", () => ({ useOrgPolicy: () => ({ admin: orgAdmin }) }));

const { useNeedReach } = await import("./needReach");

const need = (subject: Need[`subject`]): Need => ({
    id: `need-1`,
    conversationId: `cnv-1`,
    subject,
    title: `A need`,
    status: `open`,
    createdAt: 0,
    updatedAt: 0,
});
const SECRET = need({ kind: `secret`, name: `STRIPE_SECRET_KEY` });
const RELEASE = need({ kind: `release`, subject: `github`, approvers: [`Viewer@acme.dev`] });
const QUEUED = { kind: `queued`, useCase: `payments`, source: `cap`, because: `above the owner's cap`, key: `q-pay` } as const;
const PAYMENT = need({
    ...QUEUED,
    call: { gate: `payment`, amountUsd: `12.50`, payTo: `0x8f3cA2b19e`, host: `api.datafeed.dev`, network: `base`, method: `GET`, url: `https://api.datafeed.dev/v1/fx` },
});
const SEND = need({ ...QUEUED, useCase: `outward.actions`, call: { gate: `outward`, provider: `messages`, type: `message.send`, text: `To ops` } });
const STACK = need({ kind: `deploy`, repo: `shop`, stack: `web`, device: `rog`, secrets: [`DB_URL`], ungranted: [`DB_URL`] });

afterEach(() => {
    known.value = true;
    refused.value = undefined;
    email.value = `viewer@acme.dev`;
    tier.value = undefined;
    orgAdmin.value = false;
});

it(`refuses nothing while the reader's access is not known yet`, () => {
    known.value = false;
    expect(useNeedReach().mayAnswer(SECRET)).toBe(true);
});

it(`leaves anyone below maintainer waiting on one, a release aside: its approvers answer it whatever their tier`, () => {
    refused.value = { kind: `tier`, floor: `maintainer` };
    const reach = useNeedReach();
    expect([reach.mayAnswer(SECRET), reach.waiter(SECRET), reach.mayAnswer(RELEASE)]).toEqual([false, `maintainer`, true]);
    email.value = `someone@acme.dev`;
    expect(reach.mayAnswer(RELEASE)).toBe(false);
});

// Who the daemon lets answer each; drawing anyone else Allow would only end in its refusal.
it.each<[MemberTier, boolean, boolean, boolean, boolean]>([
    [`owner`, true, true, true, true],
    [`maintainer`, false, true, true, true],
    // Whoever manages the sandbox's secrets answers for a stack's, and nothing else.
    [`writer`, false, false, false, true],
])(`as %s: a payment %p, a send %p, a secret %p, a stack's secrets %p`, (as, payment, send, secret, stack) => {
    tier.value = as;
    const reach = useNeedReach();
    expect([PAYMENT, SEND, SECRET, STACK].map(reach.mayAnswer)).toEqual([payment, send, secret, stack]);
    expect([PAYMENT, SEND].map(reach.waiter)).toEqual([`owner`, `maintainer`]);
});

// What the sandbox's organisation holds is answered by its admins; somebody who runs the sandbox may only take it back.
it(`leaves a need its organisation holds to the organisation's admins, whoever runs the sandbox`, () => {
    tier.value = `owner`;
    const held = { ...SECRET, org: `Gmina` };
    const reach = useNeedReach();
    expect([reach.mayAnswer(held), reach.waiter(held), reach.mayTakeBack(held), reach.mayTakeBack(SECRET)]).toEqual([false, `org`, true, false]);
    orgAdmin.value = true;
    expect([reach.mayAnswer(held), reach.mayTakeBack(held)]).toEqual([true, false]);
    orgAdmin.value = false;
    tier.value = `writer`;
    expect(reach.mayTakeBack(held)).toBe(false);
});
