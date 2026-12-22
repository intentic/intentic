// needs jsdom: renders the real page. Pins that the list stays short as accounts grow, what's owed rises to the
// top, and a truncated or filtered account stays reachable, never silently dropped.
import "@intentic/testing/dom";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import type { SandboxNeed } from "@intentic/sandbox-contract/schemas/sandbox-passwords";
import type { SecretInventoryEntry, SandboxKeyring } from "@intentic/sandbox-contract/schemas/secrets";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { type SecretGroupFacts, withSecretGroups } from "@intentic/sandbox-contract/policy/secrets/secret-groups";
import { type App, computed, createApp, defineComponent, h, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";
import * as vueRouterOriginal from "vue-router";
import { RouterLinkStub } from "../../../testing/routerLinkStub";
import { guardrailsFake } from "../../../testing/guardrailsFake";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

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

let app: App | undefined;
const mount = (): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(SandboxSecrets) });
    app.component(`Icon`, IconStub);
    app.component(
        `RouterLink`,
        defineComponent({
            props: { to: String },
            setup:
                (_props, { slots }) =>
                () =>
                    h(`a`, slots[`default`]?.()),
        }),
    );
    app.directive(`tooltip`, {});
    app.mount(el);
    return el;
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
// A row's own disclosure: the button holding the key, which is the only aria-expanded on the page.
const disclosures = (el: HTMLElement): HTMLButtonElement[] => [...el.querySelectorAll<HTMLButtonElement>(`button[aria-expanded]`)];

beforeEach(() => {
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
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

it(`folds a long group to its first rows, so every group's head stays in view`, () => {
    const el = mount();
    expect(text(el)).toContain(`Accounts`);
    expect(text(el)).toContain(`Show 13 more`);
    expect(text(el)).toContain(`Connections`);
    expect(text(el)).toContain(`github`);
    expect(text(el)).not.toContain(`radarsuspam8`);
});

// (2026-12-16) Sections are what the secrets are for, not where they are stored: a stack's names under the stack, and one
// API's tokens together whatever they are called.
it(`lists secrets under the stack they are granted to and the service they go to`, () => {
    const anthropic = (key: string): SecretInventoryEntry => entry({ key, kind: `env`, hosts: { guard: true, list: [`api.anthropic.com`], source: `owner` } });
    inventory.value = grouped([entry({ key: `DB_URL`, kind: `env` }), entry({ key: `REDIS_URL`, kind: `env` }), anthropic(`LLM_KEY`), anthropic(`CODE_TOKEN`)], {
        stacks: [{ stack: `shop-api`, secrets: [`DB_URL`, `REDIS_URL`] }],
    });
    const el = mount();
    const heads = [...el.querySelectorAll<HTMLElement>(`[data-secret-group]`)].map((group) => group.getAttribute(`data-secret-group`));
    expect(heads).toEqual([`#anthropic.com`, `#shop-api`]);
    const all = text(el);
    expect(all.indexOf(`shop-api`)).toBeLessThan(all.indexOf(`DB_URL`));
    expect(all.indexOf(`anthropic.com`)).toBeLessThan(all.indexOf(`LLM_KEY`));
});

it(`says one group's same debt once, and opens its rows in place when pressed`, async () => {
    inventory.value = grouped(IDENTITIES.map((id) => ({ ...credential(id), tooShort: [`${id}/password`] })));
    const el = mount();
    const cluster = el.querySelector<HTMLElement>(`[data-secret-cluster]`);
    expect(cluster?.textContent).toContain(`Accounts`);
    expect(cluster?.textContent).toContain(`16 · too short to hide from the model`);
    expect(text(el)).not.toContain(`radarsuspam7`);
    cluster?.click();
    await nextTick();
    expect(text(el)).toContain(`radarsuspam7`);
});

it(`shows every capability credential while there are few enough to read`, () => {
    inventory.value = inventory.value.filter((secret) => secret.kind !== `capability` || !secret.key.startsWith(`radarsuspam`));
    const el = mount();
    expect(moreAccountsToggle(el)).toBeNull();
    expect(text(el)).toContain(`github`);
});

it(`hides AI provider accounts entirely`, () => {
    const el = mount();
    expect(text(el)).not.toContain(`Claude · you@example.com`);
    expect(text(el)).not.toContain(`AI providers`);
});

it(`pins what is owed above everything, instead of a banner counting it`, () => {
    const el = mount();
    const heading = text(el).indexOf(`Needs attention`);
    expect(heading).toBeGreaterThanOrEqual(0);
    expect(text(el)).toContain(`ROOT_PASSWORD`);
    expect(heading).toBeLessThan(text(el).indexOf(`ROOT_PASSWORD`));
    expect(text(el).indexOf(`ROOT_PASSWORD`)).toBeLessThan(text(el).indexOf(`SMTP_PASSWORD`));
});

it(`names a credential by its account and its address, not by the key alone`, async () => {
    const el = mount();
    moreAccountsToggle(el)?.click();
    await nextTick();
    expect(text(el)).toContain(`radarsuspam7@gmail.com`);
});

it(`reaches every matching account while something is looked for`, async () => {
    const el = mount();
    await type(filterField(el), `radarsuspam7`);
    expect(text(el)).toContain(`radarsuspam7`);
    expect(text(el)).not.toContain(`radarsuspam8`);
    expect(moreAccountsToggle(el)).toBeNull();
});

it(`expands the account list when the toggle is pressed`, async () => {
    const el = mount();
    moreAccountsToggle(el)?.click();
    await nextTick();
    expect(text(el)).toContain(`radarsuspam8`);
    expect(text(el)).toContain(`Show less`);
});

it(`says so when a filter matches nothing, rather than showing an empty tab`, async () => {
    const el = mount();
    await type(filterField(el), `nothing-by-this-name`);
    expect(text(el)).toContain(`Nothing matches that filter`);
});

// DOM assertions pin the shrink/wrap contract; actual pane geometry is checked in the source-backed demo.
it(`keeps the add-secret fields and actions separate, labelled and usable when the form opens`, async () => {
    const el = mount();
    const add = [...el.querySelectorAll<HTMLButtonElement>(`button`)].find((button) => button.textContent?.includes(`Add a secret`))!;
    add.click();
    await nextTick();

    const key = el.querySelector<HTMLInputElement>(`input[placeholder="KEY_NAME"]`)!;
    const value = el.querySelector<HTMLInputElement>(`input[type="password"]`)!;
    expect(key.getAttribute(`aria-label`)).toBe(key.getAttribute(`placeholder`));
    expect(value.getAttribute(`aria-label`)).toBe(value.getAttribute(`placeholder`));
    expect(key.classList.contains(`min-w-0`)).toBe(true);
    expect(key.parentElement?.classList.contains(`flex-col`)).toBe(true);
    expect(value.classList.contains(`min-w-0`)).toBe(true);
    expect(value.parentElement?.classList.contains(`flex-wrap`)).toBe(true);

    const save = [...el.querySelectorAll<HTMLButtonElement>(`button`)].find((button) => button.textContent?.trim() === `Save`)!;
    expect(save.disabled).toBe(true);
    await type(key, `RESPONSIVE_DEMO_KEY`);
    await type(value, `test-value`);
    expect(save.disabled).toBe(false);

    el.querySelector<HTMLButtonElement>(`button[aria-label="Show value"]`)!.click();
    await nextTick();
    expect(value.type).toBe(`text`);
    expect(value.value).toBe(`test-value`);
    el.querySelector<HTMLButtonElement>(`button[aria-label="Hide value"]`)!.click();
    await nextTick();
    expect(value.type).toBe(`password`);

    const cancel = [...el.querySelectorAll<HTMLButtonElement>(`button`)].find((button) => button.textContent?.trim() === `Cancel`)!;
    cancel.click();
    await nextTick();
    expect(el.querySelector(`input[type="password"]`)).toBeNull();
});

it(`keeps one row open at a time, so a list being scanned cannot grow under the pointer`, async () => {
    const el = mount();
    const rows = disclosures(el);
    rows[0]?.click();
    await nextTick();
    expect(disclosures(el).filter((row) => row.getAttribute(`aria-expanded`) === `true`)).toHaveLength(1);
    rows[1]?.click();
    await nextTick();
    expect(disclosures(el).filter((row) => row.getAttribute(`aria-expanded`) === `true`)).toHaveLength(1);
});

// A secret kept in a keyring on one of the owner's computers is neither the sandbox's nor a connection's: a group of its own,
// named by the computer and the share, beside the keyrings themselves.
it(`gathers secrets kept on the owner's computers in a group of their own, beside their keyrings`, () => {
    inventory.value = grouped([
        ...inventory.value,
        entry({
            key: `VPN_PASSWORD`,
            kind: `device`,
            storedAt: `the keyring on rog`,
            revealable: false,
            device: { machine: `rog`, mode: `while-here`, online: true, locked: false, source: `keyring` },
        }),
    ]);
    keyrings.value = [
        { machine: `rog`, online: true, locked: false, shared: 1, sync: { fingerprint: `AB12 CD34`, peers: [`omen`] } },
        { machine: `omen`, online: false, shared: 0 },
    ];
    const el = mount();
    const all = text(el);
    expect(el.querySelector(`[data-secret-group="@computers"]`)?.textContent).toContain(`VPN_PASSWORD`);
    expect(all).toContain(`rog · while you're at the computer`);
    expect(all.indexOf(`Computers`)).toBeLessThan(all.indexOf(`VPN_PASSWORD`));
    expect(all).toContain(`Keyrings on your computers`);
    expect(all).toContain(`Shared here: 1 · Paired with omen`);
    expect(all).toContain(`Offline`);
    // One answers now, and pairing needs two that do.
    expect([...el.querySelectorAll(`button`)].some((button) => button.textContent?.trim() === `Pair`)).toBe(false);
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

it(`draws no keyring group in a sandbox no computer keeps anything for`, () => {
    const el = mount();
    expect(el.querySelector(`[data-secret-group="@computers"]`)).toBeNull();
    expect(text(el)).not.toContain(`Keyrings on your computers`);
});
