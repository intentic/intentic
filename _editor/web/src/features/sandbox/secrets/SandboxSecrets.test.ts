// The Secrets page, mounted whole.
import "@intentic/testing/dom";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import type { SandboxNeed } from "@intentic/sandbox-contract/schemas/sandbox-passwords";
import type { SecretInventoryEntry, SandboxKeyring } from "@intentic/sandbox-contract/schemas/secrets";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { type SecretGroupFacts, withSecretGroups } from "@intentic/sandbox-contract/policy/secrets/secret-groups";
import { mayLeave } from "@intentic/ui";
import PrimeVue from "primevue/config";
import { computed, defineComponent, h, nextTick, ref } from "vue";
import * as vueRouterOriginal from "vue-router";
import { RouterLinkStub } from "../../../testing/routerLinkStub";
import { guardrailsFake } from "../../../testing/guardrailsFake";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { mounting } from "../../../testing/mounting";

const draw = mounting();

// Import chain touches window.matchMedia (@intentic/ui useDevice) and window.env (environment.ts) at import time.

const inventory = ref<SecretInventoryEntry[]>([]);
jest.doMock(`../../../models/capabilities/useSecrets`, () => ({
    useSecretInventory: () => ({
        inventory,
        loaded: computed(() => ({ state: `ready`, data: { entries: inventory.value }, refreshing: false, refreshError: undefined })),
        refreshInventory: () => {},
    }),
    useSecrets: () => ({ set: { mutateAsync: jest.fn() }, remove: { mutateAsync: jest.fn() } }),
    useSecretHosts: () => ({ setHosts: { mutateAsync: jest.fn() } }),
    useSecretGroup: () => ({ setGroup: { mutateAsync: jest.fn() } }),
    useSecretPrograms: () => ({ programsFor: () => undefined, setPrograms: { mutateAsync: jest.fn() } }),
    useCredentialPolicy: () => ({ setPolicy: { mutateAsync: jest.fn() } }),
    // Nothing gated, and a reader who does not run secrets: keeps these cases about which rows show and how they're
    // named. Gate behavior itself is asserted in secretRows.test.ts.
    useCredentialGates: () => ({
        gates: ref([]),
        gateFor: () => undefined,
        approverChoices: ref([]),
        namesEveryone: ref(false),
        runsSecrets: ref(false),
        setGate: { mutateAsync: jest.fn() },
        removeGate: { mutateAsync: jest.fn() },
    }),
    useRunsSecrets: () => ref(false),
    reveal: jest.fn(),
}));

// The guardrails in Comfort with nothing set apart, read by a person who may not change them: the page's row over every
// secret, and each open row's own, read as their answers.
const guardrails = guardrailsFake();
guardrails.canSet.value = false;
jest.doMock(`../../../models/sandbox/guardrails/useGuardrails`, () => ({ useGuardrails: () => guardrails.model() }));

// No keyring anywhere unless a case gives the sandbox some: the view most sandboxes have.
const keyrings = ref<SandboxKeyring[]>([]);
jest.doMock(`../../capabilities/connect/secrets/useKeyrings`, () => ({
    useKeyrings: () => ({
        keyrings,
        online: computed(() => keyrings.value.filter((keyring) => keyring.online)),
        pair: { mutateAsync: jest.fn() },
    }),
    useKeyringList: () => ({ keyrings, online: computed(() => keyrings.value.filter((keyring) => keyring.online)) }),
    useTypeInto: () => ({ typeInto: { mutateAsync: jest.fn() } }),
}));

// No agent waits on a credential unless a case says so.
const needs = ref<SandboxNeed[]>([]);
jest.doMock(`./useWants`, () => ({ useWants: () => ({ needs }) }));

const capabilities = ref<CapabilitySummary[]>([]);
jest.doMock(`../../../models/capabilities/useCapabilities`, () => ({
    useCapabilities: () => ({ capabilities }),
    useCapabilitySecret: () => ({ mutateAsync: jest.fn() }),
}));

const extensions = ref<ExtensionSummary[]>([]);
jest.doMock(`../../../models/extensions/useExtensions`, () => ({ useExtensions: () => ({ enabled: extensions }) }));

// Reached only by generating a value, which nothing here presses: faked because the client has no environment here.
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc() }));

// The two "Manage..." controls are links now, so the mock carries a stand-in for them. No `?add=` on the address: the
// page arrives with the add row folded, as from the rail.
jest.doMock(`vue-router`, () => ({
    ...vueRouterOriginal,
    useRouter: () => ({ push: jest.fn() }) as never,
    useRoute: () => ({ query: {} }) as never,
    RouterLink: RouterLinkStub as never,
}));

const { default: SandboxSecrets } = await import("./SandboxSecrets.vue");

const entry = (over: Partial<SecretInventoryEntry> & Pick<SecretInventoryEntry, `key` | `kind`>): SecretInventoryEntry => ({
    status: `set`,
    storedAt: `the sandbox`,
    revealable: true,
    ...over,
});

const capability = (id: string, kind: string, config: Record<string, string> = {}): CapabilitySummary =>
    ({ id, kind, status: { state: `active` }, config }) as CapabilitySummary;

const credential = (id: string): SecretInventoryEntry =>
    entry({ key: id, kind: `capability`, status: `connected`, storedAt: `.intentic/config/capabilities.json` });

// Mirrors a real sandbox: sixteen identities, three connectors, a handful of real secrets.
const IDENTITIES = Array.from({ length: 16 }, (_, index) => `radarsuspam${index + 2}`);

const mount = (): HTMLElement => {
    return draw(SandboxSecrets, {}, { plugins: [(app) => app.use(PrimeVue).component(
        `RouterLink`,
        defineComponent({
            props: { to: String },
            setup:
                (_props, { slots }) =>
                () =>
                    h(`a`, slots[`default`]?.()),
        }),
    )] });
};

// The inventory as the daemon answers it: each entry filed under its group by the daemon's own rule, over the kinds of
// the connections the case lists.
const grouped = (entries: readonly SecretInventoryEntry[], facts: SecretGroupFacts = {}): SecretInventoryEntry[] =>
    withSecretGroups(entries, { kinds: new Map(capabilities.value.map((held) => [held.id, held.kind as never])), ...facts });

const text = (el: HTMLElement): string => el.textContent ?? ``;
const moreAccountsToggle = (el: HTMLElement): HTMLElement | null => {
    const all = ([...el.querySelectorAll(`*`)] as HTMLElement[]).filter((node) => /Show \d+ more/u.test(node.textContent ?? ``));
    // Deepest matching element renders the toggle; the click bubbles up to the Row's handler.
    return all.at(-1) ?? null;
};
const filterField = (el: HTMLElement): HTMLInputElement => el.querySelector<HTMLInputElement>(`input[type="search"], input`)!;
const type = async (field: HTMLInputElement, value: string): Promise<void> => {
    field.value = value;
    field.dispatchEvent(new Event(`input`));
    await nextTick();
};

beforeEach(() => {
    // The tab, the filter and the open row of the last test are kept, as a reader's are.
    localStorage.clear();
    capabilities.value = [
        ...IDENTITIES.map((id) => capability(id, `identity`, { email: `${id}@gmail.com` })),
        capability(`github`, `cli`, { provider: `github` }),
        capability(`discord`, `cli`, { provider: `discord` }),
        capability(`komodo`, `cli`, { provider: `komodo` }),
    ];
    extensions.value = [];
    inventory.value = grouped([
        entry({ key: `ROOT_PASSWORD`, kind: `env`, tooShort: [`ROOT_PASSWORD`] }),
        entry({ key: `SMTP_PASSWORD`, kind: `env` }),
        ...IDENTITIES.map(credential),
        credential(`github`),
        credential(`discord`),
        credential(`komodo`),
        entry({ key: `claude:a1`, kind: `provider`, label: `Claude · you@example.com`, status: `connected`, revealable: false }),
    ]);
});

afterEach(() => {
    keyrings.value = [];
    needs.value = [];
});

it(`hides AI provider accounts entirely`, () => {
    const el = mount();
    expect(text(el)).not.toContain(`Claude · you@example.com`);
    expect(text(el)).not.toContain(`AI providers`);
});

it(`reaches every matching account while something is looked for`, async () => {
    const el = mount();
    await type(filterField(el), `radarsuspam7`);
    expect(text(el)).toContain(`radarsuspam7`);
    expect(text(el)).not.toContain(`radarsuspam8`);
    expect(moreAccountsToggle(el)).toBeNull();
});

// What an agent asked the owner's computers for by place and nobody answered yet: a turn waits on it, so it leads "Needs
// attention", says where the answer waits, and opens Passwords there, on its Requests. One already answered is not drawn.
it(`leads Needs attention with the credentials agents asked for and still wait on`, () => {
    const at = Date.now() - 60_000;
    needs.value = [
        { id: `n1`, origin: { kind: `site`, host: `dashboard.stripe.com` }, username: `ada@acme.dev`, detail: `Check last night's refunds`, machine: `rog`, state: `pending`, at },
        { id: `n2`, origin: { kind: `program`, program: `FortiClient.exe`, label: `FortiClient VPN` }, detail: `Reach GitLab`, machine: `rog`, state: `allowed`, name: `VPN`, at },
    ];
    const el = mount();
    const all = text(el);
    expect(all).toContain(`dashboard.stripe.com as ada@acme.dev`);
    expect(all).toContain(`Check last night's refunds`);
    expect(all).toContain(`Waiting for your answer in Passwords on rog`);
    expect(all).not.toContain(`FortiClient VPN`);
    expect(all.indexOf(`Needs attention`)).toBeLessThan(all.indexOf(`dashboard.stripe.com`));
    expect(all.indexOf(`dashboard.stripe.com`)).toBeLessThan(all.indexOf(`ROOT_PASSWORD`));
    expect(el.querySelector(`[data-secret-want] a[href="intentic://passwords?view=requests"]`)).not.toBeNull();
});

// Passwords is the desktop app's: nothing on a phone hears its link, and pressing it there did nothing (2026-12-26).
it(`offers no way into Passwords on a phone, and still says where the answer waits`, () => {
    needs.value = [{ id: `n1`, origin: { kind: `site`, host: `dashboard.stripe.com` }, username: `ada@acme.dev`, detail: ``, machine: `rog`, state: `pending`, at: Date.now() }];
    const said = Object.getOwnPropertyDescriptor(navigator, `userAgent`);
    Object.defineProperty(navigator, `userAgent`, { configurable: true, value: `Mozilla/5.0 (Linux; Android 16; SM-S928B) Mobile Safari/537.36` });
    try {
        const el = mount();
        expect(text(el)).toContain(`Waiting for your answer in Passwords on rog`);
        expect(el.querySelector(`[data-open-passwords]`)).toBeNull();
    } finally {
        if (said === undefined) {
            Reflect.deleteProperty(navigator, `userAgent`);
        } else {
            Object.defineProperty(navigator, `userAgent`, said);
        }
    }
});

// Leaving a half-written secret threw both boxes away without a word (2026-12-26). The name is kept for the next visit; the
// value is kept nowhere, so leaving with one typed asks first.
it(`keeps the name of a secret being added, asks before its value is left, and stores the value nowhere`, async () => {
    const el = mount();
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `Add a secret`)?.click();
    await nextTick();
    const name = el.querySelector<HTMLInputElement>(`input[aria-label="KEY_NAME"]`);
    if (name === null) {
        throw new Error(`the add form has no box for the name`);
    }
    await type(name, `STRIPE_KEY`);
    expect(mayLeave()).toBe(true);

    const value = el.querySelector<HTMLInputElement>(`input[type="password"]`);
    if (value === null) {
        throw new Error(`the add form has no box for the value`);
    }
    await type(value, `sk_live_123`);
    const answer = mayLeave();
    expect(answer).not.toBe(true);
    await nextTick();
    [...document.querySelectorAll<HTMLButtonElement>(`[role="dialog"] button, [role="alertdialog"] button`)].find((button) => button.textContent?.trim() === `Leave`)?.click();
    expect(await answer).toBe(true);
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).toContain(`STRIPE_KEY`);
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(`sk_live_123`);
});
