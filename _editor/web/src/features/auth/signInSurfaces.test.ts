// Every sign-in surface (login, sandbox gate, desktop hand-off) crossed with both windows (ordinary browser,
// desktop webview), where Google's button renders and accepts clicks but does nothing. The rule lives in
// useGoogleIdentity; add a new surface to `SURFACES` below to hold it to the same rule.
import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { type App, type Component, createApp, h, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";
import * as actualVueRouter from "vue-router";
import * as actualDesktop from "../../app/environments/desktop";

// Mounting reads matchMedia (ui) and window.env (environment.ts) at module scope; see Setup.test.ts.

jest.doMock(`vue-router`, () => ({
    ...actualVueRouter,
    useRoute: () => ({ query: { state: `nonce`, challenge: `chal` }, params: {} }) as never,
    // The view a surface stands over, which a hand-off to the browser comes back to (SignInWall.vue).
    // SAFETY: the surfaces read nothing of the router but `push`, `replace` and the current route's address.
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), currentRoute: ref({ fullPath: `/agents` }) }) as never,
}));

// renderButton mimics the real mechanism (false in the desktop window, true elsewhere), since what's under test is
// each surface's response to that. The mechanism's own half is asserted in useGoogleIdentity.desktop.test.ts.
const desktopVersion = jest.fn<() => string | undefined>();
// Takes the options the real one does: a surface asking for Google's chooser says so here (environments/desktop.ts).
const signInThroughBrowser = jest.fn<(options?: { pickAccount?: boolean }) => void>();
// Partial, over the real module: a surface reaches for whatever the desktop lane grows next, and a mock listing its
// exports by hand fails the link the day one is added.
jest.doMock(`../../app/environments/desktop`, () => ({
    ...actualDesktop,
    DESKTOP_SIGN_IN_LINK: `intentic://signin`,
    DESKTOP_DOWNLOADS: {},
    desktopVersion: () => desktopVersion(),
    // Which build this machine could install; irrelevant here, so it always answers none.
    desktopInstaller: () => undefined,
    desktopSetupLink: () => ``,
    openDesktopLink: jest.fn(),
    signInThroughBrowser: (options?: { pickAccount?: boolean }) => signInThroughBrowser(options),
}));

const renderButton = jest.fn<() => Promise<boolean>>();
const needsSignIn = ref(true);
jest.doMock(`../../client/auth/useGoogleIdentity`, () => ({
    useGoogleIdentity: () => ({
        needsSignIn,
        renderButton,
        cancelSignIn: jest.fn(),
        getIdToken: jest.fn(() => new Promise<never>(() => {})),
        adoptIdToken: jest.fn(),
        refusedCredentials: ref(0),
    }),
}));
jest.doMock(`../../client/auth/useAuth`, () => ({
    useAuth: () => ({
        user: ref({ email: `owner@example.com` }),
        refresh: async () => null,
        listDeviceSessions: async () => [],
        signInWithGoogle: jest.fn(),
        signInWithGoogleCredential: jest.fn(),
    }),
}));
jest.doMock(`../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ activeSandboxId: ref(undefined), active: ref(undefined), sandboxes: ref([]) }),
}));
jest.doMock(`../../lib/useApi`, () => ({ apiClient: { desktop: { handoff: jest.fn() } } }));

const { default: Login } = await import("./Login.vue");
const { default: DesktopAuth } = await import("./DesktopAuth.vue");
const { default: SignInWall } = await import("../sandbox/gates/SignInWall.vue");
const { default: SignInDialog } = await import("./SignInDialog.vue");
const { askSignIn, dismissSignIn } = await import("./signInDialog");

// Membership rule: any surface that can put a sign-in in front of someone, not just ones that import Google (which
// would miss the gate).
const SURFACES = [
    { name: `the login screen`, component: Login },
    { name: `the workspace's sandbox gate`, component: SignInWall },
    { name: `the desktop hand-off page`, component: DesktopAuth },
] as const;

let app: App | undefined;
const mount = async (component: Component): Promise<HTMLElement> => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(component) });
    app.component(`Icon`, IconStub);
    app.use(PrimeVue);
    app.mount(el);
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
    await nextTick();
    // The page: the wall and the dialog stand at its end, not where they are mounted.
    return document.body;
};

// Presses everything on the surface that can be pressed.
const pressAll = async (el: HTMLElement): Promise<void> => {
    for (const button of el.querySelectorAll<HTMLButtonElement>(`button:not(:disabled)`)) {
        button.click();
    }
    await nextTick();
};

beforeEach(() => {
    needsSignIn.value = true;
    signInThroughBrowser.mockReset();
    desktopVersion.mockReset();
    renderButton.mockReset().mockImplementation(async () => desktopVersion() === undefined);
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

// The one thing this window can complete; anything else is a dead end no matter how convincing the button looks.
it.each(SURFACES)(`$name hands sign-in to the real browser from the desktop app's own window`, async ({ component }) => {
    desktopVersion.mockReturnValue(`1.2.3`);
    await pressAll(await mount(component));

    expect(signInThroughBrowser).toHaveBeenCalledTimes(1);
});

it.each(SURFACES)(`$name puts Google's own button up in an ordinary browser, and never hands off to the app`, async ({ component }) => {
    await mount(component);

    expect(renderButton).toHaveBeenCalledTimes(1);
    expect(signInThroughBrowser).not.toHaveBeenCalled();
});

// Intentic OS's screen: the app is the whole screen and the machine has no browser, so there is no hand-off to make there.
// Google goes through the reader's phone instead: a code to scan, whose sign-in this screen takes by itself
// (client/auth/waysIn.ts, phone/PhoneSignIn.vue). The hand-off page is not held to it: it runs in a browser, the phone's.
describe(`on Intentic OS's screen`, () => {
    beforeEach(() => {
        desktopVersion.mockReturnValue(`1.2.3`);
        window.__INTENTIC_DESKTOP__ = { version: `1.2.3`, installId: `i`, update: null, osScreen: true };
    });
    afterEach(() => {
        delete window.__INTENTIC_DESKTOP__;
    });

    it.each(SURFACES.filter((surface) => surface.component !== DesktopAuth))(`$name never hands sign-in to a browser, and offers Google on the phone`, async ({ component }) => {
        const el = await mount(component);
        await pressAll(el);

        expect(signInThroughBrowser).not.toHaveBeenCalled();
        expect(el.querySelector(`[data-testid="phone-sign-in"]`)).not.toBeNull();
    });

    // The workspace face's own sign-in, over the view (SignInDialog.vue): the phone's code and the emailed code, even
    // from a platform that says it offers Google only (an unanswered ask, as here, reads as that).
    it(`the desktop app's sign-in dialog offers the phone's code and the emailed code`, async () => {
        askSignIn(`/`, `asked`);
        await mount(SignInDialog);
        await new Promise((resolve) => setTimeout(resolve));
        await nextTick();

        expect(document.body.querySelector(`[data-testid="phone-sign-in"]`)).not.toBeNull();
        expect(document.body.querySelector(`input[type="email"]`)).not.toBeNull();
        dismissSignIn();
    });
});
