// The page mints one Google credential and spends it twice: once on the platform, once (from the same cache) on
// the sandbox, replacing two separate Google prompts. These tests check that the token handed to the platform is
// the one the browser itself minted, and that every failure path falls back to the redirect rather than a dead page.
import "@intentic/testing/dom";
import { type App, createApp, h, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";
import * as actualVueRouter from "vue-router";
import * as actualDesktop from "../../app/environments/desktop";
import { installI18n } from "@intentic/ui/i18n";

// Mounting reads matchMedia (ui) and window.env (environment.ts) at module scope; see Setup.test.ts.

const replace = jest.fn();
// Where the guard that turned somebody away wrote the page they were headed to (lib/routes/signIn.ts).
const query = ref<Record<string, string>>({});
jest.doMock(`vue-router`, () => ({
    ...actualVueRouter,
    useRouter: () => ({ push: jest.fn(), replace }) as never,
    useRoute: () =>
        ({
            get query() {
                return query.value;
            },
        }) as never,
}));

const signInWithGoogle = jest.fn().mockResolvedValue(undefined);
const signInWithGoogleCredential = jest.fn().mockResolvedValue(undefined);
// The emailed-code road's two platform calls (useAuth.ts), answered as each test says.
const sendEmailCode = jest.fn<(email: string, options?: { returnTo?: string | undefined }) => Promise<void>>().mockResolvedValue(undefined);
const signInWithEmailCode = jest.fn<(email: string, otp: string) => Promise<void>>().mockResolvedValue(undefined);
jest.doMock(`../../client/auth/useAuth`, () => ({
    useAuth: () => ({
        user: ref(null),
        refresh: async () => null,
        listDeviceSessions: async () => [],
        signInWithGoogle,
        signInWithGoogleCredential,
        sendEmailCode,
        signInWithEmailCode,
    }),
}));
// Which ways in the platform offers: Google alone, as every platform before email sign-in, unless a test says more.
const GOOGLE_ONLY = { google: true, email: false };
const readSignInOptions = jest.fn<() => Promise<{ google: boolean; email: boolean }>>();
jest.doMock(`./signInOptions`, () => ({ GOOGLE_ONLY, readSignInOptions: () => readSignInOptions() }));

const getIdToken = jest.fn<(options?: { gate?: boolean }) => Promise<string | undefined>>();
const renderButton = jest.fn<(parent: HTMLElement) => Promise<boolean>>();
jest.doMock(`../../client/auth/useGoogleIdentity`, () => ({ useGoogleIdentity: () => ({ getIdToken, renderButton, refusedCredentials: ref(0) }) }));
jest.doMock(`../../app/analytics`, () => ({ track: jest.fn(), replaySessionId: () => undefined }));
// Partial, over the real module: the page reaches for whatever the desktop lane grows next, and a mock listing its
// exports by hand fails the link the day one is added.
// An ordinary browser unless a test says this is the installed app, whose sign-in is handed to the real browser.
const desktopVersion = jest.fn<() => string | undefined>(() => undefined);
const signInThroughBrowser = jest.fn();
// The app's local window on its folder, asked for by link (desktop.ts `openThisComputer`).
const openThisComputer = jest.fn();
jest.doMock(`../../app/environments/desktop`, () => ({
    ...actualDesktop,
    DESKTOP_SIGN_IN_LINK: ``,
    desktopVersion: () => desktopVersion(),
    openDesktopLink: jest.fn(),
    signInThroughBrowser: () => signInThroughBrowser(),
    openThisComputer: () => openThisComputer(),
}));
jest.doMock(`../../app/environments/desktopDownloads`, () => ({ desktopInstaller: () => undefined }));

const { takeBrowserHandoffDestination, useBrowserHandoff } = await import("./browserHandoff");
const { default: Login } = await import("./Login.vue");

let app: App | undefined;
const mount = async (): Promise<HTMLElement> => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(Login) });
    app.component(`Icon`, IconStub);
    // The emailed code's "sent to" sentence slots the address in (`<i18n-t>`), which the plugin registers.
    installI18n(app);
    app.mount(el);
    // The sign-in chain is several awaits deep; a macrotask flush avoids a fixed, fragile tick count.
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
    await nextTick();
    return el;
};

// The old redirect control, found by its label; its presence is the fallback being offered.
const redirectButton = (): HTMLButtonElement | undefined =>
    [...document.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Continue with Google`));

beforeEach(() => {
    query.value = {};
    replace.mockReset();
    signInWithGoogle.mockReset().mockResolvedValue(undefined);
    signInWithGoogleCredential.mockReset().mockResolvedValue(undefined);
    // Steady state: Google's button renders and yields a credential.
    renderButton.mockReset().mockResolvedValue(true);
    getIdToken.mockReset().mockResolvedValue(`google-id-token`);
    desktopVersion.mockReset().mockReturnValue(undefined);
    signInThroughBrowser.mockReset();
    openThisComputer.mockReset();
    readSignInOptions.mockReset().mockResolvedValue(GOOGLE_ONLY);
    sendEmailCode.mockReset().mockResolvedValue(undefined);
    signInWithEmailCode.mockReset().mockResolvedValue(undefined);
    // A browser with FedCM, where Google's button answers in a dialog of the browser's own.
    Object.assign(window, { IdentityCredential: {} });
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    useBrowserHandoff().cancel();
    takeBrowserHandoffDestination();
    document.body.innerHTML = ``;
    Reflect.deleteProperty(window, `IdentityCredential`);
});

// Both exits from this page return to where the guard sent the visitor, or a deep link is lost the moment sign-in
// redirects home. An unchecked returnTo would make the one page users expect Google on into an open redirect: `//host`
// is protocol-relative to every URL parser.
it.each([
    [`the page that asked`, { returnTo: `/sandbox/usage` }, `/sandbox/usage`],
    [`home when none asked`, {}, `/`],
    [`home for a destination off this origin`, { returnTo: `//evil.example` }, `/`],
])(`signs in with the token the browser minted, and lands on %s`, async (_case, asked: Record<string, string>, lands) => {
    query.value = asked;

    await mount();

    expect(signInWithGoogleCredential).toHaveBeenCalledWith(`google-id-token`);
    expect(replace).toHaveBeenCalledWith(lands);
});

it(`keeps one Google button where pop-ups are the only embedded route, with the page fallback as a quiet link`, async () => {
    Reflect.deleteProperty(window, `IdentityCredential`);
    getIdToken.mockReturnValue(new Promise<never>(() => {}));

    const el = await mount();

    expect([...el.querySelectorAll(`button`)].some((button) => button.textContent?.includes(`Continue on Google's page`))).toBe(false);
    expect([...el.querySelectorAll(`button`)].some((button) => button.textContent?.includes(`Trouble signing in`))).toBe(true);
});

it(`brings Google's redirect back to that same page`, async () => {
    query.value = { returnTo: `/sandbox/usage` };
    renderButton.mockResolvedValue(false);
    getIdToken.mockResolvedValue(undefined);

    await mount();
    redirectButton()?.click();
    await nextTick();

    expect(signInWithGoogle).toHaveBeenCalledWith(`/sandbox/usage`);
    expect(signInWithGoogleCredential).not.toHaveBeenCalled();
});

it(`says a cancel on Google's own page, and why that page would not open`, async () => {
    query.value = { returnTo: `/invite/tok-1`, error: `access_denied` };
    const el = await mount();
    expect(el.textContent).toContain(`You left Google's page before it finished.`);

    signInWithGoogle.mockRejectedValueOnce(new Error(`Couldn't start Google's sign-in.`));
    [...el.querySelectorAll(`button`)].find((button) => button.textContent.includes(`Trouble signing in`))?.click();
    await new Promise((resolve) => setTimeout(resolve));
    expect(el.textContent).toContain(`Couldn't start Google's sign-in.`);
});

it(`falls back to the redirect when the platform refuses a token Google signed`, async () => {
    signInWithGoogleCredential.mockRejectedValue(new Error(`no such endpoint`));

    await mount();

    // A platform refusal (older build, client-id mismatch) says nothing about whether the sandbox will refuse too, so
    // the user gets another way in instead of a dead page.
    expect(redirectButton()).toEqual(expect.any(Object));
    expect(replace).not.toHaveBeenCalled();
});

// Inside the installed app: Google's button can't work in its window, so the press hands the sign-in to the browser.
describe(`in the installed app`, () => {
    beforeEach(() => {
        desktopVersion.mockReturnValue(`1.316.0`);
        renderButton.mockResolvedValue(false);
    });

    const pressing = async (label: string): Promise<void> => {
        [...document.querySelectorAll(`button`)].find((button) => button.textContent?.includes(label))?.click();
        await nextTick();
    };

    // For the two minutes Google took in the browser the window did not change, and its reader came back to it five times.
    it(`says the sign-in is waiting in the browser once pressed, and can open it again`, async () => {
        query.value = { returnTo: `/home?add=sandbox` };
        const el = await mount();
        await pressing(`Continue with Google in your browser`);

        expect(signInThroughBrowser).toHaveBeenCalledTimes(1);
        expect(el.textContent).toContain(`Finish signing in in your browser…`);
        expect(el.textContent).not.toContain(`Continue with Google in your browser`);

        await pressing(`Open it again`);
        expect(signInThroughBrowser).toHaveBeenCalledTimes(2);
        expect(takeBrowserHandoffDestination()).toBe(`/home?add=sandbox`);
    });

    // The local window's "Your workspace" opens the workspace window here when it holds no session, and this screen is
    // outside the shell and its sandbox switcher: with no way back, a sign-in was the only way off it.
    it(`offers the way back to This computer, before and during the wait for the browser`, async () => {
        await mount();
        await pressing(`Back to This computer`);
        expect(openThisComputer).toHaveBeenCalledTimes(1);

        await pressing(`Continue with Google in your browser`);
        await pressing(`Back to This computer`);
        expect(openThisComputer).toHaveBeenCalledTimes(2);
    });
});

// The second way in, under Google's: one mailed code, typed here. The terms stand before anything is sent, a Google
// address is pointed at Google without being refused, and the guard's destination holds as it does for Google.
describe(`with email sign-in offered`, () => {
    beforeEach(() => {
        readSignInOptions.mockResolvedValue({ google: true, email: true });
        // Google's silent answer would sign the page in before the email road is touched.
        getIdToken.mockReturnValue(new Promise<never>(() => {}));
    });

    const field = (selector: string): HTMLInputElement | null => document.querySelector<HTMLInputElement>(selector);
    const button = (label: string): HTMLButtonElement | undefined =>
        [...document.querySelectorAll(`button`)].find((candidate) => candidate.textContent?.includes(label));
    const type = async (input: HTMLInputElement | null, value: string): Promise<void> => {
        if (input === null) {
            throw new Error(`no field to type into`);
        }
        input.value = value;
        input.dispatchEvent(new Event(`input`));
        await nextTick();
    };
    const settle = async (): Promise<void> => {
        await new Promise((resolve) => setTimeout(resolve));
        await nextTick();
    };

    it(`mails the code, and signs in on the sixth digit to the page that asked`, async () => {
        query.value = { returnTo: `/sandbox/usage` };
        await mount();

        await type(field(`input[type="email"]`), `Ana@Corp.example`);
        button(`Continue with email`)?.click();
        await settle();

        expect(sendEmailCode).toHaveBeenCalledWith(`ana@corp.example`, { returnTo: `/sandbox/usage` });

        await type(field(`input[autocomplete="one-time-code"]`), `123 456`);
        await settle();

        expect(signInWithEmailCode).toHaveBeenCalledWith(`ana@corp.example`, `123456`);
        expect(replace).toHaveBeenCalledWith(`/sandbox/usage`);
    });

    it(`stays away entirely on a platform that does not mail codes`, async () => {
        readSignInOptions.mockResolvedValue(GOOGLE_ONLY);
        await mount();

        expect(field(`input[type="email"]`)).toBeNull();
    });
});

// A company address got a sandbox-less account and a picker whose free cloud machine it could not have, after the code.
it(`says before the code that a free cloud sandbox needs a Google or Gmail address, and only on the way to one`, async () => {
    readSignInOptions.mockResolvedValue({ google: true, email: true });
    const warned = async (returnTo: string, address: string): Promise<boolean> => {
        query.value = { returnTo };
        const el = await mount();
        const input = el.querySelector<HTMLInputElement>(`input[type="email"]`)!;
        input.value = address;
        input.dispatchEvent(new Event(`input`));
        await nextTick();
        const shown = el.querySelector(`[data-cloud-needs-google]`) !== null;
        app?.unmount();
        el.remove();
        return shown;
    };

    expect(await warned(`/start/hosted`, `ana@corp.example`)).toBe(true);
    expect(await warned(`/start/hosted`, `ana@gmail.com`)).toBe(false);
    expect(await warned(`/sandbox/usage`, `ana@corp.example`)).toBe(false);
});
