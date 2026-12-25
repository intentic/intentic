// The three yeses that act as a person somewhere else: a project claimed on the platform, a contact made between two of
// their sandboxes, their message sent on as them. Each is that person's press alone, and what it does and the daemon's
// answer go in the order that a failure of the first leaves the second undone.
import "@intentic/testing/dom";
import type { ClaimNeed, RedirectNeed, RouteNeed } from "@intentic/sandbox-contract/schemas/needs";
import type { S2sContact, S2sPairingAnswer, SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { type Component, computed, ref } from "vue";
import type { ContactPairingApi } from "../../../components/contactPairing";
import { provided } from "../../../testing/inSetup";
import { buttonOf, needCards } from "../../../testing/needCard";

const { steps, answer, draw } = needCards();
const did = <T>(step: string, given?: T): T => {
    steps.push(step);
    return given as T;
};
const contacts = unstubbed<ContactPairingApi>(`contacts`, {
    identity: async () => unstubbed<SandboxIdentity>(`identity`, { sandbox: `aaaaaaaaaaaa` }),
    pairAt: async (id, { scope }) => did(`pair ${id} ${scope}`, unstubbed<S2sPairingAnswer>(`answer`, { contact: `c-far` })),
    paired: async () => did(`keep`, unstubbed<S2sContact>(`contact`, { id: `c-here` })),
});
const user = ref({ email: `Ada@Acme.test` });
const active = ref({ id: `sbx-here`, tier: `owner` });
const sandboxes = ref([
    { id: `sbx-here`, name: `app`, daemonUrl: `https://sandbox-aaaaaaaaaaaa.sbx.test` },
    { id: `sbx-far`, name: `ops`, daemonUrl: `https://sandbox-bbbbbbbbbbbb.sbx.test` },
]);
const claim = jest.fn(async (input: { sandboxId: string; project: string }) => did(`claim ${input.project} for ${input.sandboxId}`));
jest.doMock(`../../../models/needs/useNeeds`, () => ({ useNeeds: () => ({ answer }) }));
jest.doMock(`../../../client/auth/useAuth`, () => ({ useAuth: () => ({ user }) }));
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ sandboxes, active }) }));
jest.doMock(`../../../client/sandbox/useTier`, () => ({ useTier: () => ({ canShip: computed(() => false) }) }));
jest.doMock(`../../../lib/useApi`, () => ({ apiClient: { projects: { claim } } }));
jest.doMock(`../../../models/fleet/agentActions`, () => ({
    startAgent: (words: string, _actsAs: unknown, _run: unknown, opening: { box?: string }) => did(`send "${words}" to ${opening.box}`),
}));

const { default: NeedClaimBody } = await import("./NeedClaimBody.vue");
const { default: NeedRedirectBody } = await import("./NeedRedirectBody.vue");
const { default: NeedRouteBody } = await import("./NeedRouteBody.vue");
const { CONTACT_PAIRING_API } = await import("../../../components/contactPairing");

const far = { target: `bbbbbbbbbbbb`, targetName: `ops`, address: `https://sandbox-bbbbbbbbbbbb.sbx.test`, person: `ada@acme.test` };
const CLAIM: ClaimNeed = { kind: `claim`, project: `github.com/acme/app` };
const REDIRECT: RedirectNeed = { kind: `redirect`, ...far, words: `fix the login bug` };
const ROUTE: RouteNeed = { kind: `route`, ...far, scopes: [`drop`, `task`], from: `aaaaaaaaaaaa` };
const approve = { kind: `approve` };
type Subject = ClaimNeed | RedirectNeed | RouteNeed;
const card = (body: Component, subject: Subject): HTMLElement => draw(body, subject, [provided(CONTACT_PAIRING_API, contacts)]);

beforeEach(() => {
    user.value = { email: `Ada@Acme.test` };
    active.value = { id: `sbx-here`, tier: `owner` };
});

it.each<[string, Component, Subject, string, unknown[]]>([
    [`claims a project, then answers`, NeedClaimBody, CLAIM, `Claim for this sandbox`, [`claim github.com/acme/app for sbx-here`, approve]],
    [`makes the person's contact, then answers`, NeedRouteBody, ROUTE, `Allow`, [`pair sbx-far person`, `keep`, approve]],
    // The answer first, so a press the daemon refuses sends nothing and a second one cannot send the words twice.
    [`answers, then sends the words on`, NeedRedirectBody, REDIRECT, `Send on to ops as me`, [approve, `send "fix the login bug" to sbx-far`]],
])(`%s, on one press by whom it is for and nobody else`, async (_name, body, subject, label, done) => {
    buttonOf(card(body, subject), label)?.click();
    await waitFor(() => expect(steps).toEqual(done));
    user.value = { email: `other@acme.test` };
    active.value = { id: `sbx-here`, tier: `maintainer` };
    expect(buttonOf(card(body, subject), label)).toBeUndefined();
});

it(`answers nothing when the claim fails, and sends nothing when the answer is refused`, async () => {
    claim.mockRejectedValueOnce(new Error(`held by billing`));
    const claiming = card(NeedClaimBody, CLAIM);
    buttonOf(claiming, `Claim for this sandbox`)?.click();
    await waitFor(() => expect(claiming.textContent).toContain(`held by billing`));

    answer.mutateAsync.mockRejectedValueOnce(new Error(`Only ada@acme.test can send their message on.`));
    const sending = draw(NeedRedirectBody, REDIRECT);
    buttonOf(sending, `Send on to ops as me`)?.click();
    await waitFor(() => expect(sending.textContent).toContain(`Only ada@acme.test can`));
    expect(steps).toEqual([]);
});

it.each<[Component, Subject, string]>([
    [NeedRedirectBody, { ...REDIRECT, address: `https://sandbox-cccccccccccc.sbx.test`, targetName: `elsewhere` }, `Send on to elsewhere as me`],
    [NeedRouteBody, { ...ROUTE, address: `https://sandbox-cccccccccccc.sbx.test`, targetName: `elsewhere` }, `Allow`],
])(`offers no press where the target is not among the reader's sandboxes`, (body, subject, label) => {
    expect(buttonOf(card(body, subject), label)).toBeUndefined();
});
