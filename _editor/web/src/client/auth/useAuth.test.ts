import type { User } from "@intentic/api-contract";
import { ref } from "vue";

// The platform's client as useAuth.ts drives it: the emailed-code sign-in, what counts as an answer to a session check,
// and how the account's ways in are learned: from /me, asked beside the check when this browser is signed in as someone
// (its account pointer) and after it otherwise. The platform client is stubbed at the seam.

type ClientAnswer = { data?: unknown; error?: { status?: number; code?: string; message?: string } | null };
type SendInput = { email: string; type: string; fetchOptions?: { query?: Record<string, string> } };
const sendVerificationOtp = jest.fn<(input: SendInput) => Promise<ClientAnswer>>();
const signInEmailOtp = jest.fn<(input: { email: string; otp: string }) => Promise<ClientAnswer>>();
const linkSocial = jest.fn<(input: { provider: string; callbackURL: string }) => Promise<ClientAnswer>>();
type SocialInput = { provider: string; callbackURL: string; errorCallbackURL?: string };
const signInSocial = jest.fn<(input: SocialInput) => Promise<ClientAnswer>>();
const getSession = jest.fn<() => Promise<ClientAnswer>>();
jest.doMock(`better-auth/client`, () => ({
    createAuthClient: () => ({
        getSession: () => getSession(),
        emailOtp: { sendVerificationOtp: (input: SendInput) => sendVerificationOtp(input) },
        signIn: { emailOtp: (input: { email: string; otp: string }) => signInEmailOtp(input), social: (input: SocialInput) => signInSocial(input) },
        linkSocial: (input: { provider: string; callbackURL: string }) => linkSocial(input),
    }),
}));
type AheadOption = { context?: { ahead?: boolean } };
const meGet = jest.fn<(input?: undefined, options?: AheadOption) => Promise<User | null>>();
jest.doMock(`../../lib/useApi`, () => ({ apiClient: { me: { get: (input?: undefined, options?: AheadOption) => meGet(input, options) } } }));
const clearSessions = jest.fn();
jest.doMock(`../session/sandboxSession`, () => ({ useSandboxSession: () => ({ clearSessions, retireAccountAccess: jest.fn() }) }));
jest.doMock(`./useGoogleIdentity`, () => ({ useGoogleIdentity: () => ({ clearCredential: jest.fn() }) }));
jest.doMock(`../../lib/queryPersistence`, () => ({ clearPersistedQueries: jest.fn(async () => undefined) }));
jest.doMock(`../../app/environments/local`, () => ({ localFace: () => undefined }));
jest.doMock(`../../app/environments/desktop`, () => ({ announceDesktopRoster: jest.fn(), desktopVersion: () => undefined }));
jest.doMock(`../directory/deviceDirectory`, () => ({ forgetAccount: jest.fn() }));
jest.doMock(`../directory/directState`, () => ({ directMode: ref(false) }));
jest.doMock(`@intentic/ui/skeleton-store`, () => ({ clearImprints: jest.fn(async () => undefined) }));

const { useAuth } = await import(`./useAuth`);
const { accountWaysIn } = await import(`./signInMethods`);
await import(`./emailCode`);
const { invalidatePlatformAuth } = await import(`../../lib/authLifecycle`);
const { openAccountPartition } = await import(`../../app/storage/browserStorage`);
const { platformHealth } = await import(`../../lib/platform/platformHealth`);

const SESSION_USER = { id: `u-1`, email: `ana@corp.example`, name: `Ana`, image: null };

const sessionAnswer = (): ClientAnswer => ({ data: { user: SESSION_USER, session: { token: `session-token` } }, error: null });

beforeEach(async () => {
    sendVerificationOtp.mockReset().mockResolvedValue({ data: { success: true }, error: null });
    signInEmailOtp.mockReset().mockResolvedValue({ data: {}, error: null });
    signInSocial.mockReset().mockResolvedValue({ data: {}, error: null });
    linkSocial.mockReset().mockResolvedValue({ data: {}, error: null });
    getSession.mockReset().mockResolvedValue(sessionAnswer());
    meGet.mockReset().mockResolvedValue({ ...SESSION_USER, signInMethods: [`email`] });
    // Each case starts signed out, with nothing remembered of the last account's ways in.
    openAccountPartition(undefined);
    await invalidatePlatformAuth(false);
    clearSessions.mockReset();
});

// The mail's link goes where the code was asked for: an invite, a desktop app's sign-in with its state and challenge.
it(`names where the sign-in carries on, so the mail's link can take it there`, async () => {
    await useAuth().sendEmailCode(`ana@corp.example`, { returnTo: `/desktop-auth?state=nonce&challenge=chal` });

    expect(sendVerificationOtp).toHaveBeenCalledWith({
        email: `ana@corp.example`,
        type: `sign-in`,
        fetchOptions: { query: { returnTo: `/desktop-auth?state=nonce&challenge=chal` } },
    });
});

it(`names no destination off this origin, nor the root`, async () => {
    for (const returnTo of [`//evil.example`, `https://evil.example/invite/x`, `/\\evil.example`, `/`]) {
        sendVerificationOtp.mockClear();
        await useAuth().sendEmailCode(`ana@corp.example`, { returnTo });
        expect(sendVerificationOtp).toHaveBeenCalledWith({ email: `ana@corp.example`, type: `sign-in`, fetchOptions: {} });
    }
});

it(`signs in with the code and holds the account with its ways in, for the session module too`, async () => {
    await useAuth().signInWithEmailCode(`ana@corp.example`, `123456`);

    expect(signInEmailOtp).toHaveBeenCalledWith({ email: `ana@corp.example`, otp: `123456` });
    expect(useAuth().user.value).toEqual({ ...SESSION_USER, signInMethods: [`email`] });
    expect(accountWaysIn.value).toEqual({ email: `ana@corp.example`, methods: [`email`] });
});

it(`names a wrong code, and holds no account for it`, async () => {
    signInEmailOtp.mockResolvedValue({ error: { status: 400, code: `INVALID_OTP`, message: `Invalid OTP` } });

    await expect(useAuth().signInWithEmailCode(`ana@corp.example`, `000000`)).rejects.toMatchObject({ refusal: `invalid` });
    expect(useAuth().user.value).toBeNull();
});

// Cancelled at Google with no page named for it, the reader ended on the API's own bare 404, their invite gone.
it(`has Google's page come back to the one it was pressed on, and names the account to link`, async () => {
    await useAuth().refresh();
    await useAuth().linkGoogle(`/settings?error=access_denied`);

    expect(linkSocial).toHaveBeenCalledWith(
        expect.objectContaining({ errorCallbackURL: `${globalThis.location.origin}/settings`, loginHint: `ana@corp.example` }),
    );
    await useAuth().signInWithGoogle(`/invite/tok-1`);
    expect(signInSocial).toHaveBeenCalledWith({
        provider: `google`,
        callbackURL: `${globalThis.location.origin}/invite/tok-1`,
        errorCallbackURL: globalThis.location.href,
    });
});

// The client answers a refusal rather than throwing it, and nothing looked: the press did nothing.
it(`throws what kept Google's page from opening, for the screen to say`, async () => {
    signInSocial.mockResolvedValue({ error: { status: 503 } });

    await expect(useAuth().signInWithGoogle(`/`)).rejects.toThrow(`Couldn't start Google's sign-in`);
});

// A captive portal's or proxy's 200 is no answer: it must neither sign the window out nor read as "signed out" (2026-11-09).
it.each([
    [`a captive portal's page`, `<!doctype html><title>Sign in to the hotel Wi-Fi</title>`],
    [`an object that is not a session`, { ok: true }],
])(`takes %s for no answer, signs nothing out, and reads the platform as down`, async (_case, data) => {
    getSession.mockResolvedValue({ data, error: null });
    await expect(useAuth().refresh()).rejects.toThrow();
    expect(clearSessions).not.toHaveBeenCalled();
    expect(platformHealth.down.value).toBe(true);
});

// A session check this test answers by hand, so what was asked while it was still out can be read.
const heldSessionCheck = (): ((answer: ClientAnswer) => void) => {
    let answer!: (value: ClientAnswer) => void;
    getSession.mockReturnValueOnce(
        new Promise<ClientAnswer>((resolve) => {
            answer = resolve;
        }),
    );
    return (value) => answer(value);
};

describe(`with this browser signed in as someone`, () => {
    beforeEach(() => {
        openAccountPartition(SESSION_USER.id);
    });

    it(`asks /me while the session check is still out, once, and holds the account with its ways in`, async () => {
        const answerSession = heldSessionCheck();
        const refreshed = useAuth().refresh();

        expect(meGet).toHaveBeenCalledTimes(1);
        expect(meGet).toHaveBeenCalledWith(undefined, { context: { ahead: true } });

        answerSession(sessionAnswer());
        await refreshed;
        expect(meGet).toHaveBeenCalledTimes(1);
        expect(accountWaysIn.value).toEqual({ email: SESSION_USER.email, methods: [`email`] });
    });

    // As a failed ask after the check: the account reads as a Google one, and the next check asks again.
    it(`takes a failed early ask as the ask failing, and asks again at the next check`, async () => {
        meGet.mockRejectedValueOnce(new Error(`platform down`));

        await useAuth().refresh();
        expect(meGet).toHaveBeenCalledTimes(1);
        expect(accountWaysIn.value).toEqual({ email: SESSION_USER.email, methods: undefined });

        await useAuth().refresh();
        expect(meGet).toHaveBeenCalledTimes(2);
        expect(accountWaysIn.value).toEqual({ email: SESSION_USER.email, methods: [`email`] });
    });

    // A session that ended while the browser was away: the early ask was refused, and the check says there is nobody.
    it(`holds nobody when the check finds no session, whatever the early ask met`, async () => {
        getSession.mockResolvedValue({ data: null, error: null });
        meGet.mockRejectedValueOnce(Object.assign(new Error(`Unauthorized`), { status: 401 }));

        expect(await useAuth().refresh()).toBeNull();
        expect(meGet).toHaveBeenCalledTimes(1);
        expect(accountWaysIn.value).toBeUndefined();
    });

    // The team's own answer and the account's age come from /me too: analytics.ts tags the first and times `signed_up` by the second.
    it(`holds what /me says of the account beside its ways in`, async () => {
        meGet.mockResolvedValue({ ...SESSION_USER, signInMethods: [`email`], internal: true, createdAt: `2026-12-15T10:00:00.000Z` });

        const account = await useAuth().refresh();

        expect(account).toEqual({ ...SESSION_USER, signInMethods: [`email`], internal: true, createdAt: `2026-12-15T10:00:00.000Z` });
    });
});

it(`asks /me only once the session check has named the account`, async () => {
    const answerSession = heldSessionCheck();
    const refreshed = useAuth().refresh();

    expect(meGet).not.toHaveBeenCalled();

    answerSession(sessionAnswer());
    await refreshed;
    expect(meGet).toHaveBeenCalledTimes(1);
    expect(meGet).toHaveBeenCalledWith(undefined, undefined);
});
