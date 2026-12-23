import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { createLogger } from "../../logger.js";
import { memoryMintedStore } from "./minted-provider.testing.js";
import { metaLoginDriver } from "./meta-login.js";
import { MINTED_PROVIDERS } from "@intentic/sandbox-contract/models/provider-specs";
import type { WebExtFacts } from "@intentic/sandbox-contract/schemas/webext";
import { CATCHING_DEVICE, catchingHub, fakeCatcher } from "../../agent/providers/accounts/loopback-bridge.testing.js";
import { cancelMintedLogin, cancelMintedLoginsFor, completeMintedLogin, mintedLoginStatus, startMintedLogin } from "./minted-login.js";
import { zaiLoginDriver } from "./zai-login.js";

// All three sign-ins end to end against a fake vendor `fetch` that routes on URL and records every call, since nobody
// here holds a real subscription to click approve on. Time is faked; both flows poll on the vendor's own interval.

const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });

const META_HOSTS = {
    deviceAuthorization: "https://auth.meta.test/oidc/device/authorization/",
    token: "https://auth.meta.test/oidc/device/token/",
    mint: "https://api.meta.test/muse-code/key",
};

const ZAI_HOSTS = {
    oauthBase: "https://zcode.test/api/v1",
    zaiBiz: "https://api.zai.test",
    bigModelBiz: "https://bigmodel.test",
    bigModelLogin: "https://bigmodel.test/login",
};

interface Call {
    readonly url: string;
    readonly method: string;
    readonly headers: Headers;
    readonly body: string;
}

// Answers by URL; handlers are consumed in order per URL where a route answers differently across calls (a poll:
// pending, then ready).
const fakeVendor = (routes: Record<string, (call: Call) => unknown>) => {
    const calls: Call[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
        const call: Call = {
            url: String(url),
            method: init?.method ?? "GET",
            headers: new Headers(init?.headers),
            body: typeof init?.body === "string" ? init.body : "",
        };
        calls.push(call);
        const route = Object.entries(routes).find(([prefix]) => call.url.startsWith(prefix));
        if (route === undefined) {
            return new Response("not found", { status: 404 });
        }
        const answer = route[1](call);
        if (answer instanceof Response) {
            return answer;
        }
        return new Response(JSON.stringify(answer), { headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    return { fetchImpl, calls };
};

// The {code, data} envelope both Z.ai roots answer in. Business errors ride an HTTP 200, which is why the driver
// unwraps rather than trusting a status.
const envelope = (data: unknown) => ({ code: 0, msg: "", data });

const connected = (store: ReturnType<typeof memoryMintedStore>) => store.credentials();

beforeEach(() => {
    jest.useFakeTimers();
});

afterEach(() => {
    // A sign-in whose poll is still running would tick into the next test's fake clock.
    for (const provider of MINTED_PROVIDERS) {
        cancelMintedLoginsFor(provider);
    }
    jest.useRealTimers();
    jest.restoreAllMocks();
});

/* --- Meta: RFC 8628 device flow, then the exchange that makes the token usable --------------------------- */

const metaVendor = (options: { tokenAnswers: ((call: Call) => unknown)[]; mint?: (call: Call) => unknown }) => {
    const answers = [...options.tokenAnswers];
    return fakeVendor({
        [META_HOSTS.deviceAuthorization]: () => ({
            device_code: "dev-code-1",
            user_code: "WDJB-MJHT",
            verification_uri: "https://meta.test/device",
            verification_uri_complete: "https://meta.test/device?user_code=WDJB-MJHT",
            expires_in: 600,
            interval: 5,
        }),
        [META_HOSTS.token]: (call) => (answers.length > 1 ? answers.shift()!(call) : answers[0]!(call)),
        [META_HOSTS.mint]: options.mint ?? (() => ({ api_key: "LLM|minted-key", user_email: "someone@example.com", is_subs_active: true })),
    });
};

const startMeta = async (vendor: ReturnType<typeof fakeVendor>) => {
    const store = memoryMintedStore("Meta");
    const forgotten = jest.fn();
    const started = await startMintedLogin({
        provider: "meta",
        driver: metaLoginDriver(META_HOSTS),
        store,
        logger,
        onConnected: forgotten,
        fetchImpl: vendor.fetchImpl,
    });
    return { store, forgotten, started };
};

test("Meta's sign-in hands back the vendor's page and code before anybody has approved anything", async () => {
    const vendor = metaVendor({ tokenAnswers: [() => ({ error: "authorization_pending" })] });
    const { started, store } = await startMeta(vendor);

    // The complete URL, not the bare one: the code is already filled in, so the card's code is confirmation, not
    // something to type.
    expect(started.url).toBe("https://meta.test/device?user_code=WDJB-MJHT");
    expect(started.code).toBe("WDJB-MJHT");
    expect(started.flow).toBe("device");
    // Nothing to paste back, so nothing to recognise a paste by.
    expect(started.state).toBe("");
    expect(started.variant).toBe("meta");
    expect(started.expiresAt).toBe(Date.now() + 600_000);
    // The answer is a card, not a credential: `start` returns before the user has done anything at all.
    expect(JSON.stringify(started)).not.toContain("LLM|");
    expect(await connected(store)).toEqual([]);

    // Form-encoded with the vendor's own client id: the endpoint answers a request that looks like its own CLI's.
    const [begin] = vendor.calls;
    expect(begin?.method).toBe("POST");
    expect(begin?.headers.get("content-type")).toBe("application/x-www-form-urlencoded");
    expect(new URLSearchParams(begin?.body ?? "").get("client_id")).toBe("1031625952748946");

    cancelMintedLogin("meta", started.handshake);
});

test("Meta's approval mints the vendor's own key and stores it beside the token that reads its plan", async () => {
    const vendor = metaVendor({
        tokenAnswers: [() => ({ error: "authorization_pending" }), () => ({ access_token: "dca:device-token" })],
    });
    const { store, forgotten } = await startMeta(vendor);

    // Two ticks at the vendor's advertised five seconds: pending, then granted.
    await advanceTimersByTimeAsync(11_000);

    const stored = await connected(store);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.apiKey).toBe("LLM|minted-key");
    // From the mint, not anything the user typed: a minted key says nothing about whose it is.
    expect(stored[0]?.email).toBe("someone@example.com");
    expect(stored[0]?.variant).toBe("meta");
    // The catalog is read with a connected account's key, so a connect has to drop the cached answer.
    expect(forgotten).toHaveBeenCalledTimes(1);
    // The answer named no figure for the plan, which is told apart from a vendor that has to be asked.
    expect(forgotten).toHaveBeenCalledWith((await store.list())[0], []);

    // The device token is not the credential: Meta's model endpoint refuses `dca:` tokens outright, so the mint turns
    // it into a real key, addressed with the device token as bearer.
    const mint = vendor.calls.find((call) => call.url === META_HOSTS.mint);
    expect(mint?.headers.get("authorization")).toBe("Bearer dca:device-token");
    expect(JSON.parse(mint?.body ?? "{}")).toEqual({ dca_token: "dca:device-token" });
    expect(stored[0]?.apiKey).not.toBe("dca:device-token");
    // Kept beside the key all the same: Meta says what the plan has left to it alone (minted-usage.ts).
    expect(stored[0]?.signInToken).toBe("dca:device-token");
});

// The key's own answer says what the plan has left, and the endpoint refuses a second ask right behind it.
test("a Meta sign-in brings the plan's figures along with the key", async () => {
    const vendor = metaVendor({
        tokenAnswers: [() => ({ access_token: "dca:device-token" })],
        mint: () => ({ api_key: "LLM|minted-key", subs_usage: { weekly: { used_percent: 61 }, window: { used_percent: 34, window_duration_mins: 300 } } }),
    });
    const { forgotten } = await startMeta(vendor);
    await advanceTimersByTimeAsync(6_000);
    expect(forgotten.mock.calls[0]?.[1]).toMatchObject([{ id: "plan", windows: [{ id: "plan:7d", utilization: 61 }, { id: "plan:5h", utilization: 34 }] }]);
    expect(vendor.calls.filter((call) => call.url === META_HOSTS.mint)).toHaveLength(1);
});

// RFC 8628 says the client widens its interval and keeps going, rather than treating it as a failure or ignoring it.
test("Meta's slow_down widens the poll interval instead of ending the sign-in", async () => {
    const vendor = metaVendor({
        tokenAnswers: [() => ({ error: "slow_down" }), () => ({ access_token: "dca:device-token" })],
    });
    const { store } = await startMeta(vendor);

    // First tick at 5s says slow down. The second must NOT come at 10s.
    await advanceTimersByTimeAsync(9_000);
    const afterFirst = vendor.calls.filter((call) => call.url === META_HOSTS.token).length;
    expect(afterFirst, "the first tick did not happen at the advertised interval").toBe(1);

    // 5s + the slow_down step: the second tick lands at 15s, not 10s.
    await advanceTimersByTimeAsync(3_000);
    expect(vendor.calls.filter((call) => call.url === META_HOSTS.token).length, "the interval did not widen").toBe(1);
    await advanceTimersByTimeAsync(4_000);
    expect(await connected(store)).toHaveLength(1);
});

test("a Meta sign-in declined on the page connects nothing", async () => {
    const vendor = metaVendor({ tokenAnswers: [() => ({ error: "access_denied" })] });
    const { store } = await startMeta(vendor);
    await advanceTimersByTimeAsync(6_000);
    expect(await connected(store)).toEqual([]);
    // The poll stops: a declined sign-in that kept asking would spend ten more minutes being declined.
    const asked = vendor.calls.filter((call) => call.url === META_HOSTS.token).length;
    await advanceTimersByTimeAsync(20_000);
    expect(vendor.calls.filter((call) => call.url === META_HOSTS.token).length).toBe(asked);
});

// Meta issues a key alongside `require_payment`; storing it would draw a connected row whose every turn is refused, the
// reason visible only there.
test("a Meta account with no active plan is refused rather than stored", async () => {
    const vendor = metaVendor({
        tokenAnswers: [() => ({ access_token: "dca:device-token" })],
        mint: () => ({ api_key: "LLM|useless", user_email: "someone@example.com", require_payment: true }),
    });
    const { store } = await startMeta(vendor);
    await advanceTimersByTimeAsync(6_000);
    expect(await connected(store)).toEqual([]);
});

// What the card says of a sign-in that went through and still connected nothing, in Meta's own shapes: no plan is a 200 with
// an empty key and the page to subscribe at; an account not set up is a 403 with its reason.
test.each([
    [
        "no plan",
        () => ({ api_key: "", require_payment: true, is_subs_active: false, action_url: "https://accountscenter.meta.com/muse_code/?ep=no_payg" }),
        "That Meta account has no active Muse Code plan: subscribe (https://accountscenter.meta.com/muse_code/?ep=no_payg), then connect it here.",
    ],
    [
        "not set up",
        () => Response.json({ title: "Onboarding required", detail: "Finish setting up your account.", action_url: "https://dev.meta.ai" }, { status: 403 }),
        "Signed in, but Meta would not issue a key for that account (403): Finish setting up your account. (https://dev.meta.ai)",
    ],
    ["no reason given", () => new Response("<html>", { status: 502 }), "Signed in, but Meta would not issue a key for that account (502)."],
])("a Meta account that gets no key (%s) is told why", async (_case, mint, said) => {
    const vendor = metaVendor({ tokenAnswers: [() => ({ access_token: "dca:device-token" })], mint });
    const { store, started } = await startMeta(vendor);
    await advanceTimersByTimeAsync(6_000);
    expect(await connected(store)).toEqual([]);
    expect(mintedLoginStatus("meta", started.handshake)).toMatchObject({ error: said });
});

test("cancelling a Meta sign-in stops its poll", async () => {
    const vendor = metaVendor({ tokenAnswers: [() => ({ error: "authorization_pending" })] });
    const { store, started } = await startMeta(vendor);
    await advanceTimersByTimeAsync(6_000);
    const asked = vendor.calls.filter((call) => call.url === META_HOSTS.token).length;

    cancelMintedLogin("meta", started.handshake);
    await advanceTimersByTimeAsync(30_000);
    expect(vendor.calls.filter((call) => call.url === META_HOSTS.token).length, "a cancelled sign-in kept polling").toBe(asked);
    expect(await connected(store)).toEqual([]);
});

/* --- Z.ai international: the mediated flow, polled to completion ----------------------------------------- */

const KEYS_PATH = "/api/biz/v1/organization/org-1/projects/proj-1/api_keys";

// The four provisioning calls both estates share, hung off whichever business host the estate uses.
const zaiBusinessRoutes = (host: string): Record<string, (call: Call) => unknown> => ({
    [`${host}/api/biz/customer/getCustomerInfo`]: () =>
        envelope({
            organizations: [{ organizationId: "org-1", organizationName: "默认机构", projects: [{ projectId: "proj-1", projectName: "默认项目" }] }],
        }),
    [`${host}${KEYS_PATH}/copy/`]: () => envelope({ secretKey: "sk-secret" }),
    [`${host}${KEYS_PATH}`]: (call) => (call.method === "POST" ? envelope({ apiKey: "ak-made" }) : envelope([])),
});

test("Z.ai's international sign-in polls to completion and provisions the plan's key", async () => {
    const polls = [
        () => envelope({ status: "pending" }),
        () => envelope({ status: "ready", token: "zc-token", user: { email: "plan@example.com", name: "" }, zai: { access_token: "z-access" } }),
    ];
    const vendor = fakeVendor({
        [`${ZAI_HOSTS.oauthBase}/oauth/cli/init`]: () =>
            envelope({ flow_id: "flow-1", poll_token: "server-poll-token", authorize_url: "https://z.ai/authorize?flow=1", poll_interval_sec: 2 }),
        [`${ZAI_HOSTS.oauthBase}/oauth/cli/poll/`]: () => (polls.length > 1 ? polls.shift()!() : polls[0]!()),
        [`${ZAI_HOSTS.zaiBiz}/api/auth/z/login`]: () => envelope({ access_token: "biz-token" }),
        ...zaiBusinessRoutes(ZAI_HOSTS.zaiBiz),
    });
    const store = memoryMintedStore("Z.ai");
    const started = await startMintedLogin({
        provider: "zai",
        variant: "zai",
        driver: zaiLoginDriver(ZAI_HOSTS),
        store,
        logger,
        onConnected: () => {},
        fetchImpl: vendor.fetchImpl,
    });

    expect(started.url).toBe("https://z.ai/authorize?flow=1");
    // Mediated: the page is already addressed to this attempt, so there is no code and nothing to paste.
    expect(started.flow).toBe("device");
    expect(started.code).toBe("");
    expect(started.state).toBe("");

    await advanceTimersByTimeAsync(5_000);

    const stored = await connected(store);
    // The credential is the pair: the international Anthropic surface wants `<apiKey>.<secretKey>` and refuses either
    // half alone.
    expect(stored[0]?.apiKey).toBe("ak-made.sk-secret");
    expect(stored[0]?.email).toBe("plan@example.com");
    expect(stored[0]?.variant).toBe("zai");

    // Bearer'd with the server's own copy of the poll token, not the client's; the server's is authoritative.
    const poll = vendor.calls.find((call) => call.url.includes("/oauth/cli/poll/"));
    expect(poll?.headers.get("authorization")).toBe("Bearer server-poll-token");
    // Internationally the OAuth token is swapped for a console session before anything is provisioned.
    expect(vendor.calls.some((call) => call.url === `${ZAI_HOSTS.zaiBiz}/api/auth/z/login`)).toBe(true);
    expect(vendor.calls.find((call) => call.url.endsWith(KEYS_PATH))?.headers.get("authorization")).toBe("Bearer biz-token");
});

test("an international Z.ai sign-in whose key secret cannot be read connects nothing rather than a bare key", async () => {
    const vendor = fakeVendor({
        [`${ZAI_HOSTS.oauthBase}/oauth/cli/init`]: () =>
            envelope({ flow_id: "flow-1", poll_token: "server-poll-token", authorize_url: "https://z.ai/authorize?flow=1", poll_interval_sec: 2 }),
        [`${ZAI_HOSTS.oauthBase}/oauth/cli/poll/`]: () =>
            envelope({ status: "ready", token: "zc-token", user: { email: "plan@example.com", name: "" }, zai: { access_token: "z-access" } }),
        [`${ZAI_HOSTS.zaiBiz}/api/auth/z/login`]: () => envelope({ access_token: "biz-token" }),
        ...zaiBusinessRoutes(ZAI_HOSTS.zaiBiz),
        [`${ZAI_HOSTS.zaiBiz}${KEYS_PATH}/copy/`]: () => ({ code: 1002, msg: "permission denied", data: undefined }),
    });
    const store = memoryMintedStore("Z.ai");
    await startMintedLogin({
        provider: "zai",
        variant: "zai",
        driver: zaiLoginDriver(ZAI_HOSTS),
        store,
        logger,
        onConnected: () => {},
        fetchImpl: vendor.fetchImpl,
    });

    await advanceTimersByTimeAsync(5_000);

    expect(vendor.calls.some((call) => call.url.includes(`${KEYS_PATH}/copy/`))).toBe(true);
    expect(await connected(store)).toEqual([]);
});

// A key made in a team's project spends the team's plan: Z.ai's own client passes those over for a person's.
test("a Z.ai key is made in the person's own project, not a team's listed before it", async () => {
    const vendor = fakeVendor({
        [`${ZAI_HOSTS.oauthBase}/oauth/cli/init`]: () =>
            envelope({ flow_id: "flow-1", poll_token: "server-poll-token", authorize_url: "https://z.ai/authorize?flow=1", poll_interval_sec: 2 }),
        [`${ZAI_HOSTS.oauthBase}/oauth/cli/poll/`]: () =>
            envelope({ status: "ready", token: "zc-token", user: { email: "plan@example.com", name: "" }, zai: { access_token: "z-access" } }),
        [`${ZAI_HOSTS.zaiBiz}/api/auth/z/login`]: () => envelope({ access_token: "biz-token" }),
        ...zaiBusinessRoutes(ZAI_HOSTS.zaiBiz),
        [`${ZAI_HOSTS.zaiBiz}/api/biz/customer/getCustomerInfo`]: () =>
            envelope({
                organizations: [
                    { organizationId: "org-team", organizationName: "默认机构", projects: [{ projectId: "proj-team", projectName: "默认项目", projectType: 2 }] },
                    { organizationId: "org-1", organizationName: "Mine", projects: [{ projectId: "proj-1", projectName: "Mine", projectType: 1 }] },
                ],
            }),
    });
    const store = memoryMintedStore("Z.ai");
    await startMintedLogin({ provider: "zai", variant: "zai", driver: zaiLoginDriver(ZAI_HOSTS), store, logger, onConnected: () => {}, fetchImpl: vendor.fetchImpl });
    await advanceTimersByTimeAsync(5_000);
    expect(await connected(store)).toHaveLength(1);
    expect(vendor.calls.some((call) => call.url.includes("proj-team"))).toBe(false);
});

/* --- Z.ai mainland: the redirect that dead-ends, and comes back through the user ------------------------- */

const startBigModel = async (vendor: ReturnType<typeof fakeVendor>) => {
    const store = memoryMintedStore("Z.ai");
    const started = await startMintedLogin({
        provider: "zai",
        variant: "bigmodel",
        driver: zaiLoginDriver(ZAI_HOSTS),
        store,
        logger,
        onConnected: () => {},
        fetchImpl: vendor.fetchImpl,
    });
    return { store, started };
};

const bigModelVendor = (exchange?: (call: Call) => unknown) =>
    fakeVendor({
        [`${ZAI_HOSTS.oauthBase}/oauth/token`]:
            exchange ??
            (() => envelope({ token: "bm-token", user: { email: "mainland@example.com", name: "" }, bigmodel: { access_token: "bm-access" } })),
        ...zaiBusinessRoutes(ZAI_HOSTS.bigModelBiz),
    });

test("Z.ai's mainland sign-in sends the browser somewhere it can identify the answer from", async () => {
    const vendor = bigModelVendor();
    const { started } = await startBigModel(vendor);

    expect(started.flow).toBe("redirect");
    expect(started.variant).toBe("bigmodel");
    const url = new URL(started.url);
    expect(url.origin + url.pathname).toBe(ZAI_HOSTS.bigModelLogin);
    // The state on the card is what the vendor's returned address carries, letting the panel recognise a pasted address
    // as this attempt's.
    expect(url.searchParams.get("state")).toBe(started.state);
    expect(started.state).not.toBe("");
    // A loopback redirect nothing binds: the page dead-ends by design.
    expect(url.searchParams.get("redirect")).toContain("127.0.0.1");
    // Nothing has been asked of the vendor yet: this flow's first call happens when the grant comes back.
    expect(vendor.calls).toEqual([]);
});

test("the pasted address finishes a mainland sign-in and provisions its key", async () => {
    const vendor = bigModelVendor();
    const { store, started } = await startBigModel(vendor);

    completeMintedLogin({
        provider: "zai",
        handshake: started.handshake,
        // BigModel names the grant `authCode`, which is the one word this whole paste-back turns on.
        redirectUrl: `http://127.0.0.1:8317/callback?authCode=grant-abc&state=${started.state}`,
    });
    await advanceTimersByTimeAsync(100);

    const stored = await connected(store);
    expect(stored[0]?.apiKey).toBe("ak-made.sk-secret");
    expect(stored[0]?.variant).toBe("bigmodel");
    expect(stored[0]?.email).toBe("mainland@example.com");

    const exchanged = vendor.calls.find((call) => call.url === `${ZAI_HOSTS.oauthBase}/oauth/token`);
    expect(JSON.parse(exchanged?.body ?? "{}")).toMatchObject({ provider: "bigmodel", code: "grant-abc", state: started.state });
    // The mainland token authorizes the business API directly, verbatim, with no console swap and no invented Bearer
    // prefix.
    expect(vendor.calls.some((call) => call.url.endsWith("/api/auth/z/login"))).toBe(false);
    expect(vendor.calls.find((call) => call.url.endsWith(KEYS_PATH))?.headers.get("authorization")).toBe("bm-access");
});

// The owner's PC watches 127.0.0.1:8317 for it, so the landing comes back without anybody copying the address bar, and
// through the paste's own door: the state is checked here, not on the PC.
test("a mainland sign-in watched on the owner's device finishes from the caught landing", async () => {
    const vendor = bigModelVendor();
    const store = memoryMintedStore("Z.ai");
    const rog = fakeCatcher();
    const bridge = { hostHub: catchingHub({ rog: { facts: CATCHING_DEVICE, catcher: rog } }), webextHub: catchingHub<WebExtFacts>({}), logger };
    const started = await startMintedLogin({
        provider: "zai",
        variant: "bigmodel",
        driver: zaiLoginDriver(ZAI_HOSTS),
        store,
        logger,
        onConnected: () => {},
        fetchImpl: vendor.fetchImpl,
        bridge,
    });
    expect(started.catchers).toEqual([{ kind: "device", label: "rog" }]);
    expect(rog.asked).toMatchObject([{ host: "127.0.0.1", port: 8317, path: "/callback" }]);
    expect(mintedLoginStatus("zai", started.handshake)).toEqual({ status: "wait", catchers: [{ kind: "device", label: "rog" }] });

    rog.push({ type: "landed", url: `http://127.0.0.1:8317/callback?authCode=caught&state=${started.state}` });
    await advanceTimersByTimeAsync(100);

    expect((await connected(store))[0]?.apiKey).toBe("ak-made.sk-secret");
    const exchanged = vendor.calls.find((call) => call.url === `${ZAI_HOSTS.oauthBase}/oauth/token`);
    expect(JSON.parse(exchanged?.body ?? "{}")).toMatchObject({ code: "caught", state: started.state });
    expect(mintedLoginStatus("zai", started.handshake)).toMatchObject({ status: "ok", account: { label: "mainland@example.com" } });
});

// Checked against our own copy: a second tab or old paste carries somebody else's grant.
test("an address from a different sign-in is refused and redeems nothing", async () => {
    const vendor = bigModelVendor();
    const { store, started } = await startBigModel(vendor);

    expect(() =>
        completeMintedLogin({
            provider: "zai",
            handshake: started.handshake,
            redirectUrl: "http://127.0.0.1:8317/callback?authCode=grant-abc&state=some-other-attempt",
        }),
    ).toThrow(/different sign-in/);
    await advanceTimersByTimeAsync(100);
    expect(vendor.calls).toEqual([]);
    expect(await connected(store)).toEqual([]);
});

test("an address carrying the vendor's error fails the sign-in in the vendor's words", async () => {
    const vendor = bigModelVendor();
    const { store, started } = await startBigModel(vendor);

    expect(() =>
        completeMintedLogin({
            provider: "zai",
            handshake: started.handshake,
            redirectUrl: "http://127.0.0.1:8317/callback?error=access_denied&error_description=You%20declined%20it",
        }),
    ).toThrow("You declined it");
    await advanceTimersByTimeAsync(100);
    expect(await connected(store)).toEqual([]);
});

test("an address with no grant in it is refused before anything is sent", async () => {
    const vendor = bigModelVendor();
    const { started } = await startBigModel(vendor);
    expect(() => completeMintedLogin({ provider: "zai", handshake: started.handshake, redirectUrl: "https://bigmodel.test/login" })).toThrow(
        /no authorization code/,
    );
    expect(vendor.calls).toEqual([]);
});

// Silence would leave a confused caller believing nothing happened while the poll carried on regardless.
test("pasting an address at a device sign-in says so rather than being ignored", async () => {
    const vendor = metaVendor({ tokenAnswers: [() => ({ error: "authorization_pending" })] });
    const { started } = await startMeta(vendor);
    expect(() =>
        completeMintedLogin({ provider: "meta", handshake: started.handshake, redirectUrl: "http://127.0.0.1:8317/callback?code=x" }),
    ).toThrow(/nothing to paste back/);
    cancelMintedLogin("meta", started.handshake);
});

test("an estate the provider does not have is refused rather than defaulted", async () => {
    const vendor = bigModelVendor();
    await expect(
        startMintedLogin({
            provider: "zai",
            variant: "not-an-estate",
            driver: zaiLoginDriver(ZAI_HOSTS),
            store: memoryMintedStore("Z.ai"),
            logger,
            onConnected: () => {},
            fetchImpl: vendor.fetchImpl,
        }),
    ).rejects.toThrow(/no "not-an-estate" sign-in/);
    // Refused before the vendor is touched: the wrong estate mints a key whose turns fail as an unactionable auth
    // error.
    expect(vendor.calls).toEqual([]);
});

// Landed or expired, both are the state the caller wanted; a 500 here would report a problem that isn't one.
test("cancelling a sign-in nobody is waiting on is a no-op", () => {
    expect(() => cancelMintedLogin("meta", "never-existed")).not.toThrow();
});
