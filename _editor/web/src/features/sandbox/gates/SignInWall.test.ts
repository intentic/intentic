// The sign-in gate's three states. Choose: Google's button in an ordinary browser, the hand-off to the real browser
// inside the desktop app (no FedCM there), and a passkey beside either once the daemon says one is registered here.
// Step-up: the passkey the sandbox requires, or the walk through adding a first one, with the owner's recovery code.
import "@intentic/testing/dom";
import type { DaemonSession } from "@intentic/sandbox-contract/schemas/system";
import { type App, createApp, h, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";
import * as vueRouterOriginal from "vue-router";
import { takeBrowserHandoffDestination } from "../../auth/browserHandoff";

// Needs jsdom: ui reads matchMedia at module scope, and environment.ts reads window.env and throws without it.

const push = jest.fn();
jest.doMock(`vue-router`, () => ({
    ...vueRouterOriginal,
    // The view the wall stands over, which its hand-off to the browser comes back to.
    // SAFETY: the wall reads nothing of the router but `push` and the current route's address.
    useRouter: () => ({ push, replace: jest.fn(), currentRoute: ref({ fullPath: `/agents` }) }) as never,
}));

// Google's gate is open unless a test closes it: that is the state the overlay exists in.
const needsSignIn = ref(true);
const renderButton = jest.fn<() => Promise<boolean>>().mockResolvedValue(true);
const cancelSignIn = jest.fn();
jest.doMock(`../../../client/auth/useGoogleIdentity`, () => ({ useGoogleIdentity: () => ({ needsSignIn, renderButton, cancelSignIn }) }));
jest.doMock(`../../../client/auth/useAuth`, () => ({ useAuth: () => ({ user: ref({ email: `owner@example.com` }) }) }));
// The sandbox the prompts below are for, as the platform lists it: its name is the card's title.
const SANDBOX = { id: `sb-1`, name: `acme-shop`, image: null, color: null };
// A sandbox still being set up unless a test says it has answered before (`lastSeenAt`).
type ActiveRow = typeof SANDBOX & { tier: string; lastSeenAt?: string | null; removedAt?: string | null };
const activeSandbox = ref<ActiveRow | undefined>({ ...SANDBOX, tier: `owner` });
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ activeSandboxId: ref(undefined), active: activeSandbox, sandboxes: ref([SANDBOX]) }),
}));

const signInThroughBrowser = jest.fn();
const desktopVersion = jest.fn<() => string | undefined>();
jest.doMock(`../../../app/environments/desktop`, () => ({
    DESKTOP_SIGN_IN_LINK: `intentic://signin`,
    desktopVersion: () => desktopVersion(),
    openDesktopLink: jest.fn(),
    signInThroughBrowser: () => signInThroughBrowser(),
}));

// The ceremonies are the browser's WebAuthn calls plus the daemon; here they answer whatever the test says.
const SESSION: DaemonSession = { token: `sess-passkey`, expiresAt: 4_102_444_800_000, email: `owner@example.com` };
const supportsPasskeys = jest.fn(() => true);
const signInWithPasskey = jest.fn<() => Promise<DaemonSession>>();
// The ceremonies' seams, typed as the gate calls them: the target, the step-up's bearer, and what was typed.
const registerPasskey = jest.fn<(target: unknown, bearer: () => Promise<string>, label: string | undefined) => Promise<{ passkey: unknown; session?: DaemonSession }>>();
const recoverWithCode = jest.fn<(target: unknown, bearer: () => Promise<string>, code: string) => Promise<DaemonSession & { remaining: number }>>();
jest.doMock(`../../../client/session/passkeySignIn`, () => ({
    browserSupportsPasskeys: () => supportsPasskeys(),
    signInWithPasskey: (...args: unknown[]) => signInWithPasskey(...(args as [])),
    registerPasskey: (...args: Parameters<typeof registerPasskey>) => registerPasskey(...args),
    recoverWithCode: (...args: Parameters<typeof recoverWithCode>) => recoverWithCode(...args),
}));

const { default: SignInWall } = await import("./SignInWall.vue");
const { dismissSignIn, offerPasskey, raiseSignIn, sameBearer } = await import("../../../client/session/signInPrompt");

const TARGET = { sandboxId: `sb-1`, base: `https://daemon.test`, connectToken: `connect` };

let app: App | undefined;
const mount = async (): Promise<HTMLElement> => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(SignInWall) });
    app.component(`Icon`, IconStub);
    app.mount(el);
    await nextTick();
    await nextTick();
    return el;
};

// By what it says or, for a compact one ("Passkey"), the name it gives a screen reader ("Use a passkey").
const buttonSaying = (text: string): HTMLButtonElement | undefined =>
    [...document.querySelectorAll(`button`)].find((button) => button.textContent?.includes(text) === true || button.getAttribute(`aria-label`)?.includes(text) === true);

const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
};

beforeEach(() => {
    push.mockReset();
    cancelSignIn.mockReset();
    needsSignIn.value = true;
    activeSandbox.value = { ...SANDBOX, tier: `owner` };
    renderButton.mockClear().mockResolvedValue(true);
    signInThroughBrowser.mockReset();
    desktopVersion.mockReset().mockReturnValue(undefined);
    supportsPasskeys.mockReset().mockReturnValue(true);
    signInWithPasskey.mockReset();
    registerPasskey.mockReset();
    recoverWithCode.mockReset();
});

afterEach(() => {
    dismissSignIn();
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

// 2026-11-28, the owner: "a G icon and 'sign in' three times". The card is titled by what it opens, shows the account
// once, and leaves the words "sign in" to the dialog's accessible name.
it(`names the sandbox it opens and the account once, and never says "sign in" on the card`, async () => {
    void raiseSignIn({ kind: `choose`, target: TARGET, passkey: false });
    const el = await mount();

    expect([...el.querySelectorAll(`h2`)].map((heading) => heading.textContent?.trim())).toEqual([`acme-shop`]);
    expect(el.querySelector(`[role="dialog"]`)?.getAttribute(`aria-label`)).toBe(`Sign in to acme-shop`);
    expect(el.textContent?.split(`owner@example.com`)).toHaveLength(2);
    expect(el.textContent).not.toMatch(/sign in/iu);
});

it(`calls a sandbox the platform does not list "your sandbox"`, async () => {
    void raiseSignIn({ kind: `choose`, target: { ...TARGET, sandboxId: undefined }, passkey: false });
    const el = await mount();

    expect(el.querySelector(`h2`)?.textContent?.trim()).toBe(`Sign in to your sandbox`);
});

it(`hands sign-in to the real browser inside the desktop app`, async () => {
    desktopVersion.mockReturnValue(`1.2.3`);

    await mount();
    buttonSaying(`Continue with Google`)?.click();

    expect(signInThroughBrowser).toHaveBeenCalledTimes(1);
});

it(`never renders Google's own button inside the desktop app`, async () => {
    desktopVersion.mockReturnValue(`1.2.3`);

    await mount();

    expect(renderButton).not.toHaveBeenCalled();
});

it(`keeps Google's own button in an ordinary browser`, async () => {
    const el = await mount();

    expect(renderButton).toHaveBeenCalledTimes(1);
    expect(buttonSaying(`Continue with Google`)).toBeUndefined();
    expect(el.querySelector(`[data-testid="google-didnt-load"]`)).toBeNull();
});

// Google's script blocked: the slot stayed empty and the wall showed nothing to press, nor why.
it(`says so when Google's button could not be drawn, rather than leaving an empty slot`, async () => {
    renderButton.mockResolvedValue(false);

    const el = await mount();
    await settle();

    expect(el.querySelector(`[data-testid="google-didnt-load"]`)?.textContent).toContain(`Google's sign-in didn't load in this browser`);
});

it(`offers a passkey beside Google's button only once the daemon says one is registered here, and its session settles the prompt`, async () => {
    const outcome = raiseSignIn({ kind: `choose`, target: TARGET, passkey: false });
    await mount();
    expect(buttonSaying(`Use a passkey`)).toBeUndefined();

    offerPasskey(TARGET, true);
    await nextTick();
    signInWithPasskey.mockResolvedValue(SESSION);
    buttonSaying(`Use a passkey`)?.click();
    await settle();

    expect(signInWithPasskey).toHaveBeenCalledWith(TARGET);
    await expect(outcome).resolves.toEqual(SESSION);
});

it(`never offers a passkey in a window without WebAuthn, whatever the daemon holds`, async () => {
    supportsPasskeys.mockReturnValue(false);
    void raiseSignIn({ kind: `choose`, target: TARGET, passkey: true });
    await mount();

    expect(buttonSaying(`Use a passkey`)).toBeUndefined();
});

it(`the step-up asks for the passkey held, with no Google button in sight`, async () => {
    needsSignIn.value = false;
    const outcome = raiseSignIn({ kind: `step-up`, target: TARGET, enrolled: true, bearer: sameBearer(`google-proof`) });
    const el = await mount();

    expect(el.textContent).toContain(`This sandbox also asks for your passkey.`);
    expect(renderButton).not.toHaveBeenCalled();
    signInWithPasskey.mockResolvedValue(SESSION);
    buttonSaying(`Use your passkey`)?.click();
    await settle();

    await expect(outcome).resolves.toEqual(SESSION);
});

it(`the step-up for someone with no passkey yet walks through adding the first, under the proof that was taken`, async () => {
    needsSignIn.value = false;
    const outcome = raiseSignIn({ kind: `step-up`, target: TARGET, enrolled: false, bearer: sameBearer(`google-proof`) });
    const el = await mount();
    expect(el.textContent).toContain(`This sandbox requires a passkey.`);

    const field = el.querySelector(`input[placeholder^="Name it"]`) as HTMLInputElement;
    field.value = `work laptop`;
    field.dispatchEvent(new Event(`input`));
    registerPasskey.mockResolvedValue({ passkey: {}, session: SESSION });
    buttonSaying(`Add a passkey`)?.click();
    await settle();

    expect(registerPasskey).toHaveBeenCalledWith(TARGET, expect.any(Function), `work laptop`);
    // Under the proof that was taken, asked for again by each call of the ceremony.
    expect(await registerPasskey.mock.calls[0]?.[1]?.()).toBe(`google-proof`);
    await expect(outcome).resolves.toEqual(SESSION);
});

it(`a refused ceremony is said on the card and the prompt stands, so the person can try again`, async () => {
    needsSignIn.value = false;
    const outcome = raiseSignIn({ kind: `step-up`, target: TARGET, enrolled: true, bearer: sameBearer(`google-proof`) });
    const el = await mount();
    signInWithPasskey.mockRejectedValue(new Error(`signature counter did not advance`));
    buttonSaying(`Use your passkey`)?.click();
    await settle();

    expect(el.textContent).toContain(`The passkey sign-in didn't complete.`);
    expect(el.textContent).toContain(`signature counter did not advance`);
    expect(buttonSaying(`Use your passkey`)?.disabled).toBe(false);

    dismissSignIn();
    await expect(outcome).resolves.toBeUndefined();
});

it(`only the owner is offered a recovery code, and it is spent under the proof that was taken`, async () => {
    needsSignIn.value = false;
    activeSandbox.value = { ...SANDBOX, tier: `collaborator` };
    void raiseSignIn({ kind: `step-up`, target: TARGET, enrolled: true, bearer: sameBearer(`google-proof`) });
    let el = await mount();
    expect(el.textContent).not.toContain(`recovery code`);
    dismissSignIn();
    app?.unmount();
    document.body.innerHTML = ``;

    activeSandbox.value = { ...SANDBOX, tier: `owner` };
    const outcome = raiseSignIn({ kind: `step-up`, target: TARGET, enrolled: true, bearer: sameBearer(`google-proof`) });
    el = await mount();
    // Folded behind a quiet link until it is wanted.
    expect(el.querySelector(`input[placeholder^="xxxxx"]`)).toBeNull();
    buttonSaying(`Use a recovery code`)?.click();
    await nextTick();
    const field = el.querySelector(`input[placeholder^="xxxxx"]`) as HTMLInputElement;
    field.value = `abcde-fghjk-mnpqr-stuvw`;
    field.dispatchEvent(new Event(`input`));
    await nextTick();
    recoverWithCode.mockResolvedValue({ ...SESSION, remaining: 7 });
    buttonSaying(`Use code`)?.click();
    await settle();

    expect(recoverWithCode).toHaveBeenCalledWith(TARGET, expect.any(Function), `abcde-fghjk-mnpqr-stuvw`);
    expect(await recoverWithCode.mock.calls[0]?.[1]?.()).toBe(`google-proof`);
    await expect(outcome).resolves.toEqual(expect.objectContaining({ ...SESSION, remaining: 7 }));
});

it(`back to setup settles both roads with nothing`, async () => {
    const outcome = raiseSignIn({ kind: `choose`, target: TARGET, passkey: true });
    await mount();
    buttonSaying(`Back to setup`)?.click();
    await settle();

    expect(cancelSignIn).toHaveBeenCalledTimes(1);
    await expect(outcome).resolves.toBeUndefined();
});

// A second wall on a sandbox at work: "Back to setup" led to /setup, where the same wall came up again over a line
// saying its container was cleaned up. A working sandbox's reader is offered "Not now" and stays where they are.
describe(`the way out of the wall`, () => {
    it(`is "Not now" on a sandbox that has answered before, and goes nowhere`, async () => {
        activeSandbox.value = { ...SANDBOX, tier: `owner`, lastSeenAt: `2026-09-28T08:44:00Z`, removedAt: null };
        await mount();

        expect(buttonSaying(`Back to setup`)).toBeUndefined();
        buttonSaying(`Not now`)?.click();
        await settle();

        expect(cancelSignIn).toHaveBeenCalledTimes(1);
        expect(push).not.toHaveBeenCalled();
    });

    it(`is "Back to setup" on a sandbox that never answered`, async () => {
        activeSandbox.value = { ...SANDBOX, tier: `owner`, lastSeenAt: null, removedAt: null };
        await mount();

        expect(buttonSaying(`Not now`)).toBeUndefined();
        buttonSaying(`Back to setup`)?.click();
        await settle();

        expect(push).toHaveBeenCalledTimes(1);
    });
});

// 2026-12-16, rog: New sandbox's Connect in the desktop app raised this wall for the Google proof its probe carries. At
// z-50 the wall stood behind PrimeVue's modal masks, and that dialog cannot be put away while its press is out: nothing
// on screen could settle the wait, and the whole window was stuck.
describe(`over the dialog whose press raised it`, () => {
    // PrimeVue's `config.zIndex.modal`: each open dialog's mask takes the next number above it.
    const MODAL_BASE = 1100;
    const wall = (): HTMLElement | null => document.querySelector(`[data-testid="sign-in-wall"]`);

    it(`paints above the masks of dialogs ten deep`, async () => {
        await mount();

        const tier = /\bz-\[(\d+)\]/u.exec(wall()?.className ?? ``)?.[1];
        expect(Number(tier)).toBeGreaterThan(MODAL_BASE + 10);
    });

    it(`keeps Esc to itself, so the dialog under it is not closed along with it`, async () => {
        activeSandbox.value = { ...SANDBOX, tier: `owner`, lastSeenAt: `2026-09-28T08:44:00Z`, removedAt: null };
        const underneath = jest.fn();
        document.addEventListener(`keydown`, underneath);
        try {
            await mount();
            wall()?.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Escape`, bubbles: true }));
            await settle();

            expect(cancelSignIn).toHaveBeenCalledTimes(1);
            expect(underneath).not.toHaveBeenCalled();
        } finally {
            document.removeEventListener(`keydown`, underneath);
        }
    });
});

// The desktop window used to stay exactly as it was while the sign-in ran in the browser.
it(`shows one browser instruction after handoff, with a quiet browser link and one way out`, async () => {
    desktopVersion.mockReturnValue(`1.2.3`);
    activeSandbox.value = { ...SANDBOX, tier: `owner`, lastSeenAt: `2026-09-28T08:44:00Z`, removedAt: null };
    const outcome = raiseSignIn({ kind: `choose`, target: TARGET, passkey: true });
    const el = await mount();

    buttonSaying(`Continue with Google`)?.click();
    await nextTick();

    expect([...el.querySelectorAll(`h2`)].map((heading) => heading.textContent?.trim())).toEqual([`acme-shop`]);
    expect(el.querySelector(`[role="status"]`)?.textContent).toContain(`Finish in your browser.`);
    expect(el.textContent).toContain(`owner@example.com`);
    expect([...el.querySelectorAll(`button`)].map((button) => button.textContent?.trim())).toEqual([`Open browser`, `Not now`]);
    buttonSaying(`Open browser`)?.click();
    expect(signInThroughBrowser).toHaveBeenCalledTimes(2);
    // The hand-off comes back to the view the wall stood over, not to the bare address (features/auth/signInDialog.ts).
    expect(takeBrowserHandoffDestination()).toBe(`/agents`);

    buttonSaying(`Not now`)?.click();
    await settle();

    expect(cancelSignIn).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
    await expect(outcome).resolves.toBeUndefined();
});

/* THE EMAIL ROAD: "Continue" (or "Email" beside Google), spending the platform's identity assertion, and what stops it, said by name. */

describe(`an account that signs in by email`, () => {
    const spend = jest.fn<() => Promise<{ session: DaemonSession } | { stepUp: { error: string; requires: `passkey`; enrolled: boolean }; bearer: () => Promise<string> }>>();
    const offered = (refusal?: `email-sign-in-off` | `platform-key-unknown`) => ({ kind: `offered` as const, address: `ana@corp.example`, spend, refusal });

    beforeEach(() => {
        // No Google gate: an account with no Google sign-in never has it raised, and the prompt alone is the wall.
        needsSignIn.value = false;
        spend.mockReset();
    });

    it(`puts the wall up with no Google surface at all, and "Continue" settles the prompt`, async () => {
        const outcome = raiseSignIn({ kind: `choose`, target: TARGET, passkey: false, withoutGoogle: true, email: offered() });
        await mount();

        expect(renderButton).not.toHaveBeenCalled();
        expect(buttonSaying(`Continue with Google`)).toBeUndefined();
        spend.mockResolvedValue({ session: SESSION });
        buttonSaying(`Continue`)?.click();
        await settle();

        expect(spend).toHaveBeenCalledTimes(1);
        await expect(outcome).resolves.toEqual(SESSION);
    });

    it(`hands the desktop app nothing to do in the browser either`, async () => {
        desktopVersion.mockReturnValue(`1.2.3`);
        void raiseSignIn({ kind: `choose`, target: TARGET, passkey: false, withoutGoogle: true, email: offered() });
        await mount();

        expect(buttonSaying(`Continue with Google`)).toBeUndefined();
        expect(buttonSaying(`Continue`)).toEqual(expect.any(HTMLButtonElement));
    });

    it(`says what the last assertion met before anything is pressed`, async () => {
        void raiseSignIn({ kind: `choose`, target: TARGET, passkey: false, withoutGoogle: true, email: offered(`platform-key-unknown`) });
        const el = await mount();

        expect(el.textContent).toContain(`This sandbox hasn't reached intentic yet, so it can't check an email sign-in. Try again in a minute.`);
    });

    it(`says a refusal from the press on the card, and the prompt stands for another try`, async () => {
        const outcome = raiseSignIn({ kind: `choose`, target: TARGET, passkey: false, withoutGoogle: true, email: offered() });
        const el = await mount();
        spend.mockRejectedValue(new Error(`This sandbox's owner hasn't let you sign in to it with an email code. Ask them to turn it on for you.`));
        buttonSaying(`Continue`)?.click();
        await settle();

        expect(el.textContent).toContain(`Ask them to turn it on for you.`);
        expect(buttonSaying(`Continue`)).toEqual(expect.any(HTMLButtonElement));
        dismissSignIn();
        await expect(outcome).resolves.toBeUndefined();
    });

    // The sandbox took the address and its passkey rule wants more: the same prompt becomes the step-up, under the
    // assertion that was taken.
    it(`turns into the step-up when the sandbox also wants a passkey`, async () => {
        const outcome = raiseSignIn({ kind: `choose`, target: TARGET, passkey: false, withoutGoogle: true, email: offered() });
        const el = await mount();
        spend.mockResolvedValue({ stepUp: { error: `this sandbox requires a passkey`, requires: `passkey`, enrolled: true }, bearer: async () => `pa1.fresh` });
        buttonSaying(`Continue`)?.click();
        await settle();

        expect(el.textContent).toContain(`This sandbox also asks for your passkey.`);
        signInWithPasskey.mockResolvedValue(SESSION);
        buttonSaying(`Use your passkey`)?.click();
        await settle();

        await expect(outcome).resolves.toEqual(SESSION);
    });

    // app-plane.md: an older path is never taken silently. The gap is named, with who closes it.
    it(`names a daemon too old for email sign-in, and who can update it`, async () => {
        activeSandbox.value = { ...SANDBOX, tier: `collaborator`, lastSeenAt: `2026-10-01T12:00:00.000Z` };
        void raiseSignIn({ kind: `choose`, target: TARGET, passkey: false, withoutGoogle: true, email: { kind: `outdated`, address: `ana@corp.example` } });
        const el = await mount();

        expect(el.textContent).toContain(`This sandbox needs an update before it accepts email sign-in. Ask its owner to update it.`);
        expect(buttonSaying(`Continue`)).toBeUndefined();
    });

    it(`sits beside Google's own button for an account that has both`, async () => {
        needsSignIn.value = true;
        void raiseSignIn({ kind: `choose`, target: TARGET, passkey: false, email: offered() });
        await mount();

        expect(renderButton).toHaveBeenCalledTimes(1);
        expect(buttonSaying(`Continue with email`)).toEqual(expect.any(HTMLButtonElement));
    });
});
