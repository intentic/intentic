// The login page against the real credential module, with Google's script stood in for: Login.test.ts holds the page to
// what the module answers, this holds the two together where a reader met them failing. On a browser without FedCM a
// press of Google's button opens a pop-up the page cannot see; one that came back with nothing, or with an answer the
// module refused, left a button that looked dead and, after a refusal, was.
import "@intentic/testing/dom";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { type App, createApp, h, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";
import * as actualVueRouter from "vue-router";
import * as actualDesktop from "../../app/environments/desktop";

// Configured client id, overriding bun.setup.ts's empty default. Assigned, not `??=`, since the setup file already ran.
(() => {
    globalThis.window.env = {
        production: false,
        api: { url: `http://localhost` },
        auth: { googleClientId: `client-id` },
        analytics: { posthogKey: ``, posthogHost: `` },
        afterSignOut: ``,
    };
})();

const replace = jest.fn();
// The address's query, which a case sets: `{ add: "1" }` is the account menu's "Add another account".
const query: Record<string, string> = {};
jest.doMock(`vue-router`, () => ({
    ...actualVueRouter,
    useRouter: () => ({ push: jest.fn(), replace }) as never,
    useRoute: () => ({ query }) as never,
}));
// Leaving for the account just added, beside the one signed in (client/auth/deviceAccounts.ts).
const arriveAsAdded = jest.fn(async (_destination: string): Promise<void> => undefined);
jest.doMock(`../../client/auth/deviceAccounts`, () => ({ useDeviceAccounts: () => ({ arriveAsAdded, continueAs: jest.fn() }) }));
const signInWithGoogle = jest.fn().mockResolvedValue(undefined);
const signInWithGoogleCredential = jest.fn().mockResolvedValue(undefined);
jest.doMock(`../../client/auth/useAuth`, () => ({
    useAuth: () => ({ user: ref(null), refresh: async () => null, listDeviceSessions: async () => [], signInWithGoogle, signInWithGoogleCredential }),
}));
// An ordinary browser: the desktop webview never shows Google's button at all (signInSurfaces.test.ts). Partial, over
// the real module, for Login.test.ts's reason.
jest.doMock(`../../app/environments/desktop`, () => ({ ...actualDesktop, desktopVersion: () => undefined }));
jest.doMock(`../../app/environments/desktopDownloads`, () => ({ desktopInstaller: () => undefined }));
const track = jest.fn();
jest.doMock(`../../app/analytics`, () => ({ track, replaySessionId: () => undefined }));

const { default: Login } = await import("./Login.vue");
const { useGoogleIdentity } = await import("../../client/auth/useGoogleIdentity");

const credential = (livesForMs: number): string => {
    const payload = { email: `owner@example.com`, exp: Math.floor((Date.now() + livesForMs) / 1000) };
    const body = btoa(JSON.stringify(payload)).replace(/\+/g, `-`).replace(/\//g, `_`).replace(/=+$/, ``);
    return `header.${body}.signature`;
};
// What a clock set an hour ahead makes of a token Google just minted: already inside the module's near-expiry guard.
const STALE = credential(30_000);
const GOOD = credential(3_600_000);

// Google's script, as much of it as the page touches: the button draws itself into the page, as Google's does where it
// opens a pop-up, and an answer is GIS calling the callback it was initialized with.
const initialize = jest.fn();
const gisRenderButton = jest.fn((parent: HTMLElement) => {
    const drawn = document.createElement(`div`);
    drawn.setAttribute(`role`, `button`);
    parent.append(drawn);
});
// GIS is initialized once per window (the module is one per window), so a later test answers through the callback an
// earlier one saw initialized.
type GisConfig = { callback: (response: { credential: string }) => void };
let gisConfig: GisConfig | undefined;
const answer = (given: string): void => {
    gisConfig = (initialize.mock.calls.at(-1)?.[0] as GisConfig | undefined) ?? gisConfig;
    gisConfig!.callback({ credential: given });
};

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

let app: App | undefined;
const mount = async (): Promise<HTMLElement> => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(Login) });
    app.component(`Icon`, IconStub);
    app.mount(el);
    await flush();
    await nextTick();
    return el;
};

beforeEach(() => {
    localStorage.clear();
    delete query[`add`];
    arriveAsAdded.mockClear();
    initialize.mockReset();
    gisRenderButton.mockClear();
    replace.mockReset();
    signInWithGoogle.mockClear();
    signInWithGoogleCredential.mockClear();
    track.mockReset();
    // A first-time visitor: the silent attempt never answers, so the button is the only road.
    window.google = {
        accounts: { id: { initialize, renderButton: gisRenderButton, prompt: jest.fn(), cancel: jest.fn(), disableAutoSelect: jest.fn() } },
    };
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    // The module is one per window: the credential a test minted would sign the next one in before it began.
    useGoogleIdentity().clearCredential();
    delete window.google;
    document.body.innerHTML = ``;
    jest.restoreAllMocks();
    jest.useRealTimers();
});

it(`signs in with the next answer after one it refused, and says why the first did not`, async () => {
    const el = await mount();

    answer(STALE);
    await flush();
    await nextTick();

    expect(signInWithGoogleCredential).not.toHaveBeenCalled();
    expect(el.textContent).toContain(`its clock may be wrong`);

    answer(GOOD);
    await flush();

    expect(signInWithGoogleCredential).toHaveBeenCalledWith(GOOD);
    expect(replace).toHaveBeenCalledWith(`/`);
});

it(`tells the reader a press came back with nothing, and offers Google's own page`, async () => {
    const el = await mount();
    jest.useFakeTimers();
    let focused = true;
    jest.spyOn(Document.prototype, `hasFocus`).mockImplementation(() => focused);

    el.querySelector(`.entry-socket-slot [role="button"]`)!.dispatchEvent(new Event(`pointerdown`, { bubbles: true }));
    focused = false;
    await advanceTimersByTimeAsync(2_000);
    focused = true;
    await advanceTimersByTimeAsync(25_500);
    await nextTick();

    expect(el.textContent).toContain(`Still waiting on Google?`);
    const googlesPage = [...el.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Continue on Google's page`));
    googlesPage?.click();
    expect(signInWithGoogle).toHaveBeenCalledWith(`/`);
    // Google's button stays: it is still the one road that signs in to the platform and the sandbox at once.
    expect(el.querySelector(`.entry-socket-slot [role="button"]`)).not.toBeNull();
});

// `signin_completed` is the funnel's sign-in: a credential the platform then refuses (a client-id mismatch, no endpoint)
// signed nobody in, and counting it would hide the very failure the redirect offer exists for.
it(`counts a sign-in only once the platform has taken the credential`, async () => {
    const el = await mount();
    signInWithGoogleCredential.mockRejectedValueOnce(new Error(`client-id mismatch`));

    answer(GOOD);
    await flush();
    await nextTick();

    expect(signInWithGoogleCredential).toHaveBeenCalledWith(GOOD);
    expect(el.textContent).toContain(`Couldn't finish that sign-in`);
    expect(track).not.toHaveBeenCalledWith(`signin_completed`, expect.anything());
});

it(`counts the sign-in the platform took`, async () => {
    await mount();

    answer(GOOD);
    await flush();

    expect(replace).toHaveBeenCalledWith(`/`);
    expect(track).toHaveBeenCalledWith(`signin_completed`, { method: `google`, surface: `login`, stall_shown: false });
});

// Adding an account beside the one signed in: Google's answer is the new account's, spent on the platform as an addition
// and never kept as the signed-in account's own credential, and the page leaves as the account added.
it(`adds the account Google answered with, keeping none of its credential, and leaves as it`, async () => {
    query[`add`] = `1`;
    await mount();

    answer(GOOD);
    await flush();

    expect(signInWithGoogleCredential).toHaveBeenCalledWith(GOOD, { adding: true });
    expect([arriveAsAdded.mock.calls, replace.mock.calls]).toEqual([[[`/`]], []]);
    expect(Object.keys(localStorage).filter((key) => key.includes(`intentic.gid.`))).toEqual([]);
});

it(`sends Google's own page an add as one that asks which account`, async () => {
    query[`add`] = `1`;
    const el = await mount();
    // The road around Google's button, whichever form this browser draws it in.
    const road = [...el.querySelectorAll<HTMLButtonElement>(`button`)].find(
        (button) => button.classList.contains(`escape`) || button.textContent?.includes(`Continue on Google's page`) === true,
    );
    road?.click();
    await flush();

    expect(signInWithGoogle).toHaveBeenCalledWith(`/`, { chooseAccount: true });
});
