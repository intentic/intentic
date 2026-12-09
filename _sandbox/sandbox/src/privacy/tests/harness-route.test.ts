import { tokenDigest } from "../gateway/current-credential.js";
import type { GatewaySession } from "../gateway/session-token.js";
import { shieldHarnessCredential } from "../harness-route.js";

// Which address a Claude Code turn's model requests go to: the shield's gateway while the shield is on or watching, the
// same gateway for a stored Claude account's turn either way (for its current token to stand in, current-credential.ts),
// and the provider itself otherwise.

const SHIELD_URL = "http://127.0.0.1:8787/privacy/gateway/shield";
const RELAY_URL = "http://127.0.0.1:8787/privacy/gateway/relay";

const shieldWith = (on: boolean) => {
    const asked: GatewaySession[] = [];
    const minted: GatewaySession[] = [];
    return {
        asked,
        minted,
        shield: {
            baseUrlFor: async (session: GatewaySession) => {
                asked.push(session);
                return on ? SHIELD_URL : undefined;
            },
            gatewayUrl: async (session: GatewaySession) => {
                minted.push(session);
                return RELAY_URL;
            },
        },
    };
};

test("with the shield on, the turn goes to its gateway, which forwards to where the credential would have gone", async () => {
    const { shield, asked } = shieldWith(true);
    expect(await shieldHarnessCredential(shield, { kind: "container" }, { provider: "claude", conversationId: "c-1" })).toEqual({
        kind: "container",
        gateway: SHIELD_URL,
    });
    expect(asked).toEqual([{ provider: "claude", upstream: "https://api.anthropic.com", conversationId: "c-1" }]);
});

test("with the shield off, the credential is spent as it is", async () => {
    const { shield, minted } = shieldWith(false);
    expect(await shieldHarnessCredential(shield, { kind: "container" }, { provider: "claude", conversationId: "c-1" })).toEqual({
        kind: "container",
    });
    // The container's own token, or one no account is named for: nothing rotates it, so nothing stands in for it.
    expect(await shieldHarnessCredential(shield, { kind: "claude-oauth", token: "env" }, { provider: "claude" })).toEqual({ kind: "claude-oauth", token: "env" });
    expect(minted).toEqual([]);
});

test("a stored account's token goes through the gateway with the shield off, bound to that account and that token", async () => {
    const { shield, minted } = shieldWith(false);
    expect(await shieldHarnessCredential(shield, { kind: "claude-oauth", token: "tok-1" }, { provider: "claude", conversationId: "c-1", account: "acct" })).toEqual({
        kind: "claude-oauth",
        token: "tok-1",
        relay: RELAY_URL,
    });
    expect(minted).toEqual([
        { provider: "claude", upstream: "https://api.anthropic.com", conversationId: "c-1", relay: { account: "acct", held: tokenDigest("tok-1") } },
    ]);
});

test("with the shield on, its gateway carries the binding too, and no second address is minted", async () => {
    const { shield, asked, minted } = shieldWith(true);
    expect(await shieldHarnessCredential(shield, { kind: "claude-oauth", token: "tok-1" }, { provider: "claude", account: "acct" })).toEqual({
        kind: "claude-oauth",
        token: "tok-1",
        gateway: SHIELD_URL,
    });
    expect(asked.at(-1)?.relay).toEqual({ account: "acct", held: tokenDigest("tok-1") });
    expect(minted).toEqual([]);
});
