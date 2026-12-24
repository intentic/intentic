// These tests mount the real page and read the first frame: Google's button must be there immediately, and the
// credential mint it races runs without the shared sign-in overlay.
import "@intentic/testing/dom";
import { type App, createApp, h, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";
import * as actualVueRouter from "vue-router";

// Mounting reads matchMedia (ui) and window.env (environment.ts) at module scope; see Setup.test.ts.

// The link's query params carrying the state and challenge the handoff is tied to.
const query = ref<Record<string, string>>({ state: `nonce-1`, challenge: `chal-1` });
jest.doMock(`vue-router`, () => ({
    ...actualVueRouter,
    useRouter: () => ({ replace: jest.fn() }) as never,
    useRoute: () =>
        ({
            get query() {
                return query.value;
            },
            get fullPath() {
                return `/desktop-auth?${new URLSearchParams(query.value).toString()}`;
            },
        }) as never,
}));

// A mint that never settles, since a silent attempt going quiet is what these tests read on the first frame.
const getIdToken = jest.fn<(options?: { gate?: boolean; usableFor?: number }) => Promise<string | undefined>>(() => new Promise<never>(() => {}));
// An ordinary browser, where Google's button renders; the webview refusal case is signInSurfaces.test.ts's case.
const renderButton = jest.fn<(parent: HTMLElement, dark: boolean) => Promise<boolean>>().mockResolvedValue(true);
const adoptIdToken = jest.fn<(credential: string) => boolean>().mockReturnValue(true);
// Bumped by the module each time it refuses an answer Google gave (useGoogleIdentity.refused.test.ts).
const refusedCredentials = ref(0);
// The mint the router starts on arrival, called off for an account with no Google sign-in.
const cancelSignIn = jest.fn();
jest.doMock(`../../client/auth/useGoogleIdentity`, () => ({
    useGoogleIdentity: () => ({ getIdToken, renderButton, adoptIdToken, refusedCredentials, cancelSignIn }),
}));
// The stall's funnel event, recorded rather than sent.
const track = jest.fn();
jest.doMock(`../../app/analytics`, () => ({ track, replaySessionId: () => undefined }));
const signInWithGoogle = jest.fn<(callbackPath?: string) => Promise<void>>().mockResolvedValue(undefined);
// What this window's session resolves to; null means a signed-out browser, covered by the tests below.
const user = ref<{ email: string; signInMethods?: (`google` | `email`)[] } | null>({ email: `owner@example.com` });
const refresh = jest.fn<() => Promise<{ email: string } | null>>().mockResolvedValue(null);
const signInWithGoogleCredential = jest.fn<(idToken: string) => Promise<void>>().mockResolvedValue(undefined);
jest.doMock(`../../client/auth/useAuth`, () => ({ useAuth: () => ({ user, refresh, signInWithGoogle, signInWithGoogleCredential }) }));
// The ways in the platform offers (signInOptions.ts).
const signInOptions = jest.fn<() => Promise<{ google: boolean; email: boolean }>>();
const handoff = jest.fn();
// The credential the platform already holds; undefined means it holds nothing usable.
const googleIdToken = jest.fn<() => Promise<{ idToken?: string }>>().mockResolvedValue({});
jest.doMock(`../../lib/useApi`, () => ({ apiClient: { desktop: { handoff, googleIdToken }, me: { signInOptions } } }));

// A Google credential shaped like idTokenClaims actually reads one, so the page's freshness check and its identity
// check both run for real, not against a stub.
const credential = (livesForMs: number, email = `owner@example.com`): string => {
    const payload = { email, exp: Math.floor((Date.now() + livesForMs) / 1000) };
    const body = btoa(JSON.stringify(payload)).replace(/\+/g, `-`).replace(/\//g, `_`).replace(/=+$/, ``);
    return `header.${body}.signature`;
};

const { default: DesktopAuth } = await import("./DesktopAuth.vue");

let app: App | undefined;
const mount = async (): Promise<HTMLElement> => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(DesktopAuth) });
    app.component(`Icon`, IconStub);
    app.mount(el);
    // Awaits several deep (session, platform, Google); a macrotask flush avoids hardcoding a tick count.
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
    await nextTick();
    return el;
};

beforeEach(() => {
    // The hand-offs this browser finished, which a finished test would otherwise leave spent for the next one.
    localStorage.clear();
    query.value = { state: `nonce-1`, challenge: `chal-1` };
    user.value = { email: `owner@example.com` };
    // Reset, not clear: a test that gave the mint an answer must not leave it answering for the next one. A reset
    // drops the implementation as well as the calls, so the mint that never settles is put back by hand.
    getIdToken.mockReset().mockImplementation(() => new Promise<never>(() => {}));
    renderButton.mockClear();
    adoptIdToken.mockClear();
    signInWithGoogle.mockClear();
    refresh.mockReset().mockResolvedValue(null);
    signInWithGoogleCredential.mockReset().mockResolvedValue(undefined);
    handoff.mockReset();
    googleIdToken.mockReset().mockResolvedValue({});
    cancelSignIn.mockReset();
    signInOptions.mockReset().mockResolvedValue({ google: true, email: false });
    refusedCredentials.value = 0;
    track.mockReset();
    // A browser with FedCM, as on /login's tests; a test that wants one without it leaves this out.
    Object.assign(window, { IdentityCredential: {} });
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    Reflect.deleteProperty(window, `IdentityCredential`);
});

it(`puts Google's button up the moment the platform says it holds nothing, with no timer between`, async () => {
    await mount();

    // No fake clock; the button only waits on whether the platform already holds the credential.
    expect(renderButton).toHaveBeenCalledTimes(1);
    expect(renderButton.mock.calls[0]?.[0]).toBeInstanceOf(HTMLElement);
});

it(`asks for the token without the shared sign-in overlay, and only one with real life left`, async () => {
    await mount();

    // `gate: false` skips the redundant overlay button. `usableFor` requires enough life to survive setup after a
    // fresh install, not just this page. `pick` is off on the ordinary road: a silent re-auth is welcome here.
    expect(getIdToken).toHaveBeenCalledWith({ gate: false, usableFor: expect.any(Number), pick: false });
    expect(getIdToken.mock.calls[0]?.[0]?.usableFor).toBeGreaterThanOrEqual(10 * 60 * 1000);
});

it(`says what the button is for while the sign-in is outstanding`, async () => {
    const el = await mount();

    expect(el.textContent).toContain(`Continue with Google`);
    // Belongs to a later wait; showing it now would describe a step that hasn't started.
    expect(el.textContent).not.toContain(`Handing your sign-in`);
});

// Signed in already in-app and in-browser; a Google button here would be a redundant third consent, so the
// platform's own credential is used and Google is never shown.
it(`finishes with no Google surface at all when the platform already holds the credential`, async () => {
    googleIdToken.mockResolvedValue({ idToken: credential(60 * 60 * 1000) });
    handoff.mockResolvedValue({ handoff: `row-1` });

    const el = await mount();
    await nextTick();

    expect(handoff).toHaveBeenCalledWith({ idToken: expect.any(String), challenge: `chal-1` });
    expect(renderButton).not.toHaveBeenCalled();
    expect(getIdToken).not.toHaveBeenCalled();
    expect(el.textContent).not.toContain(`Continue with Google`);
});

// Same credential this browser's own sandbox gate wants, so one fetch settles both instead of a second Google
// prompt.
it(`keeps the platform's credential for this browser too`, async () => {
    const held = credential(60 * 60 * 1000);
    googleIdToken.mockResolvedValue({ idToken: held });
    handoff.mockResolvedValue({ handoff: `row-1` });

    await mount();
    await nextTick();

    expect(adoptIdToken).toHaveBeenCalledWith(held);
});

// This token leaves for a process that may not spend it for a while; one the daemon would reject on arrival is
// worth nothing, so fall back to Google's button.
it(`treats a nearly-dead held credential as nothing held`, async () => {
    googleIdToken.mockResolvedValue({ idToken: credential(60 * 1000) });

    const el = await mount();
    await nextTick();

    expect(handoff).not.toHaveBeenCalled();
    expect(renderButton).toHaveBeenCalledTimes(1);
    expect(el.textContent).toContain(`Continue with Google`);
});

// A platform that can't answer this at all (older or self-hosted build) isn't an error; it's the same as holding
// nothing.
it(`falls back to Google's button when the platform cannot answer`, async () => {
    googleIdToken.mockRejectedValue(new Error(`no such route`));

    const el = await mount();
    await nextTick();

    expect(renderButton).toHaveBeenCalledTimes(1);
    expect(el.textContent).toContain(`Continue with Google`);
    expect(el.textContent).not.toContain(`Couldn't finish signing in`);
});

// Covers a Google button that renders but silently does nothing (blocked frame, extension, rejected origin); the
// escape hatch needs none of that machinery to work.
it(`always offers Google's own page while the embedded button is up`, async () => {
    const el = await mount();
    await nextTick();

    const escape = [...el.querySelectorAll(`button`)].find((node) => node.textContent?.includes(`Google's own page`));

    escape?.dispatchEvent(new MouseEvent(`click`, { bubbles: true }));
    await nextTick();

    // Same link: state and challenge intact, so the handoff resumes on return.
    expect(signInWithGoogle).toHaveBeenCalledWith(expect.stringContaining(`state=nonce-1`));
    expect(signInWithGoogle.mock.calls[0]?.[0]).toContain(`challenge=chal-1`);
});

// The OS browser the app opens is the reader's default, Firefox as often as not, where Google's button can only open a
// pop-up that fails without a word; the road around it is a real button there, and the primary one once a press failed.
describe(`where Google's button can only open a pop-up`, () => {
    const googlesPage = (el: HTMLElement): HTMLButtonElement | undefined =>
        [...el.querySelectorAll(`button`)].find((node) => node.textContent?.includes(`Continue on Google's page`));

    beforeEach(() => {
        Reflect.deleteProperty(window, `IdentityCredential`);
    });

    it(`offers Google's own page as a button beside Google's`, async () => {
        const el = await mount();
        await nextTick();

        expect(googlesPage(el)?.className ?? ``).toContain(`p-button-secondary`);
        googlesPage(el)?.click();
        await nextTick();

        expect(renderButton).toHaveBeenCalledTimes(1);
        expect(signInWithGoogle).toHaveBeenCalledWith(expect.stringContaining(`state=nonce-1`));
    });

    // The mint keeps waiting on the button after a refusal, so the note goes beside it rather than into the failure box,
    // whose Try again would start a second hand-off racing the first.
    it(`says why a refused answer did not sign in, and keeps Google's button up`, async () => {
        const el = await mount();
        await nextTick();

        refusedCredentials.value += 1;
        await nextTick();

        expect(el.textContent).toContain(`its clock may be wrong`);
        expect(el.textContent).not.toContain(`Try again`);
        expect(el.querySelector(`.entry-socket-slot`)).not.toBeNull();
        expect(googlesPage(el)?.className ?? ``).toContain(`p-button`);
        expect(googlesPage(el)?.className).not.toContain(`p-button-secondary`);
    });
});

// The default OS browser the app opens is often signed out or on another account; this is the ordinary case, not
// an edge one.
it(`signs an unsigned browser in with the credential it minted, and hands the same one over`, async () => {
    user.value = null;
    const minted = credential(60 * 60 * 1000);
    getIdToken.mockResolvedValueOnce(minted);
    handoff.mockResolvedValue({ handoff: `row-1` });

    await mount();

    // One Google interaction serves twice: it signs the user in and is the credential the daemon verifies.
    expect(signInWithGoogleCredential).toHaveBeenCalledWith(minted);
    expect(handoff).toHaveBeenCalledWith({ idToken: minted, challenge: `chal-1` });
});

// A sessionless call gets a 401, which tears down the signed-in runtime, including any Google mint in flight.
// Asking at all is the bug.
it(`asks the platform for a credential it cannot be holding`, async () => {
    user.value = null;

    await mount();

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(googleIdToken).not.toHaveBeenCalled();
});

// A signed-in browser keeps its account; re-spending the token would silently switch it to whichever account
// Google answers with.
it(`leaves a signed-in browser on the account it is already using`, async () => {
    googleIdToken.mockResolvedValue({});
    getIdToken.mockResolvedValueOnce(credential(60 * 60 * 1000));
    handoff.mockResolvedValue({ handoff: `row-1` });

    await mount();

    expect(signInWithGoogleCredential).not.toHaveBeenCalled();
    expect(handoff).toHaveBeenCalledTimes(1);
});

// THE PAIR THAT NAMED TWO PEOPLE. The one-time token signs the app into THIS BROWSER'S Intentic session while the
// Google token names whoever Google answered with here; handed over together, the app opens on a sandbox its own
// credential cannot unlock, and every screen in it looks correct while saying so.
it(`refuses to hand over a Google account that is not this browser's Intentic account`, async () => {
    getIdToken.mockResolvedValueOnce(credential(60 * 60 * 1000, `someone.else@example.com`));

    const el = await mount();

    expect(handoff).not.toHaveBeenCalled();
    // The browser's own account is not switched behind the reader either; the fork asks.
    expect(signInWithGoogleCredential).not.toHaveBeenCalled();
    expect(el.textContent).toContain(`someone.else@example.com`);
    expect(el.textContent).toContain(`owner@example.com`);
});

// The fork's first road: the Google account that answered becomes this browser's Intentic account too, and the pair
// crossing to the app then names one person.
it(`hands over once the reader takes the Google account as their Intentic one`, async () => {
    const other = credential(60 * 60 * 1000, `someone.else@example.com`);
    getIdToken.mockResolvedValue(other);
    signInWithGoogleCredential.mockImplementation(async () => {
        user.value = { email: `someone.else@example.com` };
    });
    handoff.mockResolvedValue({ handoff: `row-1` });

    const el = await mount();
    [...el.querySelectorAll(`button`)].find((node) => node.textContent?.includes(`Continue as`))?.click();
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();

    expect(signInWithGoogleCredential).toHaveBeenCalledWith(other);
    expect(handoff).toHaveBeenCalledWith({ idToken: other, challenge: `chal-1` });
});

// The app's "Switch Google account", arriving as `?switch=1`. Every road that answers without asking is refused —
// including the credential the platform holds, which names the account being left behind.
it(`asks Google's chooser and skips the platform's credential when the app asked for a switch`, async () => {
    query.value = { state: `nonce-1`, challenge: `chal-1`, switch: `1` };
    googleIdToken.mockResolvedValue({ idToken: credential(60 * 60 * 1000) });

    const el = await mount();

    expect(googleIdToken).not.toHaveBeenCalled();
    expect(getIdToken).toHaveBeenCalledWith({ gate: false, usableFor: expect.any(Number), pick: true });
    expect(handoff).not.toHaveBeenCalled();
    expect(el.textContent).toContain(`Pick the Google account`);
});

// The app's "Add another account" from a browser signed in by email alone: that session is the account being left, and the
// page handed it over again, unasked, every time.
it(`asks for another account on a switch from an email-only one, by Google or by a code`, async () => {
    query.value = { state: `nonce-1`, challenge: `chal-1`, switch: `1` };
    user.value = { email: `ana@corp.example`, signInMethods: [`email`] };
    signInOptions.mockResolvedValue({ google: true, email: true });

    const el = await mount();

    expect(handoff).not.toHaveBeenCalled();
    expect(renderButton).toHaveBeenCalledTimes(1);
    // The code signs in beside this browser's account, and comes back with nothing left to pick.
    const link = new URL(el.querySelector<HTMLAnchorElement>(`a.escape`)?.href ?? ``, `https://app.test`);
    expect({ page: link.pathname, add: link.searchParams.get(`add`), returnTo: link.searchParams.get(`returnTo`) }).toEqual({
        page: `/login`,
        add: `1`,
        returnTo: `/desktop-auth?state=nonce-1&challenge=chal-1`,
    });
});

it(`says a cancel on Google's own page, and waits for the reader instead of starting over`, async () => {
    query.value = { state: `nonce-1`, challenge: `chal-1`, error: `access_denied` };

    const el = await mount();

    expect(el.textContent).toContain(`You left Google's page before it finished.`);
    expect(getIdToken).not.toHaveBeenCalled();
});

it(`says so when Google's own page could not be opened`, async () => {
    const el = await mount();
    signInWithGoogle.mockRejectedValueOnce(new Error(`Couldn't start Google's sign-in.`));

    [...el.querySelectorAll(`button`)].find((button) => button.classList.contains(`escape`))?.click();
    await new Promise((resolve) => setTimeout(resolve));

    expect(el.textContent).toContain(`Couldn't start Google's sign-in.`);
});

it(`asks Google for nothing when the link is missing its handoff values`, async () => {
    query.value = {};

    const el = await mount();

    expect(getIdToken).not.toHaveBeenCalled();
    expect(renderButton).not.toHaveBeenCalled();
    expect(el.textContent).toContain(`missing the value that ties it to your app`);
});

// A browser restoring its tabs reopened a hand-off finished five hours earlier, and the page started it over ("The
// app is waiting") for an app that had stopped waiting long ago.
it(`says a restored tab's hand-off is done, and starts nothing again`, async () => {
    googleIdToken.mockResolvedValue({ idToken: credential(60 * 60 * 1000) });
    handoff.mockResolvedValue({ handoff: `row-1` });
    await mount();
    await nextTick();
    expect(handoff).toHaveBeenCalledTimes(1);
    app?.unmount();
    document.body.innerHTML = ``;

    const el = await mount();

    expect(handoff).toHaveBeenCalledTimes(1);
    expect(googleIdToken).toHaveBeenCalledTimes(1);
    expect(getIdToken).not.toHaveBeenCalled();
    expect(el.textContent).toContain(`Done: this sign-in already reached the app. You can close this tab.`);

    // The same page opened again by the app's press can be one whose sign-in never reached it (a browser that refused to
    // launch the app without a click): sending again is a press away, and only on that press.
    const again = [...el.querySelectorAll(`button`)].filter((button) => button.textContent?.includes(`Send it again`));
    expect(again).toHaveLength(1);
    again[0]?.click();
    await new Promise((resolve) => setTimeout(resolve));
    expect(handoff).toHaveBeenCalledTimes(2);
});

// A lost link shows as the gap between what the browser sent and what the app counted (redeemHandoff.ts): each send
// says whether the page held a click, which is what Chrome asks of every launch after its first.
it(`counts each send with whether the page held a click`, async () => {
    googleIdToken.mockResolvedValue({ idToken: credential(60 * 60 * 1000) });
    handoff.mockResolvedValue({ handoff: `row-1` });
    await mount();
    await nextTick();

    const sent = track.mock.calls.filter(([event]) => event === `desktop_handoff_sent`);
    expect(sent).toHaveLength(1);
    // Nothing but the count and the click: no address, no id.
    expect(sent[0]?.[1]).toEqual({ sends: expect.any(Number), user_activation: undefined });
});

it(`still runs a hand-off the app asked for since`, async () => {
    googleIdToken.mockResolvedValue({ idToken: credential(60 * 60 * 1000) });
    handoff.mockResolvedValue({ handoff: `row-1` });
    await mount();
    await nextTick();
    app?.unmount();
    document.body.innerHTML = ``;

    query.value = { state: `nonce-2`, challenge: `chal-2` };
    await mount();
    await nextTick();

    expect(handoff).toHaveBeenLastCalledWith({ idToken: expect.any(String), challenge: `chal-2` });
    expect(handoff).toHaveBeenCalledTimes(2);
});

// An account that signs in by email code alone has no Google account to mint a token for: the session crosses alone,
// and the app's webview asks the platform for identity assertions with it.
it(`hands an email account's session over with no Google token, and calls off the mint started on arrival`, async () => {
    user.value = { email: `ana@corp.example`, signInMethods: [`email`] };
    handoff.mockResolvedValue({ handoff: `row-1` });

    const el = await mount();
    await nextTick();

    expect(handoff).toHaveBeenCalledWith({ challenge: `chal-1` });
    expect(cancelSignIn).toHaveBeenCalledTimes(1);
    expect({ held: googleIdToken.mock.calls.length, minted: getIdToken.mock.calls.length, button: renderButton.mock.calls.length }).toEqual({
        held: 0,
        minted: 0,
        button: 0,
    });
    expect(el.textContent).not.toContain(`Continue with Google`);
});

// An account with both ways in still sends the Google proof its sandboxes may want.
it(`keeps minting for an account that also signs in with Google`, async () => {
    user.value = { email: `owner@example.com`, signInMethods: [`google`, `email`] };
    googleIdToken.mockResolvedValue({ idToken: credential(60 * 60 * 1000) });
    handoff.mockResolvedValue({ handoff: `row-1` });

    await mount();
    await nextTick();

    expect(handoff).toHaveBeenCalledWith({ idToken: expect.any(String), challenge: `chal-1` });
    expect(cancelSignIn).not.toHaveBeenCalled();
});

// Opened from the code Intentic OS's screen shows: the computer finds the hand-off on the platform by itself, so the phone
// sends no link back to an app it does not have, and says where the sign-in went.
describe(`on the reader's phone`, () => {
    it(`hands the sign-in over, and sends the reader back to their computer`, async () => {
        query.value = { state: `nonce-1`, challenge: `chal-1`, phone: `1` };
        googleIdToken.mockResolvedValue({ idToken: credential(60 * 60 * 1000) });
        handoff.mockResolvedValue({ handoff: `row-1` });

        const el = await mount();
        await nextTick();

        expect(handoff).toHaveBeenCalledWith({ idToken: expect.any(String), challenge: `chal-1` });
        expect(el.textContent).toContain(`Back to your computer`);
        expect(el.textContent).not.toContain(`Back to the app`);
    });

    it(`says what signing in there does before it does it`, async () => {
        query.value = { state: `nonce-1`, challenge: `chal-1`, phone: `1` };

        const el = await mount();

        expect(el.textContent).toContain(`signs in the computer that showed you the code`);
        expect(el.textContent).toContain(`Your computer is waiting`);
    });
});

// `signin_completed` counts a Google sign-in that went through: here, the credential handed over to the app. One the page
// refuses to hand over (it names someone else) signed nobody in, and the hand-off the reader then takes counts once.
describe(`counting the sign-in`, () => {
    const completions = (): number => track.mock.calls.filter(([event]) => event === `signin_completed`).length;

    it(`counts the credential once it has been handed over`, async () => {
        user.value = null;
        getIdToken.mockResolvedValueOnce(credential(60 * 60 * 1000));
        handoff.mockResolvedValue({ handoff: `row-1` });

        await mount();

        expect(handoff).toHaveBeenCalledTimes(1);
        expect(track).toHaveBeenCalledWith(`signin_completed`, { method: `google`, surface: `desktop-auth`, stall_shown: false });
        expect(completions()).toBe(1);
    });

    it(`does not count a credential it refused to hand over, and counts the hand-off taken after once`, async () => {
        const other = credential(60 * 60 * 1000, `someone.else@example.com`);
        getIdToken.mockResolvedValue(other);
        signInWithGoogleCredential.mockImplementation(async () => {
            user.value = { email: `someone.else@example.com` };
        });
        handoff.mockResolvedValue({ handoff: `row-1` });

        const el = await mount();
        expect(completions()).toBe(0);

        [...el.querySelectorAll(`button`)].find((node) => node.textContent?.includes(`Continue as`))?.click();
        await new Promise((resolve) => setTimeout(resolve));
        await nextTick();

        expect(handoff).toHaveBeenCalledTimes(1);
        expect(completions()).toBe(1);
    });

    it(`does not count a hand-off the platform refused`, async () => {
        user.value = null;
        getIdToken.mockResolvedValueOnce(credential(60 * 60 * 1000));
        handoff.mockRejectedValue(new Error(`refused`));

        await mount();

        expect(completions()).toBe(0);
    });
});
