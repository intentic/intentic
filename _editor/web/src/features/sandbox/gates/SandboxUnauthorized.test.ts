// The no-access gate's one button, which is a sign-in surface even though it shows no Google button: what
// "Switch Google account" has to mean on each of the two windows. It meant neither before — the app's window raised a
// second dialog in front of the browser hand-off, and the browser re-asked Google, which answered with the account
// already approved there. Both roads landed back on this screen with the same two addresses on it.
import "@intentic/testing/dom";
import { nextTick, ref } from "vue";
import { installI18n } from "@intentic/ui/i18n";
import { mounting } from "../../../testing/mounting";

const draw = mounting();

// Needs jsdom: ui reads matchMedia at module scope, and environment.ts reads window.env and throws without it.

const clearCredential = jest.fn();
const getIdToken = jest.fn<(options?: { pick?: boolean }) => Promise<string | undefined>>();
jest.doMock(`../../../client/auth/useGoogleIdentity`, () => ({
    useGoogleIdentity: () => ({ clearCredential, getIdToken: (options?: { pick?: boolean }) => getIdToken(options) }),
}));
// A Google account unless a test says it signs in by email code alone.
const user = ref<{ email: string; signInMethods?: (`google` | `email`)[] }>({ email: `owner@example.com` });
jest.doMock(`../../../client/auth/useAuth`, () => ({ useAuth: () => ({ user }) }));

const invalidateSession = jest.fn();
const getSessionToken = jest.fn<() => Promise<unknown>>();
// Why the sandbox last refused an email sign-in; nothing unless a test says so.
const emailRefusal = ref<string | undefined>(undefined);
const retryEmailSignIn = jest.fn();
jest.doMock(`../../../client/session/sandboxSession`, () => ({
    useSandboxSession: () => ({ presentedEmail: ref(`someone.else@example.com`), invalidateSession, getSessionToken, emailRefusal, retryEmailSignIn }),
}));
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ active: ref({ name: `workspace`, tier: `owner` }) }) }));

const signInThroughBrowser = jest.fn<(options?: { pickAccount?: boolean }) => void>();
const desktopVersion = jest.fn<() => string | undefined>();
// The app's own word on the window: Intentic OS's screen (`osScreen`) only where a test says so.
const osScreen = jest.fn<() => boolean>();
jest.doMock(`../../../app/environments/desktop`, () => ({
    DESKTOP_SIGN_IN_LINK: `intentic://signin`,
    desktopApp: () => (desktopVersion() === undefined ? undefined : { version: desktopVersion(), osScreen: osScreen() }),
    desktopVersion: () => desktopVersion(),
    openDesktopLink: jest.fn(),
    signInThroughBrowser: (options?: { pickAccount?: boolean }) => signInThroughBrowser(options),
}));

const { default: SandboxUnauthorized } = await import("./SandboxUnauthorized.vue");

const mount = async (): Promise<HTMLElement> => {
    // The gate's sentences slot the addresses in (`<i18n-t>`), which the plugin registers.
    const el = draw(SandboxUnauthorized, {}, { plugins: [installI18n] });
    await nextTick();
    return el;
};

const press = async (el: HTMLElement): Promise<void> => {
    el.querySelector(`button`)?.click();
    await nextTick();
    await nextTick();
};

beforeEach(() => {
    user.value = { email: `owner@example.com` };
    emailRefusal.value = undefined;
    retryEmailSignIn.mockReset();
    clearCredential.mockReset();
    invalidateSession.mockReset();
    getSessionToken.mockReset().mockResolvedValue(undefined);
    getIdToken.mockReset().mockResolvedValue(`fresh-id-token`);
    signInThroughBrowser.mockReset();
    desktopVersion.mockReset();
    osScreen.mockReset().mockReturnValue(false);
});

it(`asks Google for its chooser rather than the account it would pick on its own`, async () => {
    const el = await mount();

    await press(el);

    expect(clearCredential).toHaveBeenCalledTimes(1);
    expect(invalidateSession).toHaveBeenCalledTimes(1);
    // THE BUG: without this, Google re-answers with the account that was just refused and nothing on screen changes.
    expect(getIdToken).toHaveBeenCalledWith({ pick: true });
    expect(getSessionToken).toHaveBeenCalledTimes(1);
});

it(`leaves the session alone when the chooser is dismissed`, async () => {
    getIdToken.mockResolvedValue(undefined);
    const el = await mount();

    await press(el);

    expect(getSessionToken).not.toHaveBeenCalled();
});

it(`hands the app's own window straight to the browser, asking for the chooser there`, async () => {
    desktopVersion.mockReturnValue(`1.2.3`);
    const el = await mount();

    await press(el);

    // No Google mint in this window: it cannot ask, and the gate it used to raise was a second dialog on one road.
    expect(getIdToken).not.toHaveBeenCalled();
    expect(signInThroughBrowser).toHaveBeenCalledWith({ pickAccount: true });
});

// Intentic OS's screen has no browser to put Google's chooser in: asking again is the way on there, never Google.
it(`offers no Google account switch on Intentic OS's screen, and asks again instead`, async () => {
    desktopVersion.mockReturnValue(`1.2.3`);
    osScreen.mockReturnValue(true);
    const el = await mount();

    expect(el.textContent).not.toContain(`Switch Google account`);
    await press(el);

    expect(signInThroughBrowser).not.toHaveBeenCalled();
    expect(getIdToken).not.toHaveBeenCalled();
    expect(retryEmailSignIn).toHaveBeenCalledTimes(1);
    expect(getSessionToken).toHaveBeenCalledTimes(1);
});

// The sandbox took the platform's word for the address and still said no: only its owner can opt a person in, and a
// Google chooser would be the wrong road for an account that may have no Google sign-in at all.
describe(`a sandbox that has not opted this person in to email sign-in`, () => {
    beforeEach(() => {
        emailRefusal.value = `email-sign-in-off`;
        user.value = { email: `ana@corp.example`, signInMethods: [`email`] };
    });

    it(`asks again at once on a press, past the pause the refusal put on new attempts`, async () => {
        const el = await mount();

        await press(el);

        expect(retryEmailSignIn).toHaveBeenCalledTimes(1);
        expect(invalidateSession).toHaveBeenCalledTimes(1);
        expect(getSessionToken).toHaveBeenCalledTimes(1);
        expect(getIdToken).not.toHaveBeenCalled();
    });
});
