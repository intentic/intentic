//
// AN OPEN SECRET, READ AS ANSWERS: its value, its last use and where it lives on one side, and when it asks first on the
// other (who releases it, where it may go, what it may be typed into), each as a word or two with nothing to fill in at
// rest. Every answer is where it is changed, in a panel hanging off it with its own Save. The approval panel's three
// states are pinned because the first one once went missing where nobody could see it: an owner on a fresh sandbox
// asked for a named approver, watched nothing happen, and concluded the feature had no way to name anybody.
import "@intentic/testing/dom";
import { computed, nextTick, ref } from "vue";
import type { CredentialGate, SandboxKeyring } from "@intentic/sandbox-contract/schemas/secrets";
import type { SecretRow } from "../../../sandbox/secrets/secretRows";
import { guardrailsFake } from "../../../../testing/guardrailsFake";
import { secretMounting, SecretPopoverStub, settled } from "../../../../testing/secretPopover";

const setGate = { mutateAsync: jest.fn(async () => undefined) };
const removeGate = { mutateAsync: jest.fn(async () => undefined) };
const approverChoices = ref<string[]>([]);
// Whether the reader runs secrets (the owner, Full access, or someone given Secrets), which is what reads a value out
// and changes a rule; and whether they read the roster (People and access), which is what lists everybody to name.
const runsSecrets = ref(true);
const namesEveryone = ref(true);
const stored = ref<CredentialGate | undefined>(undefined);
const regenerate = { mutateAsync: jest.fn(async (key: string) => ({ key, length: 43, stored: `sandbox` })) };

jest.doMock(`vue-router`, () => ({ RouterLink: { template: `<a><slot /></a>` }, routeLocationKey: Symbol(`route`) }));
jest.doMock(`../../../../models/capabilities/useSecrets`, () => ({
    reveal: jest.fn(),
    useSecrets: () => ({ remove: { mutateAsync: jest.fn() }, regenerate }),
    useSecretHosts: () => ({ setHosts: { mutateAsync: jest.fn() } }),
    useSecretPrograms: () => ({ programsFor: () => undefined, setPrograms: { mutateAsync: jest.fn() } }),
    useCredentialPolicy: () => ({ setPolicy: { mutateAsync: jest.fn() } }),
    useCredentialGates: () => ({
        gates: ref([]),
        gateFor: (subject: string) => (stored.value?.subject === subject ? stored.value : undefined),
        approverChoices,
        namesEveryone,
        runsSecrets,
        setGate,
        removeGate,
    }),
    useRunsSecrets: () => runsSecrets,
}));

// The keyrings this sandbox reaches: none unless a case gives it some, which is a sandbox with no Type into… at all.
const keyrings = ref<SandboxKeyring[]>([]);
jest.doMock(`./useKeyrings`, () => ({
    useKeyringList: () => ({ keyrings, online: computed(() => keyrings.value.filter((keyring) => keyring.online)) }),
    useTypeInto: () => ({ typeInto: { mutateAsync: jest.fn() } }),
}));

jest.doMock(`./SecretPopover.vue`, () => ({ default: SecretPopoverStub }));

// The guardrails, in Comfort unless a case sets one secret apart: what a guarded secret answers anywhere off its list.
const guardrails = guardrailsFake();
jest.doMock(`../../../../models/sandbox/guardrails/useGuardrails`, () => ({ useGuardrails: () => guardrails.model() }));

const { default: SecretEntryRow } = await import("./SecretEntryRow.vue");

const ROW: SecretRow = {
    entry: { key: `DATABASE_URL`, kind: `env`, status: `set`, storedAt: `the sandbox`, revealable: true },
    group: `yours`,
    title: `DATABASE_URL`,
    mono: true,
    detail: ``,
    icon: `key`,
    attention: false,
    editable: true,
    removable: true,
    gateSubject: `DATABASE_URL`,
    mountedForTurn: false,
    typeable: true,
    programsHere: true,
    haystack: `database_url`,
};

const mountSecret = secretMounting();
const mount = (row: SecretRow = ROW, expanded = true) => mountSecret(SecretEntryRow, { row, expanded });

const APPROVAL = `button[aria-label^="Change who releases it"]`;

beforeEach(() => {
    setGate.mutateAsync.mockClear();
    removeGate.mutateAsync.mockClear();
    runsSecrets.value = true;
    namesEveryone.value = true;
    keyrings.value = [];
});

it("opens onto named people with the owner already picked, and saves them only on Save", async () => {
    approverChoices.value = [`owner@x.com`, `bob@x.com`];
    stored.value = undefined;
    const { el, press, choose, save } = mount();
    await press(APPROVAL);
    expect(el.innerHTML).not.toContain(`Who can release it`);
    await choose(`Named people`);
    expect(el.innerHTML).toContain(`Who can release it`);
    const owner = [...el.querySelectorAll<HTMLButtonElement>(`button[aria-pressed]`)].find((chip) => chip.textContent?.includes(`owner@x.com`));
    expect(owner?.getAttribute(`aria-pressed`)).toBe(`true`);
    // Two names on the roster: no nudge toward Access.
    expect(el.innerHTML).not.toContain(`Open Access`);
    expect(setGate.mutateAsync).not.toHaveBeenCalled();
    await save();
    expect(setGate.mutateAsync).toHaveBeenCalledWith({ subject: `DATABASE_URL`, kind: `secret`, approvers: [`owner@x.com`], scope: `use` });
});

it("still opens with nobody to name, says so, and will not save an empty list", async () => {
    approverChoices.value = [];
    stored.value = undefined;
    const { el, press, choose, button } = mount();
    await press(APPROVAL);
    await choose(`Named people`);
    expect(el.innerHTML).toContain(`Nobody can be named yet`);
    expect(el.innerHTML).toContain(`Open Access`);
    expect(el.innerHTML).toContain(`Name at least one person.`);
    expect(button(`Save`).disabled).toBe(true);
    // Going back to nobody with nothing stored is a change of mind, not a removal the daemon hears about.
    await choose(`Not needed`);
    expect(button(`Save`).disabled).toBe(true);
    expect(removeGate.mutateAsync).not.toHaveBeenCalled();
});

it("reads a stored gate as its approvers, and asking nobody removes it", async () => {
    approverChoices.value = [`owner@x.com`];
    stored.value = { subject: `DATABASE_URL`, kind: `secret`, approvers: [`owner@x.com`], scope: `use` };
    const { el, press, choose, save } = mount();
    expect(el.textContent).toContain(`owner@x.com`);
    expect(el.textContent).toContain(`Each use asks again`);
    await press(APPROVAL);
    await choose(`Not needed`);
    await save();
    expect(removeGate.mutateAsync).toHaveBeenCalledWith(`DATABASE_URL`);
});

// Somebody given Secrets below Full access reads no roster: the people to name are themselves and whoever a gate
// already names, so one can be taken off, and the panel says why nobody else is offered rather than sending them to
// Access, where they could not add anyone.
it("offers someone who runs secrets but not people themselves and the names already on a gate", async () => {
    namesEveryone.value = false;
    approverChoices.value = [`helper@x.com`, `owner@x.com`];
    stored.value = { subject: `DATABASE_URL`, kind: `secret`, approvers: [`owner@x.com`], scope: `use` };
    const { el, press, save } = mount();
    await press(APPROVAL);
    const chips = [...el.querySelectorAll<HTMLButtonElement>(`button[aria-pressed]`)].filter((chip) => chip.textContent?.includes(`@`));
    expect(chips.map((chip) => chip.textContent?.trim())).toEqual([`helper@x.com`, `owner@x.com`]);
    expect(el.innerHTML).toContain(`Only you and the people already named`);
    expect(el.innerHTML).not.toContain(`Open Access`);
    // Untoggling the owner and naming oneself saves exactly that.
    chips[1]?.click();
    chips[0]?.click();
    await nextTick();
    await save();
    expect(setGate.mutateAsync).toHaveBeenCalledWith({ subject: `DATABASE_URL`, kind: `secret`, approvers: [`helper@x.com`], scope: `use` });
});

it("shows anyone who does not run secrets the same answers, with nothing to press", () => {
    runsSecrets.value = false;
    approverChoices.value = [`owner@x.com`];
    stored.value = { subject: `DATABASE_URL`, kind: `secret`, approvers: [`owner@x.com`], scope: `conversation` };
    const { el } = mount();
    expect(el.querySelector(APPROVAL)).toBeNull();
    expect(el.textContent).toContain(`owner@x.com`);
    expect(el.textContent).toContain(`One release covers a conversation`);
    expect(el.textContent).toContain(`The owner, Full access, or someone given Secrets changes these.`);
    expect(el.querySelector(`button[aria-label^="Change where it may go"]`)).toBeNull();
    expect(el.querySelector(`button[aria-label^="Change what it may be typed into"]`)).toBeNull();
});

// The daemon reveals a value to whoever runs secrets (secrets.routes.ts `mayReveal`): the owner, Full access, or someone
// given Secrets. The button used to say "owner only" to the maintainer it worked for, and stood pressable for a
// collaborator it refused.
const revealButton = (el: HTMLElement): HTMLButtonElement | null => el.querySelector<HTMLButtonElement>(`button[aria-label^="Reveal value"]`);

it("lets someone who runs secrets reveal a value beside it, and names who may", () => {
    const { el } = mount();
    expect(revealButton(el)?.disabled).toBe(false);
    expect(revealButton(el)?.getAttribute(`aria-label`)).toBe(`Reveal value (whoever manages Secrets)`);
    expect(el.textContent).not.toContain(`changes these`);
});

it("keeps the value shut for someone who does not run secrets, whom the daemon would refuse, and says who may see it", () => {
    runsSecrets.value = false;
    const open = mount();
    expect(revealButton(open.el)).toBeNull();
    expect(open.el.textContent).toContain(`Only the owner, Full access, or someone given Secrets can see it`);
    const closed = mount(ROW, false);
    expect(revealButton(closed.el)?.disabled).toBe(true);
});

// A gated value is read out to its approvers alone, whoever else runs secrets; the inventory says so as `revealable`.
it("says a gated value is its approvers' to see, for someone who runs secrets but is not one", () => {
    const gated = { subject: `DATABASE_URL`, kind: `secret` as const, approvers: [`owner@x.com`], scope: `use` as const };
    stored.value = gated;
    const { el } = mount({ ...ROW, entry: { ...ROW.entry, revealable: false, gate: { approvers: gated.approvers, scope: gated.scope } } });
    expect(revealButton(el)).toBeNull();
    expect(el.textContent).toContain(`Only its approvers can see it`);
});

// A KEYRING'S OWN ENTRY, kept on one of the owner's computers: this sandbox holds a pointer, so its row offers nothing
// that would read, copy or set a value, and its rules are the keyring's, read here with the command that changes them.
const DEVICE_ROW: SecretRow = {
    entry: {
        key: `VPN_PASSWORD`,
        kind: `device`,
        status: `set`,
        storedAt: `the keyring on rog`,
        revealable: false,
        device: { machine: `rog`, mode: `each-use`, online: true, locked: false, source: `keyring` },
        programs: { programs: [`FortiClient.exe`], packages: [], anyField: false, source: `keyring` },
        hosts: { guard: true, list: [`vpn.example.com`], source: `owner` },
        lastUse: { at: Date.now() - 60_000, lane: `device`, detail: `rog · FortiClient.exe` },
    },
    group: `device`,
    title: `VPN_PASSWORD`,
    mono: true,
    detail: `rog · asks each time`,
    icon: `desktop`,
    attention: false,
    editable: false,
    removable: false,
    gateSubject: `VPN_PASSWORD`,
    mountedForTurn: false,
    typeable: true,
    programsHere: false,
    haystack: `vpn_password`,
};

it("offers nothing that reads, copies or sets a value kept on one of the owner's computers", () => {
    const { el } = mount(DEVICE_ROW);
    expect(revealButton(el)).toBeNull();
    expect(el.querySelector(`button[aria-label="Replace value"]`)).toBeNull();
    expect(el.querySelector(`button[aria-label="Remove"]`)).toBeNull();
    expect(el.textContent).toContain(`Stays on rog, never here`);
    expect(el.textContent).toContain(`This sandbox holds only a pointer to it`);
});

it("says a value too short to hide reaches the model, and replaces one a person set only on a second press", async () => {
    regenerate.mutateAsync.mockClear();
    const { el, button } = mount({ ...ROW, attention: true, tooShort: { names: [`DATABASE_URL`], replaceable: true } });
    const text = el.querySelector(`[data-secret-too-short]`)?.textContent ?? ``;
    expect(text).toContain(`Too short to hide`);
    // Why lives behind the (i); what pressing costs shows only once it is about to be paid.
    expect(text).not.toContain(`reach the model`);
    expect(text).not.toContain(`needs the new value too`);
    button(`Replace with a random value`).click();
    await nextTick();
    expect(regenerate.mutateAsync).not.toHaveBeenCalled();
    expect(el.querySelector(`[data-secret-too-short]`)?.textContent).toContain(`Whatever checks it needs the new value too`);
    button(`Replace it now`).click();
    await settled();
    await settled();
    expect(regenerate.mutateAsync).toHaveBeenCalledWith(`DATABASE_URL`);
});
