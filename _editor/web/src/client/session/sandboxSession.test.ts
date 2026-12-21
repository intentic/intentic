import { waitFor, stubGlobal, unstubAllGlobals, freshImport } from "@intentic/testing/bun";
import * as endpointOriginal from "../endpoint/endpoint";
import { ORPCError } from "@orpc/client";
import { computed, ref } from "vue";

// useSandboxSession picks the bearer for a call: a valid stored session needs no Google or network, a refusal
// fails loudly instead of degrading to a raw ID token, and renewal near expiry uses the session itself.

// Widened through its return type, which a `const` would narrow away: a member's row carries null where the owner's
// carries this token.
const ownerConnectToken = (): string | null => `connect`;

const state = {
    idToken: `id-token` as string | undefined,
    // The only proof a background reader may spend; undefined by default, since a reload finds no live Google cache.
    cachedIdToken: undefined as string | undefined,
    minted: 0,
    // Whether the target daemon answers its /health; a sign-in must never be raised for a machine that's off.
    daemonAnswers: true,
    // What the Google layer was asked to do with the credential; a session rejection must never reach either.
    cleared: 0,
    canceled: 0,
    sandboxId: `sb-1` as string | undefined,
    // A mint that never resolves, the state left behind while Google's prompt is up. Released in afterEach since
    // the mocked useSandbox ref is shared across every loaded copy of the module in this file.
    mintParks: false,
    releaseMint: (): void => {},
    // Points the workspace at another sandbox like the switcher does, via the ref the module watches.
    select: (_id: string | undefined): void => {},
    // Whether the daemon says a passkey is registered for this origin, the one thing the sign-in moment asks it.
    passkeyOffered: false,
    // The connect token the platform put on the active row: the owner's, or null on a member's.
    connectToken: ownerConnectToken(),
};

// The passkey ceremonies are the gate's; here only the offer the sign-in moment asks for is answered.
jest.doMock("./passkeySignIn", () => ({ passkeyOffered: async () => state.passkeyOffered }));

jest.doMock("../auth/useGoogleIdentity", () => ({
    useGoogleIdentity: () => ({
        getIdToken: async (options?: { interactive?: boolean }) => {
            // interactive:false is a caller with no standing to interrupt: silence or nothing, never a prompt to count.
            if (options?.interactive === false) {
                return state.cachedIdToken;
            }
            state.minted += 1;
            if (!state.mintParks) {
                return state.idToken;
            }
            return new Promise<string | undefined>((resolve) => {
                state.releaseMint = () => resolve(undefined);
            });
        },
        signedInEmail: { value: `google@x.com` },
        clearCredential: () => {
            state.cleared += 1;
        },
        cancelSignIn: () => {
            state.canceled += 1;
        },
    }),
}));
// Stubs the reachability check at the seam rather than a real /health response; endpoint.ts tests that check
// itself, and target resolution underneath is otherwise real.
jest.doMock("../endpoint/endpoint", () => ({
    ...endpointOriginal,
    healthAnswers: async () => state.daemonAnswers,
    sandboxIdOf: async () => `sb-1`,
}));
// The platform's half of the email road (and the owner ticket's): what it mints is whatever a test says.
const identityAssertion = jest.fn<(input: { sandboxId: string }) => Promise<{ assertion: string; expiresAt: string }>>();
jest.doMock("../../lib/useApi", () => ({
    apiClient: { sandbox: { identityAssertion: (input: { sandboxId: string }) => identityAssertion(input), ownerTicket: jest.fn() } },
}));
// A real ref, not a getter, since the module watches the active sandbox to settle a parked mint on a switch.
jest.doMock("../sandbox/useSandbox", () => {
    const activeSandboxId = ref(state.sandboxId);
    state.select = (id) => {
        activeSandboxId.value = id;
    };
    return {
        useSandbox: () => ({
            active: computed(() => (activeSandboxId.value === undefined ? undefined : { id: activeSandboxId.value, token: state.connectToken })),
            activeSandboxId,
            daemonUrl: { value: `https://daemon.test` },
        }),
    };
});
// Loaded once for its cost, so the first case doesn't pay it inside its own timeout; each case still gets a fresh
// module via load(). Dynamic and below the mocks: a static import links useEndpoint to the real useSandbox refs, and
// a daemon base read off those is undefined, which reads as an unaddressed sandbox.
await import("./sandboxSession");
// Shared with every fresh copy of the session module: only that module is loaded afresh, never what it imports.
const { accountWaysIn } = await import("../auth/signInMethods");
const { EMAIL_SIGN_IN_OFF, PLATFORM_KEY_UNKNOWN } = await import("@intentic/sandbox-contract/schemas/system");
const prompts = await import("./signInPrompt");
const { sandboxSummary } = await import("../../testing/sandboxSummary");

// A minimal Storage stand-in for the node test environment, backed by a Map.
const stubStorage = (): void => {
    const map = new Map<string, string>();
    stubGlobal(`localStorage`, {
        getItem: (key: string) => map.get(key) ?? null,
        setItem: (key: string, value: string) => void map.set(key, value),
        removeItem: (key: string) => void map.delete(key),
        clear: () => map.clear(),
        key: (index: number) => [...map.keys()][index] ?? null,
        get length() {
            return map.size;
        },
    });
};

const DAY_MS = 24 * 60 * 60 * 1000;
const session = (overrides?: Partial<{ token: string; expiresAt: number; email: string }>): string =>
    JSON.stringify({ token: `sess-stored`, expiresAt: Date.now() + 30 * DAY_MS, email: `o@x.com`, ...overrides });

const sessionResponse = (token = `sess-minted`): Response =>
    new Response(JSON.stringify({ token, expiresAt: Date.now() + 30 * DAY_MS, email: `o@x.com` }), {
        status: 200,
        headers: { "content-type": `application/json` },
    });

// Fresh module per test, since the singleton carries the in-memory session mirror.
const load = (): Promise<typeof import("./sandboxSession")> => freshImport("./sandboxSession", import.meta.url);

beforeEach(() => {
    stubStorage();
    // A Google account unless a test says otherwise, as every account was before email sign-in.
    accountWaysIn.value = undefined;
    identityAssertion.mockReset().mockResolvedValue({ assertion: `pa1.minted`, expiresAt: new Date(Date.now() + 120_000).toISOString() });
    state.idToken = `id-token`;
    state.cachedIdToken = undefined;
    state.daemonAnswers = true;
    state.minted = 0;
    state.cleared = 0;
    state.canceled = 0;
    state.sandboxId = `sb-1`;
    state.mintParks = false;
    state.passkeyOffered = false;
    state.connectToken = ownerConnectToken();
    // The active-sandbox ref lives in the mock factory (evaluated once per file) and survives load(); reset by hand.
    state.select(`sb-1`);
});
afterEach(async () => {
    state.releaseMint();
    state.releaseMint = () => {};
    // One tick for a released establish to fall out of its module's inflight map.
    await new Promise((resolve) => setTimeout(resolve));
    unstubAllGlobals();
});

it(`serves a valid stored session with no Google mint and no network`, async () => {
    localStorage.setItem(`intentic.session.sb-1`, session());
    const fetchMock = jest.fn();
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession } = await load();
    expect(await useSandboxSession().getSessionToken()).toEqual({ token: `sess-stored`, kind: `session` });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(state.minted).toBe(0);
});

it(`establishes a session from a Google proof: one exchange, persisted, then served from cache`, async () => {
    const fetchMock = jest.fn(async (_url: string, _init: RequestInit) => sessionResponse());
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession } = await load();
    expect(await useSandboxSession().getSessionToken()).toEqual({ token: `sess-minted`, kind: `session` });
    // Checks the exchange request: the daemon's session route, the Google bearer, the TOFU connect token.
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`https://daemon.test/system/session`);
    expect(init.headers).toMatchObject({ authorization: `Bearer id-token`, "x-intentic-connect": `connect` });
    expect(JSON.parse(localStorage.getItem(`intentic.session.sb-1`) ?? ``)).toMatchObject({ token: `sess-minted`, email: `o@x.com` });
    // Steady state: the second call touches nothing.
    expect(await useSandboxSession().getSessionToken()).toEqual({ token: `sess-minted`, kind: `session` });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(state.minted).toBe(1);
});

it(`shares one in-flight establish across concurrent calls`, async () => {
    const fetchMock = jest.fn(async () => sessionResponse());
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession } = await load();
    const { getSessionToken } = useSandboxSession();
    const [first, second] = await Promise.all([getSessionToken(), getSessionToken()]);
    expect(first).toEqual({ token: `sess-minted`, kind: `session` });
    expect(second).toEqual({ token: `sess-minted`, kind: `session` });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(state.minted).toBe(1);
});

// The exchange is the only road to a bearer; failure surfaces immediately rather than falling back to a raw
// Google token unreported.
it.each([
    [404, /refused its session exchange \(404\)/],
    [500, /refused its session exchange \(500\)/],
])(`fails loudly on a %i exchange rather than spending a raw Google token`, async (status, message) => {
    stubGlobal(
        `fetch`,
        jest.fn(async () => new Response(`refused`, { status })),
    );
    const { useSandboxSession } = await load();
    await expect(useSandboxSession().getSessionToken()).rejects.toThrow(message);
});

it(`serves a session nearing expiry immediately and renews it in the background with the session bearer`, async () => {
    localStorage.setItem(`intentic.session.sb-1`, session({ expiresAt: Date.now() + 3 * DAY_MS }));
    const fetchMock = jest.fn(async (_url: string, _init: RequestInit) => sessionResponse(`sess-renewed`));
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession } = await load();
    expect(await useSandboxSession().getSessionToken()).toEqual({ token: `sess-stored`, kind: `session` });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [, init] = fetchMock.mock.calls[0]!;
    expect(init.headers).toMatchObject({ authorization: `Bearer sess-stored` });
    await waitFor(() => expect(JSON.parse(localStorage.getItem(`intentic.session.sb-1`) ?? ``).token).toBe(`sess-renewed`));
    // No Google involvement at any point.
    expect(state.minted).toBe(0);
});

it(`re-establishes after an expired session, and after invalidateSession`, async () => {
    localStorage.setItem(`intentic.session.sb-1`, session({ expiresAt: Date.now() - 1000 }));
    const fetchMock = jest.fn(async () => sessionResponse());
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession } = await load();
    const { getSessionToken, invalidateSession } = useSandboxSession();
    expect(await getSessionToken()).toEqual({ token: `sess-minted`, kind: `session` });
    expect(state.minted).toBe(1);
    invalidateSession();
    expect(localStorage.getItem(`intentic.session.sb-1`)).toBeNull();
    expect(await getSessionToken()).toEqual({ token: `sess-minted`, kind: `session` });
    expect(state.minted).toBe(2);
});

it(`clearSessions forgets every sandbox's session and nothing else`, async () => {
    localStorage.setItem(`intentic.session.sb-1`, session());
    localStorage.setItem(`intentic.session.sb-2`, session());
    localStorage.setItem(`intentic.activeSandboxId`, `sb-1`);
    const { useSandboxSession } = await load();
    useSandboxSession().clearSessions();
    expect(localStorage.getItem(`intentic.session.sb-1`)).toBeNull();
    expect(localStorage.getItem(`intentic.session.sb-2`)).toBeNull();
    expect(localStorage.getItem(`intentic.activeSandboxId`)).toBe(`sb-1`);
});

it(`a late establishment cannot repopulate credentials after clearSessions`, async () => {
    let answer: ((response: Response) => void) | undefined;
    stubGlobal(
        `fetch`,
        jest.fn(
            () =>
                new Promise<Response>((resolve) => {
                    answer = resolve;
                }),
        ),
    );
    const { useSandboxSession } = await load();
    const { getSessionToken, clearSessions } = useSandboxSession();
    const pending = getSessionToken();
    await waitFor(() => expect(answer).toBeTypeOf(`function`));
    clearSessions();
    answer?.(sessionResponse(`late-session`));
    await expect(pending).resolves.toBeUndefined();
    expect(localStorage.getItem(`intentic.session.sb-1`)).toBeNull();
});

it(`resolves undefined when the user dismisses the sign-in gate. nothing to exchange`, async () => {
    state.idToken = undefined;
    const fetchMock = jest.fn();
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession } = await load();
    expect(await useSandboxSession().getSessionToken()).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
});

// Background reads happen on a timer across every sandbox in the account; nobody is waiting, so nothing may
// prompt for a credential, and a box that can't answer must not be re-asked constantly.
const otherBox = { sandboxId: `sb-2`, base: `https://other.test`, connectToken: `connect-2` };

it(`a background read with no proof in hand asks Google for nothing and exchanges nothing`, async () => {
    const fetchMock = jest.fn();
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession } = await load();
    expect(await useSandboxSession().getSessionToken(otherBox, { background: true })).toBeUndefined();
    expect(state.minted).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
});

// The other half of the rule: a poll that can establish still does, silently, without prompting for one.
it(`a background read spends a proof already in hand`, async () => {
    state.cachedIdToken = `cached-token`;
    const fetchMock = jest.fn(async (_url: string, _init: RequestInit) => sessionResponse(`sess-sb2`));
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession } = await load();
    expect(await useSandboxSession().getSessionToken(otherBox, { background: true })).toEqual({ token: `sess-sb2`, kind: `session` });
    expect(fetchMock.mock.calls[0]![1].headers).toMatchObject({ authorization: `Bearer cached-token` });
    expect(state.minted).toBe(0);
});

// The probe is the same identity-checked /health the transport already uses, paid only on this path.
it(`will not raise a sign-in for a daemon that is not answering`, async () => {
    state.daemonAnswers = false;
    const fetchMock = jest.fn();
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession } = await load();
    expect(await useSandboxSession().getSessionToken()).toBeUndefined();
    expect(state.minted).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
});

// A member's row carries no connect token, which used to wave the check through: Google's prompt went up for a sandbox
// whose machine was off. Without an id to expect, the probe still asks whether anything answers there.
it(`will not raise a member's sign-in for a daemon that is not answering either`, async () => {
    state.connectToken = null;
    state.daemonAnswers = false;
    const fetchMock = jest.fn();
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession } = await load();
    expect(await useSandboxSession().getSessionToken()).toBeUndefined();
    expect(state.minted).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
});

it(`holds a failed background establishment for a cooldown, but never a foreground one`, async () => {
    state.cachedIdToken = `cached-token`;
    const fetchMock = jest.fn(() => Promise.reject(new TypeError(`fetch failed`)));
    stubGlobal(`fetch`, fetchMock);
    const { getSessionToken } = (await load()).useSandboxSession();
    await expect(getSessionToken(otherBox, { background: true })).rejects.toThrow(`fetch failed`);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Simulates the next poll tick: the box is already known not to be answering, so nothing goes out.
    expect(await getSessionToken(otherBox, { background: true })).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await expect(getSessionToken(otherBox)).rejects.toThrow(`fetch failed`);
    expect(fetchMock).toHaveBeenCalledTimes(2);
});

it(`a press does not adopt an establishment a poll started`, async () => {
    state.cachedIdToken = `cached-token`;
    const answers: ((response: Response) => void)[] = [];
    const fetchMock = jest.fn(() => new Promise<Response>((resolve) => answers.push(resolve)));
    stubGlobal(`fetch`, fetchMock);
    const { getSessionToken } = (await load()).useSandboxSession();
    void getSessionToken(otherBox, { background: true });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    void getSessionToken(otherBox);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    // ...while a second poll joins whichever one is out, rather than opening a third.
    void getSessionToken(otherBox, { background: true });
    await new Promise((resolve) => setTimeout(resolve));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Both exchanges are drained rather than left parked: an in-flight establishment here would answer a later
    // test's switch too, since every loaded module copy shares the active-sandbox ref.
    for (const answer of answers) {
        answer(sessionResponse());
    }
    await new Promise((resolve) => setTimeout(resolve));
});

// Clearing the Google proof would turn off silent reauth, forcing a visible gate on the next mint; a session
// rejection must never do that.
it(`a rejected session never costs the Google proof, however many calls were holding it`, async () => {
    localStorage.setItem(`intentic.session.sb-1`, session({ token: `sess-A` }));
    const { useSandboxSession } = await load();
    const { getSessionToken, rejectSessionToken } = useSandboxSession();
    const target = { sandboxId: `sb-1`, base: `https://daemon.test`, connectToken: `connect` };
    const bearer = await getSessionToken(target);

    // Two concurrent rejections on the same session: the first drops it, the second finds nothing on file and must
    // not fall through to clearing Google.
    rejectSessionToken(target, bearer!);
    rejectSessionToken(target, bearer!);
    expect(localStorage.getItem(`intentic.session.sb-1`)).toBeNull();
    expect(state.cleared).toBe(0);
});

it(`…including when the other window's invalidate lands first`, async () => {
    localStorage.setItem(`intentic.session.sb-1`, session({ token: `sess-A` }));
    const { useSandboxSession } = await load();
    const { getSessionToken, rejectSessionToken, invalidateSession } = useSandboxSession();
    const target = { sandboxId: `sb-1`, base: `https://daemon.test`, connectToken: `connect` };
    const bearer = await getSessionToken(target);

    invalidateSession(`sb-1`);
    rejectSessionToken(target, bearer!);
    expect(state.cleared).toBe(0);
});

// A background refusal says nothing about the credential either; clearing it would force a visible gate everywhere.
it(`a background exchange refused with 401 keeps the Google proof`, async () => {
    state.cachedIdToken = `cached-token`;
    stubGlobal(
        `fetch`,
        jest.fn(async () => new Response(`no`, { status: 401 })),
    );
    const { useSandboxSession } = await load();
    expect(await useSandboxSession().getSessionToken(otherBox, { background: true })).toBeUndefined();
    expect(state.cleared).toBe(0);
    expect(state.minted).toBe(0);
    expect(localStorage.getItem(`intentic.session.sb-2`)).toBeNull();
});

// Loopback has no sandbox id to key a session by, so the raw Google proof is the bearer, and is the one still
// cleared on rejection.
it(`a rejected raw Google proof still clears it, so a dead token cannot be replayed forever`, async () => {
    const { useSandboxSession } = await load();
    const { getSessionToken, rejectSessionToken } = useSandboxSession();
    const target = { sandboxId: undefined, base: `https://daemon.test`, connectToken: `connect` };
    const bearer = await getSessionToken(target);
    expect(bearer).toEqual({ token: `id-token`, kind: `google` });

    rejectSessionToken(target, bearer!);
    expect(state.cleared).toBe(1);
});

// A session already replaced (a renewal, another window's write) was not the one refused.
it(`a rejection that names a superseded session leaves the current one alone`, async () => {
    localStorage.setItem(`intentic.session.sb-1`, session({ token: `sess-current` }));
    const { useSandboxSession } = await load();
    const { getSessionToken, rejectSessionToken } = useSandboxSession();
    const target = { sandboxId: `sb-1`, base: `https://daemon.test`, connectToken: `connect` };
    await getSessionToken(target);

    rejectSessionToken(target, { token: `sess-previous`, kind: `session` });
    expect(JSON.parse(localStorage.getItem(`intentic.session.sb-1`) ?? ``).token).toBe(`sess-current`);
    expect(state.cleared).toBe(0);
});

it(`invalidating one sandbox does not discard a session another sandbox just minted`, async () => {
    let answer: ((response: Response) => void) | undefined;
    stubGlobal(
        `fetch`,
        jest.fn(
            () =>
                new Promise<Response>((resolve) => {
                    answer = resolve;
                }),
        ),
    );
    const { useSandboxSession } = await load();
    const { getSessionToken, invalidateSession } = useSandboxSession();
    const pending = getSessionToken({ sandboxId: `sb-1`, base: `https://daemon.test`, connectToken: `connect` });
    await waitFor(() => expect(answer).toBeTypeOf(`function`));

    invalidateSession(`sb-2`);
    answer?.(sessionResponse(`sess-sb1`));

    await expect(pending).resolves.toEqual({ token: `sess-sb1`, kind: `session` });
    expect(JSON.parse(localStorage.getItem(`intentic.session.sb-1`) ?? ``).token).toBe(`sess-sb1`);
});

it(`a switch away settles the sign-in left parked for the sandbox being left`, async () => {
    state.mintParks = true; // The establish is waiting on Google, which is what puts the gate up.
    const { useSandboxSession } = await load();
    void useSandboxSession().getSessionToken();
    await waitFor(() => expect(state.minted).toBe(1));

    state.select(`sb-2`);
    await waitFor(() => expect(state.canceled).toBe(1));
});

it(`a switch with nothing parked leaves the sign-in alone`, async () => {
    localStorage.setItem(`intentic.session.sb-1`, session());
    stubGlobal(`fetch`, jest.fn());
    const { useSandboxSession } = await load();
    await useSandboxSession().getSessionToken();

    state.select(`sb-2`);
    await new Promise((resolve) => setTimeout(resolve));
    expect(state.canceled).toBe(0);
});

it(`presentedEmail names the session identity, falling back to the Google credential without one`, async () => {
    localStorage.setItem(`intentic.session.sb-1`, session({ email: `member@x.com` }));
    const { useSandboxSession } = await load();
    const { presentedEmail, invalidateSession } = useSandboxSession();
    expect(presentedEmail.value).toBe(`member@x.com`);
    invalidateSession();
    expect(presentedEmail.value).toBe(`google@x.com`);
});

// The daemon's third answer to an exchange: the proof is welcome, the sandbox requires a passkey. The gate is asked,
// and the ceremony's session becomes the bearer; the Google proof that was taken is kept, since it was not refused.
const stepUpResponse = (enrolled: boolean): Response =>
    new Response(JSON.stringify({ error: `this sandbox requires a passkey`, requires: `passkey`, enrolled }), {
        status: 428,
        headers: { "content-type": `application/json` },
    });
const PASSKEY_SESSION = { token: `sess-passkey`, expiresAt: Date.now() + 30 * DAY_MS, email: `o@x.com` };

it(`a 428 on the exchange raises the step-up with the proof it took, and the ceremony's session becomes the bearer`, async () => {
    const fetchMock = jest.fn(async () => stepUpResponse(true));
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession } = await load();
    const { completeSignIn, useSignInPrompt } = await import("./signInPrompt");
    const { prompt } = useSignInPrompt();
    const pending = useSandboxSession().getSessionToken();
    await waitFor(() => expect(prompt.value?.kind).toBe(`step-up`));
    const raised = prompt.value?.kind === `step-up` ? prompt.value : undefined;
    expect(raised?.enrolled).toBe(true);
    // The proof it took, asked for again by each call of the ceremony.
    expect(await raised?.bearer()).toBe(`id-token`);
    completeSignIn(PASSKEY_SESSION);
    expect(await pending).toEqual({ token: `sess-passkey`, kind: `session` });
    expect(JSON.parse(localStorage.getItem(`intentic.session.sb-1`) ?? ``)).toMatchObject({ token: `sess-passkey`, email: `o@x.com` });
    expect(prompt.value).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(state.cleared).toBe(0);
});

it(`dismissing the step-up resolves nothing, stores nothing, and keeps the Google proof`, async () => {
    stubGlobal(
        `fetch`,
        jest.fn(async () => stepUpResponse(false)),
    );
    const { useSandboxSession } = await load();
    const { dismissSignIn, useSignInPrompt } = await import("./signInPrompt");
    const pending = useSandboxSession().getSessionToken();
    await waitFor(() => expect(useSignInPrompt().prompt.value).toMatchObject({ kind: `step-up`, enrolled: false }));
    dismissSignIn();
    expect(await pending).toBeUndefined();
    expect(localStorage.getItem(`intentic.session.sb-1`)).toBeNull();
    expect(state.cleared).toBe(0);
});

it(`a background exchange answered 428 raises no gate and establishes nothing`, async () => {
    state.cachedIdToken = `cached-token`;
    const fetchMock = jest.fn(async () => stepUpResponse(true));
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession } = await load();
    const { useSignInPrompt } = await import("./signInPrompt");
    expect(await useSandboxSession().getSessionToken(otherBox, { background: true })).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(useSignInPrompt().prompt.value).toBeUndefined();
});

it(`with nothing in hand the prompt offers a passkey once the daemon has one, and its session wins without an exchange`, async () => {
    state.mintParks = true;
    state.passkeyOffered = true;
    const fetchMock = jest.fn();
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession } = await load();
    const { completeSignIn, useSignInPrompt } = await import("./signInPrompt");
    const { prompt } = useSignInPrompt();
    const pending = useSandboxSession().getSessionToken();
    await waitFor(() => expect(prompt.value).toMatchObject({ kind: `choose`, passkey: true }));
    completeSignIn(PASSKEY_SESSION);
    expect(await pending).toEqual({ token: `sess-passkey`, kind: `session` });
    // Google's parked mint is settled so nothing stays behind the gate, and no exchange ran: the passkey door minted.
    expect(state.canceled).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(prompt.value).toBeUndefined();
});

it(`dismissing Google's gate takes the passkey offer down with it`, async () => {
    state.mintParks = true;
    stubGlobal(`fetch`, jest.fn());
    const { useSandboxSession } = await load();
    const { useSignInPrompt } = await import("./signInPrompt");
    const { prompt } = useSignInPrompt();
    const pending = useSandboxSession().getSessionToken();
    await waitFor(() => expect(prompt.value).toMatchObject({ kind: `choose`, passkey: false }));
    state.releaseMint();
    expect(await pending).toBeUndefined();
    expect(prompt.value).toBeUndefined();
});

it(`adoptSession stores a session another ceremony minted, served from then on without a mint`, async () => {
    const fetchMock = jest.fn();
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession } = await load();
    const { adoptSession, getSessionToken, presentedEmail } = useSandboxSession();
    adoptSession(`sb-1`, { ...PASSKEY_SESSION, email: `passkey@x.com` });
    expect(await getSessionToken()).toEqual({ token: `sess-passkey`, kind: `session` });
    expect(presentedEmail.value).toBe(`passkey@x.com`);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(state.minted).toBe(0);
});

// Invalidating or clearing retires what is in flight: its exchange is cancelled, as a real fetch is by its signal,
// rather than left to finish into a result nobody keeps.
const parkedFetch = () => {
    const signals: AbortSignal[] = [];
    const answers: ((response: Response) => void)[] = [];
    const fetchMock = jest.fn(
        (_url: string, init: RequestInit) =>
            new Promise<Response>((resolve, reject) => {
                const signal = init.signal!;
                signals.push(signal);
                answers.push(resolve);
                signal.addEventListener(`abort`, () => reject(signal.reason), { once: true });
            }),
    );
    return { fetchMock, signals, answers };
};

it(`clearSessions cancels an establishment's exchange in flight, and its caller gets nothing`, async () => {
    const { fetchMock, signals } = parkedFetch();
    stubGlobal(`fetch`, fetchMock);
    const { getSessionToken, clearSessions } = (await load()).useSandboxSession();
    const pending = getSessionToken();
    await waitFor(() => expect(signals).toHaveLength(1));

    clearSessions();

    expect(signals[0]!.aborted).toBe(true);
    await expect(pending).resolves.toBeUndefined();
    expect(localStorage.getItem(`intentic.session.sb-1`)).toBeNull();
});

it(`invalidating a sandbox cancels its renewal in flight, and a renewal after it goes out afresh`, async () => {
    localStorage.setItem(`intentic.session.sb-1`, session({ expiresAt: Date.now() + 3 * DAY_MS }));
    const { fetchMock, signals, answers } = parkedFetch();
    stubGlobal(`fetch`, fetchMock);
    const { getSessionToken, invalidateSession, adoptSession } = (await load()).useSandboxSession();
    await getSessionToken();
    await waitFor(() => expect(signals).toHaveLength(1));

    invalidateSession(`sb-1`);
    expect(signals[0]!.aborted).toBe(true);

    // A new near-expiry session, as a passkey ceremony would bring: its renewal is not held behind the retired one.
    await new Promise((resolve) => setTimeout(resolve));
    adoptSession(`sb-1`, { token: `sess-next`, expiresAt: Date.now() + 3 * DAY_MS, email: `o@x.com` });
    await getSessionToken();
    await waitFor(() => expect(signals).toHaveLength(2));
    answers[1]!(sessionResponse(`sess-renewed`));
    await waitFor(() => expect(JSON.parse(localStorage.getItem(`intentic.session.sb-1`) ?? ``).token).toBe(`sess-renewed`));
});

// A retired establishment used to carry on to the sign-in moment, and threw away whatever the person signed in with.
it(`an establishment retired before it reached the sign-in moment raises no gate`, async () => {
    const fetchMock = jest.fn(async () => sessionResponse());
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession } = await load();
    const { useSignInPrompt } = await import("./signInPrompt");
    const { getSessionToken, clearSessions } = useSandboxSession();
    const pending = getSessionToken();
    clearSessions();

    await expect(pending).resolves.toBeUndefined();
    expect({ minted: state.minted, prompt: useSignInPrompt().prompt.value, exchanged: fetchMock.mock.calls.length }).toEqual({
        minted: 0,
        prompt: undefined,
        exchanged: 0,
    });
});

// The cooldown is for a sandbox that failed to answer; one whose establishment was retired did not.
it(`a background establishment retired mid-exchange holds no cooldown for the next poll`, async () => {
    state.cachedIdToken = `cached-token`;
    const { fetchMock, signals, answers } = parkedFetch();
    stubGlobal(`fetch`, fetchMock);
    const { getSessionToken, invalidateSession } = (await load()).useSandboxSession();
    const first = getSessionToken(otherBox, { background: true });
    await waitFor(() => expect(signals).toHaveLength(1));
    invalidateSession(`sb-2`);
    await expect(first).resolves.toBeUndefined();

    const second = getSessionToken(otherBox, { background: true });
    await waitFor(() => expect(signals).toHaveLength(2));
    answers[1]!(sessionResponse(`sess-sb2`));
    await expect(second).resolves.toEqual({ token: `sess-sb2`, kind: `session` });
});

/* THE EMAIL ROAD: an account that signs in by email code, the platform's identity assertion, the daemon's refusals. */

// What one daemon answers: its /health (listing proofs or not) and each /system/session in turn.
const daemonAnswering = (options: { readonly proofs?: readonly string[]; readonly sessions: readonly (() => Response)[] }) => {
    let exchanged = 0;
    return jest.fn(async (url: string, _init?: RequestInit) => {
        if (url.endsWith(`/health`)) {
            const signIn = options.proofs === undefined ? {} : { signIn: { proofs: options.proofs } };
            return new Response(JSON.stringify({ ok: true, sandboxId: `sb-1`, ...signIn }), { status: 200 });
        }
        const answer = options.sessions[Math.min(exchanged, options.sessions.length - 1)]!;
        exchanged += 1;
        return answer();
    });
};
const refusal = (status: number, reason: string) => (): Response => new Response(JSON.stringify({ error: `refused`, reason }), { status });
const exchanges = (fetchMock: ReturnType<typeof daemonAnswering>) => fetchMock.mock.calls.filter(([url]) => url.endsWith(`/system/session`));
const EMAIL_ONLY = { email: `ana@corp.example`, methods: [`email` as const] };

it(`spends the platform's assertion for an account that signs in only by email, and never asks Google`, async () => {
    accountWaysIn.value = EMAIL_ONLY;
    const fetchMock = daemonAnswering({ proofs: [`google`, `email`], sessions: [() => sessionResponse()] });
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession } = await load();
    const { getSessionToken } = useSandboxSession();

    expect(await getSessionToken()).toEqual({ token: `sess-minted`, kind: `session` });
    expect(identityAssertion).toHaveBeenCalledWith({ sandboxId: `sb-1` });
    // Spent at once on the session route, beside the owner's connect token as a Google proof would be.
    expect(exchanges(fetchMock)[0]?.[1]?.headers).toMatchObject({ authorization: `Bearer pa1.minted`, "x-intentic-connect": `connect` });
    expect(state.minted).toBe(0);
});

it(`never asks the platform for an assertion in the background`, async () => {
    accountWaysIn.value = EMAIL_ONLY;
    const fetchMock = daemonAnswering({ proofs: [`email`], sessions: [() => sessionResponse()] });
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession } = await load();

    expect(await useSandboxSession().getSessionToken(undefined, { background: true })).toBeUndefined();
    expect({ asked: identityAssertion.mock.calls.length, fetched: fetchMock.mock.calls.length }).toEqual({ asked: 0, fetched: 0 });
});

// Only the owner can opt a person in, so the refusal is the no-access gate's to say (SandboxUnauthorized.vue), and the
// liveness loop's retries are not each a mint and an exchange.
it(`says a refusal only the owner can lift by name, and holds the next attempt back rather than asking again`, async () => {
    accountWaysIn.value = EMAIL_ONLY;
    const fetchMock = daemonAnswering({ proofs: [`email`], sessions: [refusal(403, EMAIL_SIGN_IN_OFF)] });
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession, SandboxSessionError } = await load();
    const { getSessionToken, emailRefusal } = useSandboxSession();

    const first = await getSessionToken().catch((error: unknown) => error);
    expect(first).toBeInstanceOf(SandboxSessionError);
    expect(first).toMatchObject({ status: 403, reason: EMAIL_SIGN_IN_OFF });
    expect(emailRefusal.value).toBe(EMAIL_SIGN_IN_OFF);

    await expect(getSessionToken()).rejects.toMatchObject({ status: 403, reason: EMAIL_SIGN_IN_OFF });
    expect({ asked: identityAssertion.mock.calls.length, exchanged: exchanges(fetchMock).length, minted: state.minted }).toEqual({
        asked: 1,
        exchanged: 1,
        minted: 0,
    });
});

it(`asks again at once once the reader retries past the hold`, async () => {
    accountWaysIn.value = EMAIL_ONLY;
    const fetchMock = daemonAnswering({ proofs: [`email`], sessions: [refusal(403, EMAIL_SIGN_IN_OFF), () => sessionResponse()] });
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession } = await load();
    const { getSessionToken, retryEmailSignIn, emailRefusal } = useSandboxSession();
    await getSessionToken().catch(() => undefined);

    retryEmailSignIn();

    expect(await getSessionToken()).toEqual({ token: `sess-minted`, kind: `session` });
    expect({ asked: identityAssertion.mock.calls.length, refusal: emailRefusal.value }).toEqual({ asked: 2, refusal: undefined });
});

// app-plane.md: an older path is never taken silently. The account has no Google sign-in, so Google's prompt would sign
// in somebody else; the wall names the gap and offers the passkey instead.
it(`puts up the wall naming the gap on a daemon from before email sign-in, with no Google prompt`, async () => {
    accountWaysIn.value = EMAIL_ONLY;
    const fetchMock = daemonAnswering({ sessions: [() => sessionResponse()] });
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession } = await load();
    const pending = useSandboxSession().getSessionToken();

    await waitFor(() => expect(prompts.useSignInPrompt().prompt.value?.kind).toBe(`choose`));
    expect(prompts.useSignInPrompt().prompt.value).toMatchObject({ withoutGoogle: true, email: { kind: `outdated`, address: `ana@corp.example` } });
    prompts.dismissSignIn();

    await expect(pending).resolves.toBeUndefined();
    expect({ asked: identityAssertion.mock.calls.length, exchanged: exchanges(fetchMock).length, minted: state.minted }).toEqual({
        asked: 0,
        exchanged: 0,
        minted: 0,
    });
});

it(`names a key the daemon has not learned yet on the wall, and its "Continue as" tries again`, async () => {
    accountWaysIn.value = EMAIL_ONLY;
    const fetchMock = daemonAnswering({ proofs: [`email`], sessions: [refusal(401, PLATFORM_KEY_UNKNOWN), () => sessionResponse(`sess-retried`)] });
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession } = await load();
    const pending = useSandboxSession().getSessionToken();

    await waitFor(() => expect(prompts.useSignInPrompt().prompt.value?.kind).toBe(`choose`));
    const shown = prompts.useSignInPrompt().prompt.value;
    expect(shown).toMatchObject({ withoutGoogle: true, email: { kind: `offered`, refusal: PLATFORM_KEY_UNKNOWN } });
    const road = shown?.kind === `choose` ? shown.email : undefined;
    const answered = road?.kind === `offered` ? await road.spend() : undefined;
    expect(answered).toEqual({ session: { token: `sess-retried`, expiresAt: expect.any(Number), email: `o@x.com` } });
    if (answered !== undefined && `session` in answered) {
        prompts.useSignInPrompt().completeSignIn(answered.session);
    }

    await expect(pending).resolves.toEqual({ token: `sess-retried`, kind: `session` });
    expect({ asked: identityAssertion.mock.calls.length, minted: state.minted }).toEqual({ asked: 2, minted: 0 });
});

// 2026-10-26: the platform's NOT_FOUND (no membership for this account) read as "try again in a moment", and a member
// pressed "Continue as" against it over and over. It is named on the wall instead, before and after a press.
it(`names a platform that does not count the account in the sandbox, before and after "Continue as"`, async () => {
    accountWaysIn.value = EMAIL_ONLY;
    const notFound = new ORPCError(`NOT_FOUND`, { message: `sandbox not found` });
    identityAssertion.mockRejectedValueOnce(notFound).mockRejectedValueOnce(notFound);
    const fetchMock = daemonAnswering({ proofs: [`email`], sessions: [() => sessionResponse()] });
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession } = await load();
    const pending = useSandboxSession().getSessionToken();

    await waitFor(() => expect(prompts.useSignInPrompt().prompt.value?.kind).toBe(`choose`));
    const shown = prompts.useSignInPrompt().prompt.value;
    expect(shown).toMatchObject({ withoutGoogle: true, email: { kind: `offered`, refusal: `not-a-member` } });
    const road = shown?.kind === `choose` ? shown.email : undefined;
    await expect(road?.kind === `offered` ? road.spend() : Promise.resolve()).rejects.toThrow(`member of this sandbox`);
    prompts.dismissSignIn();

    await expect(pending).resolves.toBeUndefined();
    expect(exchanges(fetchMock)).toHaveLength(0);
});

// An account that also signs in with Google has that road: a sandbox that has not opted it in by email falls back to
// Google's own prompt alone. The email row would only meet the same refusal on every press (2026-11: the owner of a
// sandbox bound with Google pressed it five times in six seconds, told each time to ask the owner).
it(`falls back to Google alone for an account that has it when the sandbox has not opted it in by email`, async () => {
    accountWaysIn.value = { email: `ana@corp.example`, methods: [`google`, `email`] };
    const fetchMock = daemonAnswering({ proofs: [`google`, `email`], sessions: [refusal(403, EMAIL_SIGN_IN_OFF), () => sessionResponse(`sess-google`)] });
    stubGlobal(`fetch`, fetchMock);
    state.mintParks = true;
    const { useSandboxSession } = await load();
    const pending = useSandboxSession().getSessionToken();

    await waitFor(() => expect(prompts.useSignInPrompt().prompt.value?.kind).toBe(`choose`));
    const shown = prompts.useSignInPrompt().prompt.value;
    expect(shown?.kind === `choose` ? shown.email : `no prompt`).toBeUndefined();
    expect(shown).not.toHaveProperty(`withoutGoogle`, true);
    expect(state.minted).toBe(1);
    prompts.dismissSignIn();
    state.releaseMint();
    await expect(pending).resolves.toBeUndefined();
});

// A refusal a moment can lift keeps the row beside Google: a press may open the sandbox once the daemon learns the key.
it(`keeps "Continue as" beside Google when the refusal is one another try may get past`, async () => {
    accountWaysIn.value = { email: `ana@corp.example`, methods: [`google`, `email`] };
    const fetchMock = daemonAnswering({ proofs: [`google`, `email`], sessions: [refusal(401, PLATFORM_KEY_UNKNOWN)] });
    stubGlobal(`fetch`, fetchMock);
    state.mintParks = true;
    const { useSandboxSession } = await load();
    const pending = useSandboxSession().getSessionToken();

    await waitFor(() => expect(prompts.useSignInPrompt().prompt.value?.kind).toBe(`choose`));
    expect(prompts.useSignInPrompt().prompt.value).toMatchObject({ email: { kind: `offered`, refusal: PLATFORM_KEY_UNKNOWN } });
    prompts.dismissSignIn();
    state.releaseMint();
    await expect(pending).resolves.toBeUndefined();
});

// Account deletion with no session on file: the assertion opens one, and the removal goes out under it.
it(`retires an email account's access through a session the assertion opens`, async () => {
    accountWaysIn.value = EMAIL_ONLY;
    const fetchMock = jest.fn(async (url: string, _init?: RequestInit) =>
        url.endsWith(`/system/session`) ? sessionResponse(`sess-for-removal`) : new Response(`{}`, { status: 200 }),
    );
    stubGlobal(`fetch`, fetchMock);
    const { useSandboxSession } = await load();
    const sandbox = sandboxSummary({ id: `sb-9`, name: `notes`, tier: `collaborator`, daemonUrl: `https://notes.test/`, token: null });

    await useSandboxSession().retireAccountAccess([sandbox]);

    expect(identityAssertion).toHaveBeenCalledWith({ sandboxId: `sb-9` });
    const removal = fetchMock.mock.calls.find(([url]) => String(url).endsWith(`/members/self`));
    expect(removal?.[1]?.headers).toMatchObject({ authorization: `Bearer sess-for-removal` });
    expect(state.minted).toBe(0);
});

// The wall an account with no Google sign-in is shown has no Google mint for a switch to cancel: the prompt itself goes.
it(`a switch away takes down the wall left for an email account on the sandbox being left`, async () => {
    accountWaysIn.value = EMAIL_ONLY;
    stubGlobal(`fetch`, daemonAnswering({ sessions: [() => sessionResponse()] }));
    const { useSandboxSession } = await load();
    const pending = useSandboxSession().getSessionToken();
    await waitFor(() => expect(prompts.useSignInPrompt().prompt.value?.kind).toBe(`choose`));

    state.select(`sb-2`);

    await expect(pending).resolves.toBeUndefined();
    expect(prompts.useSignInPrompt().prompt.value).toBeUndefined();
});
