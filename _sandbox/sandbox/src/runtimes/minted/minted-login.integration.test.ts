import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { createLogger } from "../../logger.js";
import { memoryMintedStore } from "./minted-provider.testing.js";
import { metaLoginDriver } from "./meta-login.js";
import { MINTED_PROVIDERS } from "@intentic/sandbox-contract/models/provider-specs";
import type { WebExtFacts } from "@intentic/sandbox-contract/schemas/webext";
import { CATCHING_DEVICE, catchingHub, fakeCatcher } from "../../agent/providers/accounts/loopback-bridge.testing.js";
import { cancelMintedLogin, cancelMintedLoginsFor, completeMintedLogin, type MintedLoginDeps, mintedLoginStatus, startMintedLogin } from "./minted-login.js";
import { zaiLoginDriver } from "./zai-login.js";
import { opt } from "../../opt.js";

// All three sign-ins end to end against a fake vendor `fetch` that routes on URL and records every call, since nobody
// here holds a real subscription to click approve on. Time is faked; both flows poll on the vendor's own interval.

const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });

// The vendors' own addresses, as the drivers call them.
const META = { device: "https://auth.meta.com/oidc/device/authorization/", token: "https://auth.meta.com/oidc/device/token/", mint: "https://api.meta.ai/muse-code/key" };
const OAUTH = "https://zcode.z.ai/api/v1/oauth";
const ZAI_BIZ = "https://api.z.ai";
const BIGMODEL_BIZ = "https://bigmodel.cn";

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

// A sign-in begun on a fresh store, against the vendor's fake.
const start = async (vendor: ReturnType<typeof fakeVendor>, how: Pick<MintedLoginDeps, "provider" | "driver"> & Partial<MintedLoginDeps>) => {
    const store = memoryMintedStore(how.provider);
    const onConnected = jest.fn();
    const started = await startMintedLogin({ store, logger, onConnected, fetchImpl: vendor.fetchImpl, ...how });
    return { store, onConnected, started, status: () => mintedLoginStatus(how.provider, started.handshake) };
};

// How often one address was called.
const calledAt = (vendor: ReturnType<typeof fakeVendor>, url: string): number => vendor.calls.filter((call) => call.url === url).length;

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
        [META.device]: () => ({
            device_code: "dev-code-1",
            user_code: "WDJB-MJHT",
            verification_uri: "https://meta.test/device",
            verification_uri_complete: "https://meta.test/device?user_code=WDJB-MJHT",
            expires_in: 600,
            interval: 5,
        }),
        [META.token]: (call) => (answers.length > 1 ? answers.shift()!(call) : answers[0]!(call)),
        [META.mint]: options.mint ?? (() => ({ api_key: "LLM|minted-key", user_email: "someone@example.com", is_subs_active: true })),
    });
};

const startMeta = (vendor: ReturnType<typeof fakeVendor>) => start(vendor, { provider: "meta", driver: metaLoginDriver });

test("Meta's sign-in hands back its page and code at once, and its approval mints the key a turn runs on", async () => {
    const vendor = metaVendor({
        tokenAnswers: [() => ({ error: "authorization_pending" }), () => ({ access_token: "dca:device-token" })],
        // The plan's figures come with the key, and the endpoint refuses a second ask right behind this one.
        mint: () => ({
            api_key: "LLM|minted-key",
            user_email: "someone@example.com",
            subs_usage: { weekly: { used_percent: 61 }, window: { used_percent: 34, window_duration_mins: 300 } },
        }),
    });
    const { started, store, onConnected } = await startMeta(vendor);
    // The complete URL, not the bare one: the code is already filled in, so the card's code is confirmation.
    expect(started).toMatchObject({ url: "https://meta.test/device?user_code=WDJB-MJHT", code: "WDJB-MJHT", flow: "device", state: "", variant: "meta", expiresAt: Date.now() + 600_000 });
    expect(await store.credentials()).toEqual([]);

    // Two ticks at the vendor's advertised five seconds: pending, then granted.
    await advanceTimersByTimeAsync(11_000);
    // Meta's model endpoint refuses the device token, so the mint turns it into a key; the token is kept beside it, since
    // Meta says what the plan has left to it alone (minted-usage.ts).
    expect(await store.credentials()).toMatchObject([{ apiKey: "LLM|minted-key", signInToken: "dca:device-token", email: "someone@example.com", variant: "meta" }]);
    const mint = vendor.calls.find((call) => call.url === META.mint);
    expect(mint?.headers.get("authorization")).toBe("Bearer dca:device-token");
    expect(JSON.parse(mint?.body ?? "{}")).toEqual({ dca_token: "dca:device-token" });
    expect(onConnected.mock.calls).toMatchObject([[(await store.list())[0], [{ id: "plan", windows: [{ id: "plan:7d", utilization: 61 }, { id: "plan:5h", utilization: 34 }] }]]]);
});

// RFC 8628 says the client widens its interval and keeps going, rather than treating it as a failure or ignoring it.
test("Meta's slow_down widens the poll interval instead of ending the sign-in", async () => {
    const vendor = metaVendor({
        tokenAnswers: [() => ({ error: "slow_down" }), () => ({ access_token: "dca:device-token" })],
    });
    const { store } = await startMeta(vendor);

    // First tick at 5s says slow down. The second must NOT come at 10s.
    await advanceTimersByTimeAsync(9_000);
    const afterFirst = calledAt(vendor, META.token);
    expect(afterFirst, "the first tick did not happen at the advertised interval").toBe(1);

    // 5s + the slow_down step: the second tick lands at 15s, not 10s.
    await advanceTimersByTimeAsync(3_000);
    expect(calledAt(vendor, META.token), "the interval did not widen").toBe(1);
    await advanceTimersByTimeAsync(4_000);
    expect(await store.credentials()).toHaveLength(1);
});

test("a Meta sign-in declined on the page connects nothing and stops asking", async () => {
    const vendor = metaVendor({ tokenAnswers: [() => ({ error: "access_denied" })] });
    const { store, status } = await startMeta(vendor);
    await advanceTimersByTimeAsync(26_000);
    expect(await store.credentials()).toEqual([]);
    expect(calledAt(vendor, META.token)).toBe(1);
    expect(status()).toEqual({ status: "error", error: "The Meta sign-in was declined on the page." });
});

// What the card says of a sign-in that went through and still connected nothing, in Meta's own shapes: no plan is a 200 with
// the page to subscribe at; an account not set up is a 403 with its reason.
test.each([
    [
        // Meta may send a key along with it; stored, it would draw a connected row whose every turn is refused.
        "no plan",
        () => ({ api_key: "LLM|useless", require_payment: true, is_subs_active: false, action_url: "https://accountscenter.meta.com/muse_code/?ep=no_payg" }),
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
    const { store, status } = await startMeta(vendor);
    await advanceTimersByTimeAsync(6_000);
    expect(await store.credentials()).toEqual([]);
    expect(status()).toMatchObject({ error: said });
});

test("a sign-in cancelled while it waits stops asking, and one cancelled while its key is being made stores no key", async () => {
    const waiting = metaVendor({ tokenAnswers: [() => ({ error: "authorization_pending" })] });
    const first = await startMeta(waiting);
    await advanceTimersByTimeAsync(6_000);
    cancelMintedLogin("meta", first.started.handshake);
    await advanceTimersByTimeAsync(30_000);
    expect(calledAt(waiting, META.token)).toBe(1);

    // A disconnect lands here: the key must not appear in the store it just cleared.
    const minting = metaVendor({
        tokenAnswers: [() => ({ access_token: "dca:device-token" })],
        mint: () => {
            cancelMintedLoginsFor("meta");
            return { api_key: "LLM|minted-key" };
        },
    });
    const second = await startMeta(minting);
    await advanceTimersByTimeAsync(6_000);
    expect(calledAt(minting, META.mint)).toBe(1);
    expect(await second.store.credentials()).toEqual([]);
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

// The mediated flow, pending on its first poll and approved on its second.
const mediatedVendor = (overrides: Record<string, (call: Call) => unknown> = {}) => {
    let polled = 0;
    return fakeVendor({
        [`${OAUTH}/cli/init`]: () =>
            envelope({ flow_id: "flow-1", poll_token: "server-poll-token", authorize_url: "https://z.ai/authorize?flow=1", poll_interval_sec: 2 }),
        [`${OAUTH}/cli/poll/`]: () =>
            (polled += 1) === 1
                ? envelope({ status: "pending" })
                : envelope({ status: "ready", token: "zc-token", user: { email: "plan@example.com" }, zai: { access_token: "z-access" } }),
        [`${ZAI_BIZ}/api/auth/z/login`]: () => envelope({ access_token: "biz-token" }),
        ...zaiBusinessRoutes(ZAI_BIZ),
        ...overrides,
    });
};
const startMediated = (vendor: ReturnType<typeof fakeVendor>) => start(vendor, { provider: "zai", variant: "zai", driver: zaiLoginDriver });

test("Z.ai's international sign-in polls to completion and provisions the plan's key", async () => {
    const vendor = mediatedVendor();
    const { started, store } = await startMediated(vendor);
    // Mediated: the page is already addressed to this attempt, so there is no code and nothing to paste.
    expect(started).toMatchObject({ url: "https://z.ai/authorize?flow=1", flow: "device", code: "", state: "" });
    await advanceTimersByTimeAsync(5_000);
    // The international Anthropic surface wants `<apiKey>.<secretKey>` and refuses either half alone.
    expect(await store.credentials()).toMatchObject([{ apiKey: "ak-made.sk-secret", email: "plan@example.com", variant: "zai" }]);
    // Bearer'd with the server's own copy of the poll token, and the OAuth token swapped for a console session before
    // anything is provisioned.
    expect(vendor.calls.find((call) => call.url.includes("/cli/poll/"))?.headers.get("authorization")).toBe("Bearer server-poll-token");
    expect(vendor.calls.find((call) => call.url.endsWith(KEYS_PATH))?.headers.get("authorization")).toBe("Bearer biz-token");
});

test("an international Z.ai sign-in whose key secret cannot be read connects nothing rather than a bare key", async () => {
    const vendor = mediatedVendor({ [`${ZAI_BIZ}${KEYS_PATH}/copy/`]: () => ({ code: 1002, msg: "permission denied" }) });
    const { store, status } = await startMediated(vendor);
    await advanceTimersByTimeAsync(5_000);
    expect(await store.credentials()).toEqual([]);
    expect(status()).toMatchObject({ error: expect.stringContaining("permission denied") });
});

// A key made in a team's project spends the team's plan: Z.ai's own client passes those over for a person's.
test("a Z.ai key is made in the person's own project, not a team's listed before it", async () => {
    const vendor = mediatedVendor({
        [`${ZAI_BIZ}/api/biz/customer/getCustomerInfo`]: () =>
            envelope({
                organizations: [
                    { organizationId: "org-team", organizationName: "默认机构", projects: [{ projectId: "proj-team", projectName: "默认项目", projectType: 2 }] },
                    { organizationId: "org-1", organizationName: "Mine", projects: [{ projectId: "proj-1", projectName: "Mine", projectType: 1 }] },
                ],
            }),
    });
    const { store } = await startMediated(vendor);
    await advanceTimersByTimeAsync(5_000);
    expect(await store.credentials()).toHaveLength(1);
    expect(vendor.calls.some((call) => call.url.includes("proj-team"))).toBe(false);
});

/* --- Z.ai mainland: the redirect that dead-ends, and comes back through the user ------------------------- */

const bigModelVendor = () =>
    fakeVendor({
        [`${OAUTH}/token`]: () => envelope({ token: "bm-token", user: { email: "mainland@example.com" }, bigmodel: { access_token: "bm-access" } }),
        ...zaiBusinessRoutes(BIGMODEL_BIZ),
    });
const startBigModel = (vendor: ReturnType<typeof fakeVendor>, bridge?: MintedLoginDeps["bridge"]) =>
    start(vendor, { provider: "zai", variant: "bigmodel", driver: zaiLoginDriver, ...opt("bridge", bridge) });

test("Z.ai's mainland sign-in names its attempt on the page, and the pasted address finishes it", async () => {
    const vendor = bigModelVendor();
    const { store, started } = await startBigModel(vendor);
    expect(started).toMatchObject({ flow: "redirect", variant: "bigmodel" });
    const url = new URL(started.url);
    expect(url.origin + url.pathname).toBe("https://bigmodel.cn/login");
    // The vendor's returned address carries this state, which is how a pasted one is known for this attempt's.
    expect(started.state).not.toBe("");
    expect(url.searchParams.get("state")).toBe(started.state);
    expect(vendor.calls).toEqual([]);

    // BigModel names the grant `authCode`, which is the one word this whole paste-back turns on.
    completeMintedLogin({ provider: "zai", handshake: started.handshake, redirectUrl: `http://127.0.0.1:8317/callback?authCode=grant-abc&state=${started.state}` });
    await advanceTimersByTimeAsync(100);
    expect(await store.credentials()).toMatchObject([{ apiKey: "ak-made.sk-secret", variant: "bigmodel", email: "mainland@example.com" }]);
    const exchanged = vendor.calls.find((call) => call.url === `${OAUTH}/token`);
    expect(JSON.parse(exchanged?.body ?? "{}")).toMatchObject({ provider: "bigmodel", code: "grant-abc", state: started.state, redirect_uri: url.searchParams.get("redirect") });
    // The mainland token authorizes the business API directly, verbatim, with no console swap or invented Bearer prefix.
    expect(vendor.calls.find((call) => call.url.endsWith(KEYS_PATH))?.headers.get("authorization")).toBe("bm-access");
});

// The owner's PC watches 127.0.0.1:8317 for it, so the landing comes back without anybody copying the address bar, and
// through the paste's own door: the state is checked here, not on the PC.
test("a mainland sign-in watched on the owner's device finishes from the caught landing", async () => {
    const vendor = bigModelVendor();
    const rog = fakeCatcher();
    const { started, store, status } = await startBigModel(vendor, {
        hostHub: catchingHub({ rog: { facts: CATCHING_DEVICE, catcher: rog } }),
        webextHub: catchingHub<WebExtFacts>({}),
        logger,
    });
    expect(started.catchers).toEqual([{ kind: "device", label: "rog" }]);
    expect(rog.asked).toMatchObject([{ host: "127.0.0.1", port: 8317, path: "/callback" }]);
    expect(status()).toEqual({ status: "wait", catchers: [{ kind: "device", label: "rog" }] });

    rog.push({ type: "landed", url: `http://127.0.0.1:8317/callback?authCode=caught&state=${started.state}` });
    await advanceTimersByTimeAsync(100);
    expect(await store.credentials()).toHaveLength(1);
    expect(status()).toMatchObject({ status: "ok", account: { label: "mainland@example.com" } });
});

// Checked against our own copy: a second tab or old paste carries somebody else's grant.
test.each([
    ["from a different sign-in", "http://127.0.0.1:8317/callback?authCode=grant-abc&state=some-other-attempt", /different sign-in/, "wait"],
    ["with no grant in it", "https://bigmodel.test/login", /no authorization code/, "wait"],
    ["carrying the vendor's error", "http://127.0.0.1:8317/callback?error=access_denied&error_description=You%20declined%20it", "You declined it", "error"],
])("an address %s is refused and redeems nothing", async (_title, redirectUrl, refusal, stands) => {
    const vendor = bigModelVendor();
    const { started, status } = await startBigModel(vendor);
    expect(() => completeMintedLogin({ provider: "zai", handshake: started.handshake, redirectUrl })).toThrow(refusal);
    await advanceTimersByTimeAsync(100);
    expect(vendor.calls).toEqual([]);
    expect<string>(status().status).toBe(stands);
});

test("a mainland sign-in whose page nobody brings back is told it ran out of time, not left waiting", async () => {
    const { status } = await startBigModel(bigModelVendor());
    await advanceTimersByTimeAsync(9 * 60_000);
    expect(status().status).toBe("wait");
    await advanceTimersByTimeAsync(2 * 60_000);
    expect(status()).toMatchObject({ status: "error", error: expect.stringContaining("ran out of time") });
});

// Defaulted, the wrong estate would mint a key whose turns fail as an auth error nobody can act on.
test("an estate the provider does not have is refused before the vendor is asked", async () => {
    const vendor = bigModelVendor();
    await expect(start(vendor, { provider: "zai", variant: "not-an-estate", driver: zaiLoginDriver })).rejects.toThrow(/no "not-an-estate" sign-in/);
    expect(vendor.calls).toEqual([]);
});
