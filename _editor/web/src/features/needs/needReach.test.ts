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

afterEach(() => {
    known.value = true;
    refused.value = undefined;
    email.value = `viewer@acme.dev`;
    tier.value = undefined;
});

describe(`useNeedReach`, () => {
    it(`lets a maintainer answer, and anyone below read it as waiting on a maintainer`, () => {
        const reach = useNeedReach();
        expect(reach.mayAnswer(SECRET)).toBe(true);

        refused.value = { kind: `tier`, floor: `maintainer` };
        expect(reach.mayAnswer(SECRET)).toBe(false);
        expect(reach.waiter(SECRET)).toBe(`maintainer`);
    });

    // The daemon refuses anyone else's answer; drawing them Allow would only end in that refusal.
    it(`leaves a queued payment to the owner alone, and tells a maintainer it waits on the owner`, () => {
        const reach = useNeedReach();
        tier.value = `maintainer`;
        expect([reach.mayAnswer(PAYMENT), reach.waiter(PAYMENT)]).toEqual([false, `owner`]);
        expect([reach.mayAnswer(SEND), reach.waiter(SEND)]).toEqual([true, `maintainer`]);

        tier.value = `owner`;
        expect(reach.mayAnswer(PAYMENT)).toBe(true);
    });

    it(`lets someone who manages the sandbox's secrets answer for a stack's, and nothing else`, () => {
        tier.value = `writer`;
        const reach = useNeedReach();
        const STACK = need({ kind: `deploy`, repo: `shop`, stack: `web`, device: `rog`, secrets: [`DB_URL`], ungranted: [`DB_URL`] });
        expect([reach.mayAnswer(STACK), reach.mayAnswer(SECRET), reach.waiter(SECRET)]).toEqual([true, false, `maintainer`]);
    });

    it(`refuses nothing while the reader's access is not known yet`, () => {
        known.value = false;
        expect(useNeedReach().mayAnswer(SECRET)).toBe(true);
    });

    it(`leaves a release to the approvers its gate names, whatever their tier`, () => {
        refused.value = { kind: `tier`, floor: `maintainer` };
        const reach = useNeedReach();
        expect(reach.mayAnswer(RELEASE)).toBe(true);

        email.value = `someone@acme.dev`;
        expect(reach.mayAnswer(RELEASE)).toBe(false);
    });
});
