// Every sign-in surface (login, sandbox gate, desktop hand-off) crossed with both windows (ordinary browser,
// desktop webview), where Google's button renders and accepts clicks but does nothing. The rule lives in
// useGoogleIdentity; add a new surface to `SURFACES` below to hold it to the same rule.
import "@intentic/testing/dom";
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
    app.mount(el);
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
    await nextTick();
    return el;
};

// The minimum a sign-in screen owes: something pressable. jsdom has no layout, so presence and enabled-ness stand
// in for visibility.
const pressable = (el: HTMLElement): HTMLButtonElement[] => [...el.querySelectorAll(`button`)].filter((button) => !button.disabled);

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

describe(`in the desktop app's own window`, () => {
    beforeEach(() => {
        desktopVersion.mockReturnValue(`1.2.3`);
    });

    for (const { name, component } of SURFACES) {
        it(`${name} offers a control that leads somewhere`, async () => {
            const el = await mount(component);

            expect(pressable(el).length, `${name} left the reader with nothing to press`).toBeGreaterThan(0);
        });

        it(`${name} hands sign-in to the real browser`, async () => {
            const el = await mount(component);
            for (const control of pressable(el)) {
                control.click();
            }
            await nextTick();

            // The one thing this window can complete; anything else is a dead end no matter how convincing the button
            // looks.
            expect(signInThroughBrowser, `${name} never reached the browser hand-off`).toHaveBeenCalledTimes(1);
        });
    }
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

    for (const { name, component } of SURFACES.filter((surface) => surface.component !== DesktopAuth)) {
        it(`${name} never hands sign-in to a browser, and offers Google on the phone`, async () => {
            const el = await mount(component);
            for (const control of pressable(el)) {
                control.click();
            }
            await nextTick();

            expect(signInThroughBrowser, `${name} reached for a browser this screen does not have`).not.toHaveBeenCalled();
            expect(el.textContent).not.toContain(`Continue with Google`);
            expect(el.textContent).not.toContain(`in your browser`);
            expect(el.querySelector(`[data-testid="phone-sign-in"]`), `${name} offered no way to Google`).not.toBeNull();
            expect(el.textContent).toContain(`Scan with your phone`);
        });
    }

    // The workspace face's own sign-in, over the view (SignInDialog.vue): the phone's code and the emailed code, even
    // from a platform that says it offers Google only (an unanswered ask, as here, reads as that).
    it(`the desktop app's sign-in dialog offers the phone's code and the emailed code`, async () => {
        askSignIn(`/`, `asked`);
        await mount(SignInDialog);
        await new Promise((resolve) => setTimeout(resolve));
        await nextTick();

        const text = document.body.textContent ?? ``;
        expect(text).not.toContain(`Continue with Google`);
        expect(text).not.toContain(`Finish in your browser`);
        expect(document.body.querySelector(`[data-testid="phone-sign-in"]`)).not.toBeNull();
        expect(document.body.querySelector(`input[type="email"]`)).not.toBeNull();
        dismissSignIn();
    });
});

describe(`in an ordinary browser`, () => {
    for (const { name, component } of SURFACES) {
        it(`${name} puts Google's own button up and never mentions the app hand-off`, async () => {
            const el = await mount(component);

            expect(renderButton, `${name} showed no Google button where one works`).toHaveBeenCalledTimes(1);
            expect(signInThroughBrowser, `${name} sent an ordinary browser to the desktop app`).not.toHaveBeenCalled();
            expect(el.textContent).not.toContain(`in your browser`);
        });
    }
});
