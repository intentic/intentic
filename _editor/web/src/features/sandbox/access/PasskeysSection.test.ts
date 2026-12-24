// The Passkeys group on the Access tab: whose passkeys are listed, how one is added (and the upgraded session kept),
// and the owner's require switch with the recovery codes it hands out once.
import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { computed, nextTick, ref } from "vue";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { namedSandboxRpc } from "../../../testing/sandboxRpcFake";
import { mounting } from "../../../testing/mounting";

const draw = mounting();

// Import chain touches a media query (UI barrel's useDevice) at module eval; hence jsdom.

const OWN = {
    id: `own-1`,
    email: `owner@example.com`,
    label: `work laptop`,
    rpId: `app.test`,
    createdAt: Date.parse(`2026-09-01T00:00:00Z`),
    backedUp: true,
};
const THEIRS = {
    id: `member-1`,
    email: `member@example.com`,
    label: `phone`,
    rpId: `app.test`,
    createdAt: Date.parse(`2026-09-02T00:00:00Z`),
    backedUp: false,
};

const state = {
    list: { passkeys: [] as unknown[], required: false, recovery: undefined as { remaining: number } | undefined },
    calls: [] as { procedure: string; input?: unknown }[],
    adopted: [] as unknown[],
    supported: true,
    // What the list read throws instead of answering, when set.
    listFails: undefined as Error | undefined,
};

// allow(editor-module-mock): the section reads and presses through the plain client of the sandbox on screen; only the daemon stands in.
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({
    sandboxRpc: namedSandboxRpc(async (procedure, input) => {
        state.calls.push({ procedure, input });
        switch (procedure) {
            case `passkeys.list`:
                if (state.listFails !== undefined) {
                    throw state.listFails;
                }
                return state.list;
            case `passkeys.registerOptions`:
                return { rp: { id: `app.test` }, challenge: `AQ` };
            case `passkeys.register`:
                return { passkey: OWN, session: { token: `sess-up`, expiresAt: 1, email: `owner@example.com` } };
            case `passkeys.setPolicy`: {
                const { required } = input as { required: boolean };
                return required ? { required, codes: [`abcde-fghjk-mnpqr-stuvw`, `bcdef-ghjkm-npqrs-tuvwx`] } : { required };
            }
            default:
                return { ok: true };
        }
    }),
}));
jest.doMock(`../../../client/session/passkeySignIn`, () => ({
    browserSupportsPasskeys: () => state.supported,
    createPasskey: async (options: { challenge: string }) => ({
        id: `new`,
        rawId: `new`,
        type: `public-key`,
        response: { clientDataJSON: options.challenge, attestationObject: `AA` },
    }),
}));
jest.doMock(`../../../client/session/sandboxSession`, () => ({ useSandboxSession: () => ({ adoptSession: (...args: unknown[]) => state.adopted.push(args) }) }));
jest.doMock(`../../../client/auth/useAuth`, () => ({ useAuth: () => ({ user: ref({ email: `owner@example.com` }) }) }));
const role = ref<`owner` | `viewer`>(`owner`);
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ active: computed(() => ({ id: `s1`, name: `work`, tier: role.value })) }) }));

const { default: PasskeysSection } = await import("./PasskeysSection.vue");
const { forgetOperations } = await import("../../../workbench/operations/operations");

const mount = async (): Promise<void> => {
    draw(PasskeysSection, {}, { plugins: [(app) => app.use(PrimeVue)] });
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
};

const shown = (): string => document.body.textContent ?? ``;
const buttonLabelled = (label: string): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === label);
const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
};

afterEach(() => {
    state.list = { passkeys: [], required: false, recovery: undefined };
    state.calls = [];
    state.adopted = [];
    state.supported = true;
    state.listFails = undefined;
    role.value = `owner`;
    forgetOperations();
});

it(`adds a passkey through the ceremony, sends the label, and keeps the upgraded session`, async () => {
    await mount();
    // An account with no passkey yet: the list says nothing, so the form is the whole empty state, and the label
    // the ceremony below adds cannot already be on screen.
    expect(buttonLabelled(`Add a passkey`)?.disabled).toBe(false);
    expect(shown()).not.toContain(`work laptop`);

    const field = document.body.querySelector(`input[type=text]`) as HTMLInputElement;
    field.value = `  work laptop `;
    field.dispatchEvent(new Event(`input`));
    await nextTick();
    document.body.querySelector(`form`)?.dispatchEvent(new Event(`submit`));
    await settle();
    await settle();

    expect(state.calls.find((call) => call.procedure === `passkeys.register`)?.input).toEqual({
        response: { id: `new`, rawId: `new`, type: `public-key`, response: { clientDataJSON: `AQ`, attestationObject: `AA` } },
        label: `work laptop`,
    });
    expect(state.adopted).toEqual([[`s1`, { token: `sess-up`, expiresAt: 1, email: `owner@example.com` }]]);
});

it(`the owner's require switch needs a passkey of their own, then hands out the codes once`, async () => {
    await mount();
    // cea5b261a ("fix: redundant texts") deleted the sentence that spelled this out, so the disabled switch — still
    // labelled as the affordance to turn requiring ON, beside an `optional` state — is the whole refusal now.
    expect(buttonLabelled(`Require a passkey`)?.disabled).toBe(true);
    document.body.innerHTML = ``;

    state.list = { passkeys: [OWN], required: false, recovery: undefined };
    await mount();
    const require = buttonLabelled(`Require a passkey`);
    expect(require?.disabled).toBe(false);
    // The daemon reads back as required once the switch lands, as the real one would.
    state.list = { passkeys: [OWN], required: true, recovery: { remaining: 8 } };
    require?.click();
    await settle();
    await settle();

    expect(state.calls.find((call) => call.procedure === `passkeys.setPolicy`)?.input).toEqual({ required: true });
    expect(shown()).toContain(`Save these now.`);
    expect(shown()).toContain(`8 unused`);
    expect(buttonLabelled(`Stop requiring`)?.disabled).toBe(false);

    // Shown once and never again, so stepping away to a password manager must not lose them: the section opened
    // again still has them, until the owner says they are saved.
    document.body.innerHTML = ``;
    await mount();
    expect(shown()).toContain(`abcde-fghjk-mnpqr-stuvw`);
    buttonLabelled(`Done`)?.click();
    await settle();
    expect(shown()).not.toContain(`abcde-fghjk-mnpqr-stuvw`);
});

it(`a member sees their own passkeys and no switch`, async () => {
    role.value = `viewer`;
    state.list = { passkeys: [THEIRS], required: true, recovery: undefined };
    await mount();
    expect(shown()).toContain(`phone`);
    expect(shown()).not.toContain(`Require a passkey`);
    expect(shown()).not.toContain(`Recovery codes`);
});

it(`says the list could not be read, and draws no rule, rather than showing a sandbox that may require passkeys as "Off"`, async () => {
    state.listFails = new SandboxHttpError(500, `The passkey store is unreadable.`);
    await mount();
    expect(shown()).toContain(`Couldn't read this sandbox's passkeys.`);
    expect(shown()).toContain(`The passkey store is unreadable.`);
    expect(buttonLabelled(`Require a passkey`)).toBeUndefined();
});
