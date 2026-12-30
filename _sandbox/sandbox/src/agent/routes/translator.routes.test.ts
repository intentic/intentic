import { waitFor } from "@intentic/testing/bun";
import { createApp } from "../../app.js";
import { CATCHING_DEVICE, catchingServicesHubs, fakeCatcher } from "../providers/accounts/loopback-bridge.testing.js";
import { clientFor, postJson } from "../../harness/route-client.testing.js";
import { services, withTranslator } from "../../harness/route-services.testing.js";
import { TRANSLATOR_BINARY_MISSING } from "../providers/translator.js";
import { memoryProviderRefusalStore } from "../../usage/provider-refusals.js";

const failing = (message: string) => {
    const fail = async (): Promise<never> => {
        throw new Error(message);
    };
    return createApp(
        services({
            config: withTranslator,
            cliProxy: {
                accounts: fail,
                connect: fail,
                status: fail,
                complete: fail,
                disconnect: fail,
                models: async () => [],
            },
        }),
    );
};

// Not oRPC's generic "Internal server error": what the translator said is what the person can act on.
test.each([
    ["connect", { provider: "gemini" }, TRANSLATOR_BINARY_MISSING],
    [
        "complete",
        { provider: "gemini", redirectUrl: "http://localhost:51121/oauth-callback?code=abc&state=xyz", state: "xyz" },
        "state does not match any pending sign-in: start the connection again",
    ],
    ["disconnect", { provider: "gemini", name: "antigravity-user.json" }, "the translator refused to drop that credential"],
])("a failed %s reaches the browser in the translator's own words", async (verb, body, reason) => {
    const response = await postJson(failing(reason), `/translator/gemini/${verb}`, body);
    expect(await response.json()).toMatchObject({ message: reason });
});

test("a listing failure says so rather than claiming the sandbox has no subscriptions", async () => {
    await expect(clientFor(failing("could not read the credential store")).translator.accounts()).rejects.toThrow(/credential store/);
});

// A refusal kept past a disconnect covered the same credential again once it was reconnected: Codex stayed held to a
// reset four days out that a reconnect was meant to clear (2026-11-14). A native door forgets them (forgetAccountState).
test("a disconnect forgets every refusal on file naming that credential, and only that one", async () => {
    const at = Date.now() - 60_000;
    const resetsAt = Math.floor(Date.now() / 1000) + 4 * 86_400;
    const providerRefusals = memoryProviderRefusalStore({
        codex: [
            { at, kind: "limit", account: "codex-user.json", model: "gpt-6.1-sol", resetsAt, message: "The usage limit has been reached" },
            { at, kind: "limit", account: "codex-other.json", model: "gpt-6.1-sol", resetsAt, message: "The usage limit has been reached" },
        ],
    });
    const app = createApp(services({ config: withTranslator, cliProxy: { disconnect: async () => {} }, providerRefusals }));

    const response = await postJson(app, "/translator/codex/disconnect", { provider: "codex", name: "codex-user.json" });

    expect(response.status).toBe(200);
    expect((await providerRefusals.onFile())["codex"]).toMatchObject([{ account: "codex-other.json" }]);
});

test("one account's verification is asked by name, and an account that is gone is said to be", async () => {
    const asked: string[] = [];
    const client = clientFor(
        createApp(
            services({
                config: withTranslator,
                cliProxy: {
                    checkVerification: async (_provider, name) => {
                        asked.push(name);
                        return name === "antigravity-lin.json" ? "clear" : undefined;
                    },
                },
            }),
        ),
    );

    await expect(client.translator.verification({ provider: "gemini", name: "antigravity-lin.json" })).resolves.toEqual({ verification: "clear" });
    await expect(client.translator.verification({ provider: "gemini", name: "gone.json" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(asked).toEqual(["antigravity-lin.json", "gone.json"]);
});

// A Google credential the proxy filed without a project is read as healthy by its own selector, so it keeps catching
// turns that die on it. The account list is the surface it appears on the moment it is connected, which makes it the
// last place it can be caught before a turn finds it.
test("takes a credential that can serve no turn out of the rotation when the account list is read", async () => {
    let benched = 0;
    const client = clientFor(
        createApp(
            services({
                config: withTranslator,
                cliProxy: {
                    benchUnusable: async () => {
                        benched += 1;
                        return ["antigravity-new@example.com.json"];
                    },
                },
            }),
        ),
    );

    await expect(client.translator.accounts()).resolves.toEqual({ codex: [], grok: [], kimi: [], gemini: [] });
    // Fired alongside the read, not awaited by it: the list must not wait on a PATCH to the proxy.
    await waitFor(() => expect(benched).toBe(1));
});

// Google's redirect lands on a loopback address nothing here binds. With a device of the owner's watching it, the
// landing is caught on that machine and handed to the translator exactly as a paste would be; nobody pastes.
const GOOGLE = {
    url: "https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=http%3A%2F%2Flocalhost%3A51121%2Foauth-callback&state=g-1",
    code: "",
    state: "g-1",
    flow: "redirect" as const,
};
const CODEX_REDIRECT = { url: "https://auth.openai.com/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback", code: "", state: "c-1", flow: "redirect" as const };
const CODEX_DEVICE = { url: "https://auth.openai.com/codex/device", code: "ABCD-1234", state: "codex-2", flow: "device" as const };

type Proxy = NonNullable<NonNullable<Parameters<typeof services>[0]>["cliProxy"]>;
const watchedBy = (catcher: ReturnType<typeof fakeCatcher>, cliProxy: Proxy) =>
    clientFor(createApp(services({ config: withTranslator, ...catchingServicesHubs({ rog: { facts: CATCHING_DEVICE, catcher } }), cliProxy })));

test("a Google sign-in watched on the owner's device finishes from the caught landing", async () => {
    const completed: unknown[] = [];
    const rog = fakeCatcher();
    const client = watchedBy(rog, { connect: async () => GOOGLE, complete: async (input) => void completed.push(input) });

    expect((await client.translator.connect({ provider: "gemini" })).catchers).toEqual([{ kind: "device", label: "rog" }]);
    expect(rog.asked).toMatchObject([{ host: "localhost", port: 51121, path: "/oauth-callback" }]);
    const redirectUrl = "http://localhost:51121/oauth-callback?code=google-code&state=g-1";
    rog.push({ type: "landed", url: redirectUrl });
    await waitFor(() => expect(completed).toEqual([{ provider: "gemini", redirectUrl, state: "g-1" }]));
});

// The proxy reads a credential it saved as ok while `complete` is still judging whether it can serve a turn.
test("a caught landing reads as landed while it is judged, whatever the translator says, and then as it ended", async () => {
    const judged = Promise.withResolvers<void>();
    const rog = fakeCatcher();
    const complete = jest.fn(() => judged.promise);
    const client = watchedBy(rog, { connect: async () => GOOGLE, complete, status: async () => ({ status: "ok" }) });
    await client.translator.connect({ provider: "gemini" });
    rog.push({ type: "landed", url: "http://localhost:51121/oauth-callback?code=google-code&state=g-1" });
    await waitFor(() => expect(complete).toHaveBeenCalled());
    await expect(client.translator.status({ provider: "gemini", state: "g-1" })).resolves.toEqual({ status: "wait", landed: true });
    judged.reject(new Error("Google saved that account without a project"));
    await waitFor(async () =>
        expect(await client.translator.status({ provider: "gemini", state: "g-1" })).toEqual({ status: "error", error: "Google saved that account without a project" }),
    );
});

// Codex has a device code and a loopback redirect; with a device of the owner's watching, the redirect is one click.
const codex: Proxy = { connect: async (_provider, options) => (options?.redirect === true ? CODEX_REDIRECT : CODEX_DEVICE) };

test("a Codex sign-in takes the redirect only when a device of the owner's watches loopback", async () => {
    const nobody = clientFor(createApp(services({ config: withTranslator, cliProxy: codex })));
    await expect(nobody.translator.connect({ provider: "codex" })).resolves.toMatchObject({ flow: "device", code: "ABCD-1234" });
    await expect(watchedBy(fakeCatcher(), codex).translator.connect({ provider: "codex" })).resolves.toMatchObject({
        flow: "redirect",
        state: "c-1",
        catchers: [{ kind: "device", label: "rog" }],
    });
});

test("a busy callback port falls back to a ChatGPT device code instead of promising a callback nobody can catch", async () => {
    const rog = fakeCatcher([{ type: "busy", reason: "port 1455 is already taken on this machine" }]);
    await expect(watchedBy(rog, codex).translator.connect({ provider: "codex" })).resolves.toEqual({ ...CODEX_DEVICE, catchers: [] });
    expect(rog.aborted()).toBe(true);
});

test("retry retires the previous callback watcher even when the new sign-in fails to start", async () => {
    const rog = fakeCatcher();
    let starts = 0;
    const client = watchedBy(rog, {
        connect: async () => {
            if (++starts > 1) {
                throw new Error("translator is restarting");
            }
            return GOOGLE;
        },
    });
    await client.translator.connect({ provider: "gemini" });
    await expect(client.translator.connect({ provider: "gemini" })).rejects.toThrow("translator is restarting");
    expect(rog.aborted()).toBe(true);
});

test("a terminal sign-in status releases its callback watcher before the next retry", async () => {
    const rog = fakeCatcher();
    const failed = { status: "error" as const, error: "Timeout waiting for OAuth callback" };
    const client = watchedBy(rog, { connect: async () => GOOGLE, status: async () => failed });
    await client.translator.connect({ provider: "gemini" });
    await expect(client.translator.status({ provider: "gemini", state: "g-1" })).resolves.toEqual(failed);
    expect(rog.aborted()).toBe(true);
});
