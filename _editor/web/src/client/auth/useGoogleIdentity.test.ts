import "@intentic/testing/dom";
import { within } from "@intentic/base/async";
import { advanceTimersByTimeAsync, freshImport } from "@intentic/testing/bun";
import { ref } from "vue";
import { idTokenClaims } from "./googleToken";

// The Google credential one page holds (useGoogleIdentity.ts): whose it is and where it is kept, which account Google is
// asked for, how a mint ends, and the desktop webview, which Google does not talk to. Google's script is a stand-in.

// Overrides bun.setup.ts's empty client id, so the storage keys below are the real ones.
window.env = {
    production: false,
    api: { url: `http://localhost` },
    auth: { googleClientId: `client-id` },
    analytics: { posthogKey: ``, posthogHost: `` },
    afterSignOut: ``,
};

const desktopVersion = jest.fn<() => string | undefined>();
jest.doMock(`../../app/environments/desktop`, () => ({ desktopVersion: () => desktopVersion() }));
const track = jest.fn();
jest.doMock(`../../app/analytics`, () => ({ track, replaySessionId: () => undefined }));
// The platform's half of the desktop app's silent attempt: who is signed in, and the credential it holds for them.
const signedIn = ref<{ email: string } | null>(null);
jest.doMock(`./useAuth`, () => ({ useAuth: () => ({ user: signedIn }) }));
const platformToken = jest.fn<() => Promise<{ idToken?: string }>>();
jest.doMock(`../../lib/useApi`, () => ({ apiClient: { desktop: { googleIdToken: () => platformToken() } } }));

const { enterAccount, resetAccountBoundaryForTests } = await import(`../../lib/accounts/accountBoundary`);
const { resetAccountPartitionForTests } = await import(`../../app/storage/browserStorage`);

// The module is one instance holding one credential and one mint, so each test takes its own copy.
const fresh = async () => {
    const { useGoogleIdentity } = await freshImport<typeof import("./useGoogleIdentity")>("./useGoogleIdentity", import.meta.url);
    return useGoogleIdentity();
};

const segment = (value: unknown): string => btoa(JSON.stringify(value)).replace(/\+/g, `-`).replace(/\//g, `_`).replace(/=+$/, ``);
const credential = (email: string, livesForMs = 3_600_000): string =>
    `header.${segment({ email, exp: Math.floor((Date.now() + livesForMs) / 1000) })}.signature`;

const ADA = { id: `acc-a`, email: `ada@example.com` };
const ADA_KEY = `intentic@${ADA.id}/intentic.gid.client-id`;
const ADAS = credential(ADA.email);
const ANOTHERS = credential(`bea@example.com`);
// What a clock set an hour ahead makes of a token Google just minted: already inside the near-expiry guard.
const STALE = credential(ADA.email, 30_000);

interface GisConfig {
    readonly auto_select?: boolean;
    readonly login_hint?: string;
    readonly callback: (response: { readonly credential: string }) => void;
}
const initialize = jest.fn<(config: GisConfig) => void>();
const renderButton = jest.fn();
const prompt = jest.fn();
const disableAutoSelect = jest.fn();

// What a press in Google's chooser, or on its button, does: GIS calls the callback it was last initialized with.
const choose = (given: string): void => initialize.mock.calls.at(-1)?.[0].callback({ credential: given });
// The mint runs several awaits deep (script wait, initialize, prompt); a macrotask flush avoids counting ticks.
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

// One Tap closing at once, as GIS hands it to the prompt's listener.
const closesWith = (closed: { readonly skipped?: boolean; readonly dismissed?: string }): void => {
    prompt.mockImplementation((listener: (moment: unknown) => void) =>
        listener({
            isSkippedMoment: () => closed.skipped === true,
            isDismissedMoment: () => closed.dismissed !== undefined,
            getDismissedReason: () => closed.dismissed ?? ``,
        }),
    );
};

beforeEach(() => {
    for (const spy of [desktopVersion, track, platformToken, initialize, renderButton, prompt, disableAutoSelect]) {
        spy.mockReset();
    }
    signedIn.value = null;
    platformToken.mockResolvedValue({});
    window.google = { accounts: { id: { initialize, renderButton, prompt, cancel: jest.fn(), disableAutoSelect } } };
});

afterEach(() => {
    jest.useRealTimers();
    delete window.google;
    localStorage.clear();
    resetAccountPartitionForTests();
    resetAccountBoundaryForTests();
});

it(`only accepts a JWT-shaped Google credential with a real expiry and email`, () => {
    const claims = { exp: 2_000_000_000, email: ADA.email };
    expect(idTokenClaims(`h.${segment(claims)}.s`)).toEqual({ expiresAt: 2_000_000_000_000, email: ADA.email });
    for (const refused of [`not-a-jwt`, `h.${segment({ email: ADA.email })}.s`, `h.${segment({ exp: 2_000_000_000 })}.s`, `a.${segment(claims)}.`]) {
        expect(idTokenClaims(refused)).toBeUndefined();
    }
});

describe(`whose credential it is`, () => {
    it(`asks Google for the page's account and keeps the credential in that account's drawer alone`, async () => {
        enterAccount(ADA);
        const { getIdToken } = await fresh();
        const minted = getIdToken({ gate: false });
        await flush();
        expect(initialize.mock.calls.at(-1)?.[0]).toMatchObject({ auto_select: true, login_hint: ADA.email });
        choose(ADAS);

        expect(await minted).toBe(ADAS);
        expect(Object.entries(localStorage).filter(([, value]) => value === ADAS)).toEqual([[ADA_KEY, ADAS]]);
    });

    it(`hands a credential minted for another account to its caller alone, and keeps the page's own as it was`, async () => {
        enterAccount(ADA);
        localStorage.setItem(ADA_KEY, ADAS);
        const { getIdToken, signedInEmail } = await fresh();
        expect(await getIdToken()).toBe(ADAS);

        const other = getIdToken({ forAnotherAccount: true });
        await flush();
        choose(ANOTHERS);

        expect(await other).toBe(ANOTHERS);
        expect(Object.values(localStorage)).not.toContain(ANOTHERS);
        expect(signedInEmail.value).toBe(ADA.email);
        expect(await getIdToken()).toBe(ADAS);
    });

    // Google answers with the account already approved for this client unless told not to, so a switch that asked the
    // ordinary way was handed back the very account the reader just rejected.
    it(`answers a switch with the account the reader picked, asked with no hint, no auto-select and no silent attempt`, async () => {
        enterAccount(ADA);
        localStorage.setItem(ADA_KEY, ADAS);
        const { getIdToken, signedInEmail } = await fresh();

        const switched = getIdToken({ pick: true });
        await flush();
        const asked = initialize.mock.calls.at(-1)?.[0];
        expect([asked?.auto_select, asked?.login_hint, disableAutoSelect.mock.calls.length, prompt.mock.calls.length]).toEqual([
            false,
            undefined,
            1,
            0,
        ]);
        choose(ANOTHERS);

        expect(await switched).toBe(ANOTHERS);
        expect(signedInEmail.value).toBe(`bea@example.com`);
        expect(localStorage.getItem(ADA_KEY)).toBe(ANOTHERS);
    });
});

// Pressing Google's own button restarts Google's flow, which closes the silent attempt: the gate's funnel counted each
// of those presses, sign-ins included, as an abandonment.
describe(`a silent attempt that closed`, () => {
    it(`waits on for the button the reader took instead, unreported`, async () => {
        closesWith({ dismissed: `flow_restarted` });
        const { getIdToken } = await fresh();
        const minted = getIdToken({ gate: false });
        await flush();
        choose(ADAS);

        expect(await minted).toBe(ADAS);
        await flush();
        expect(track).not.toHaveBeenCalled();
    });

    // Left waiting on Google's button, which may be closed unanswered, a warm-up held every later mint that joined it.
    it(`lets a warm-up go with nothing`, async () => {
        closesWith({ dismissed: `flow_restarted` });
        const { getIdToken } = await fresh();
        expect(await getIdToken({ silent: true })).toBeUndefined();
    });
});

// A credential this module refused used to end the mint of a page showing Google's own button: the page said nothing, and
// every later press was dropped, since no mint was waiting on it.
describe(`a credential Google handed back and this module refused`, () => {
    it(`leaves a page with its own button waiting, so the next press still signs in, and caches nothing`, async () => {
        const { getIdToken, refusedCredentials } = await fresh();
        const minted = getIdToken({ gate: false });
        await flush();
        choose(STALE);

        expect(await Promise.race([minted, flush().then(() => `pending`)])).toBe(`pending`);
        expect([refusedCredentials.value, Object.values(localStorage)]).toEqual([1, []]);

        choose(ADAS);
        expect(await minted).toBe(ADAS);
    });

    it(`ends a gate's mint, since the next ask raises the gate afresh`, async () => {
        const { getIdToken } = await fresh();
        const minted = getIdToken();
        await flush();
        choose(STALE);
        expect(await minted).toBeUndefined();
    });
});

// A mint ended before it finished (a sign-out, a switch) went on, and spoke for whichever mint came after it.
describe(`a retired mint`, () => {
    // Google's script as a page that has not fetched it yet holds it: absent until its tag reports the load.
    const loadGisLater = (): (() => void) => {
        const gis = window.google;
        delete window.google;
        return () => {
            window.google = gis;
            document.querySelector(`script[src^="https://accounts.google.com/gsi/client"]`)?.dispatchEvent(new Event(`load`));
        };
    };

    it(`asks Google nothing once the script loads after a sign-out, and its caller gets nothing`, async () => {
        const load = loadGisLater();
        const { getIdToken, clearCredential, needsSignIn } = await fresh();
        const minted = getIdToken();
        await flush();
        clearCredential();
        load();

        expect(await within(minted, 1_000, `still waiting`)).toBeUndefined();
        expect([prompt.mock.calls.length, needsSignIn.value]).toEqual([0, false]);
    });

    it(`hands its callers nothing when a switch replaces it before the script loads`, async () => {
        const load = loadGisLater();
        const { getIdToken } = await fresh();
        const first = getIdToken();
        await flush();
        const switched = getIdToken({ pick: true });
        load();

        expect(await within(first, 1_000, `still waiting`)).toBeUndefined();
        await flush();
        choose(ANOTHERS);
        expect(await switched).toBe(ANOTHERS);
    });

    it(`leaves no silent guard behind to report against the switch that replaced it`, async () => {
        jest.useFakeTimers();
        const { getIdToken } = await fresh();
        void getIdToken();
        await advanceTimersByTimeAsync(0);
        expect(prompt).toHaveBeenCalledTimes(1);

        void getIdToken({ pick: true });
        await advanceTimersByTimeAsync(10_000);
        jest.useRealTimers();
        await flush();
        expect(track).not.toHaveBeenCalled();
    });
});

// Google refuses OAuth in the desktop webview, so a button there renders and does nothing and the silent attempt stalls
// for its whole guard; the app's silent attempt is the credential the platform holds for a signed-in account.
describe(`inside the desktop app`, () => {
    beforeEach(() => desktopVersion.mockReturnValue(`1.2.3`));

    // The mint's own microtasks and module loads, with no clock advanced.
    const settleMint = async (): Promise<void> => {
        jest.useFakeTimers();
        for (let round = 0; round < 10; round += 1) {
            await advanceTimersByTimeAsync(0);
        }
    };

    it(`never draws Google's button, which an ordinary browser does`, async () => {
        const identity = await fresh();
        expect(await identity.renderButton(document.createElement(`div`), true)).toBe(false);
        expect(renderButton).not.toHaveBeenCalled();
        desktopVersion.mockReturnValue(undefined);
        expect(await identity.renderButton(document.createElement(`div`), true)).toBe(true);
    });

    it(`takes the credential the platform holds, once, so a sandbox opens with no trip to the browser`, async () => {
        signedIn.value = { email: ADA.email };
        platformToken.mockResolvedValue({ idToken: ADAS });
        const { getIdToken, needsSignIn } = await fresh();

        expect([await getIdToken(), await getIdToken()]).toEqual([ADAS, ADAS]);
        expect([platformToken.mock.calls.length, needsSignIn.value]).toEqual([1, false]);
    });

    // Asked of the platform only with a session (a sessionless call tears the signed-in runtime down) and never on a
    // switch, where the account being left is the one it would vouch for.
    it.each([
        [`nobody is signed in`, null, {}, 0],
        [`the platform holds nothing`, ADA, {}, 1],
        [`the reader is changing accounts`, ADA, { pick: true }, 0],
    ] as const)(`raises the hand-off at once when %s`, async (_case, who, options, asked) => {
        signedIn.value = who === null ? null : { email: who.email };
        const { getIdToken, needsSignIn } = await fresh();
        void getIdToken(options);
        await settleMint();

        expect([needsSignIn.value, platformToken.mock.calls.length, prompt.mock.calls.length]).toEqual([true, asked, 0]);
    });
});
