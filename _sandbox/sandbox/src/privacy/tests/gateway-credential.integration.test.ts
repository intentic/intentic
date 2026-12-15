import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { pino } from "pino";
import type { AppEnv } from "../../app-env.js";
import { ensureFreshToken, fileClaudeStore, type ClaudeStore, type RefreshFn, TokenRequestError } from "../../agent/providers/claude/claude-credentials.js";
import { type BorrowedClaude, holdToken, relayCredentials, servedFor } from "../../agent/providers/claude/claude-relay.js";
import { createGatewayRoute } from "../gateway/gateway-route.js";
import { shieldHarnessCredential } from "../harness-route.js";
import { privacySliceFake } from "../privacy-slice.testing.js";

// A Claude turn is started with one access token and keeps it for hours; renewing the account's token revokes that one.
// These drive a turn's requests through the gateway, the shield off, as its CLI sends them (always the token it started
// with), against a provider that accepts only the account's live token, across a rotation: every request must reach the
// provider with the token live at that moment and none may come back refused (current-credential.ts).

const silent = pino({ level: "silent" });

const MESSAGES = { model: "claude-opus-5", messages: [{ role: "user", content: "keep going" }], stream: true };

// The provider: answers a stream to the live token, refuses a revoked one the way Anthropic does, and records each ask.
const provider = (live: Set<string>, forbidden: ReadonlySet<string> = new Set()) => {
    const seen: string[] = [];
    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    let holding = false;
    // SAFETY: only ever called as a function, the way the gateway sends; fetch's static extras are never read off it.
    const send = (async (_input: string | URL | Request, init?: RequestInit) => {
        const token = new Headers(init?.headers).get("authorization")?.replace(/^Bearer /u, "") ?? "";
        seen.push(token);
        if (forbidden.has(token)) {
            return Response.json(
                {
                    type: "error",
                    error: { type: "permission_error", message: "OAuth authentication is currently not allowed for this organization." },
                },
                { status: 403 },
            );
        }
        if (!live.has(token)) {
            return Response.json({ type: "error", error: { type: "authentication_error", message: "OAuth token revoked" } }, { status: 401 });
        }
        const encoder = new TextEncoder();
        const body = new ReadableStream<Uint8Array>({
            async start(controller) {
                controller.enqueue(encoder.encode('event: message_start\ndata: {"type":"message_start"}\n\n'));
                if (holding) {
                    await held;
                }
                controller.enqueue(encoder.encode('event: message_stop\ndata: {"type":"message_stop"}\n\n'));
                controller.close();
            },
        });
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
    }) as typeof fetch;
    return {
        seen,
        send,
        // Holds every answer after its first event until `release`, to show the gateway passes it on as it comes.
        hold: () => {
            holding = true;
            return release;
        },
    };
};

let dir: string;
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "gateway-credential-"));
});
afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

const world = async (options: {
    readonly live: Set<string>;
    // Tokens the provider answers 403 permission_error, as Anthropic answers an organization that does not allow OAuth.
    readonly forbidden?: ReadonlySet<string>;
    readonly runnerParent?: { current?: { claude?: BorrowedClaude } };
    // The token endpoint a re-mint reaches; one that is never asked unless a test says otherwise.
    readonly refresh?: RefreshFn;
}) => {
    const store: ClaudeStore = fileClaudeStore(dir, silent);
    await store.write({ id: "acct", connectedAt: 0, accessToken: "T1", refreshToken: "R1", expiresAt: Date.now() + 10 * 60_000 });
    const fake = privacySliceFake({ policy: { mode: "off" } });
    const upstream = provider(options.live, options.forbidden);
    const app = new Hono<AppEnv>();
    app.all(
        "/privacy/gateway/:session/*",
        createGatewayRoute({
            shield: fake.privacyShield,
            warn: () => undefined,
            fetch: upstream.send,
            credentials: relayCredentials({
                claudeStore: store,
                runnerParent: options.runnerParent ?? {},
                refresh:
                    options.refresh ??
                    (async () => {
                        throw new Error("the token endpoint was asked");
                    }),
            }),
        }),
    );
    // The turn's credential as harness-plan.ts builds it, and its CLI's every request, which carries the token it started with.
    const credential = await shieldHarnessCredential(fake.privacyShield, { kind: "claude-oauth", token: "T1" }, { provider: "claude", conversationId: "c-1", account: "acct" });
    const base = credential.kind === "claude-oauth" ? credential.relay : undefined;
    if (base === undefined) {
        throw new Error("a stored account's turn must be handed the gateway with the shield off");
    }
    const request = (token = "T1") =>
        app.request(`${new URL(base).pathname}/v1/messages?beta=true`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
            body: JSON.stringify(MESSAGES),
        });
    return { store, upstream, request };
};

test("a turn started on T1 is served on T2 once the account rotates under it, and nothing reaches it refused", async () => {
    const live = new Set(["T1"]);
    const { store, upstream, request } = await world({ live });
    const release = holdToken("T1");
    try {
        const before = await request();
        expect(before.status).toBe(200);
        await before.text();

        // The rotation goes ahead with the turn running: nothing defers it any more. T1 is revoked as T2 is issued.
        const rotated = await ensureFreshToken(store, "acct", async (refreshToken) => {
            expect(refreshToken).toBe("R1");
            live.delete("T1");
            live.add("T2");
            return { accessToken: "T2", refreshToken: "R2", expiresAt: Date.now() + 8 * 60 * 60_000 };
        });
        expect(rotated).toBe("T2");

        const after = await request();
        expect(after.status).toBe(200);
        expect(await after.text()).toContain("message_stop");
        expect(upstream.seen).toEqual(["T1", "T2"]);
        // A refusal the turn ended on now would be of T2, which is what its re-mint and its account's record must name.
        expect(servedFor("T1")).toBe("T2");
    } finally {
        release();
    }
    expect(servedFor("T1")).toBe("T1");
});

test("a token the provider refuses though it is still the stored one is replaced once, and the request goes again", async () => {
    const live = new Set(["T2"]);
    // Revoked on the provider's side, or by a rotation that landed between the read and the send: either way the
    // gateway asks for a successor once, which the store mints, and sends the request again with it.
    const refresh = jest.fn(async () => ({ accessToken: "T2", refreshToken: "R2", expiresAt: Date.now() + 8 * 60 * 60_000 }));
    const { store, upstream, request } = await world({ live, refresh });
    const release = holdToken("T1");
    try {
        const answer = await request();
        expect(answer.status).toBe(200);
        await answer.text();
        expect(upstream.seen).toEqual(["T1", "T2"]);
        expect(refresh).toHaveBeenCalledTimes(1);
        expect((await store.read("acct"))?.accessToken).toBe("T2");
    } finally {
        release();
    }
});

test("a refusal nothing can replace reaches the runtime as the provider sent it, for the auth re-run", async () => {
    // The refresh token is dead: the re-mint marks the account revoked and has nothing to send instead.
    const refresh = jest.fn(async () => {
        throw new TokenRequestError(400, '{"error":"invalid_grant"}');
    });
    const { store, upstream, request } = await world({ live: new Set(), refresh });
    const release = holdToken("T1");
    try {
        const answer = await request();
        expect(answer.status).toBe(401);
        expect(await answer.text()).toContain("OAuth token revoked");
        expect((await store.read("acct"))?.revokedAt).toEqual(expect.any(Number));
        // Revoked now: no current token to stand in, so the next request goes as the CLI sent it, and is refused again.
        expect((await request()).status).toBe(401);
        expect(upstream.seen).toEqual(["T1", "T1"]);
        expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
        release();
    }
});

test("a 403 that is no revocation reaches the runtime readable, as the provider sent it, and asks for no successor", async () => {
    // 2026-12-15: the refusal's body was read to tell it from a revocation and the read answer handed on, so the runtime
    // got a locked stream, the gateway said "could not be reached" with a 502, and the turn ended as a provider outage.
    const refresh = jest.fn(async () => ({ accessToken: "T2", refreshToken: "R2", expiresAt: Date.now() + 8 * 60 * 60_000 }));
    const { upstream, request } = await world({ live: new Set(), forbidden: new Set(["T1"]), refresh });
    const release = holdToken("T1");
    try {
        const answer = await request();
        expect(answer.status).toBe(403);
        expect(await answer.text()).toContain("OAuth authentication is currently not allowed for this organization.");
        expect(upstream.seen).toEqual(["T1"]);
        expect(refresh).not.toHaveBeenCalled();
    } finally {
        release();
    }
});

test("only the token the session was minted for, and only while its turn runs, is stood in for", async () => {
    const live = new Set(["T2"]);
    const { store, upstream, request } = await world({ live });
    await store.write({ id: "acct", connectedAt: 0, accessToken: "T2", refreshToken: "R2", expiresAt: Date.now() + 8 * 60 * 60_000 });
    // No turn holds T1: an address seen beside its token is no standing credential once the turn has ended.
    expect((await request()).status).toBe(401);
    const release = holdToken("T1");
    // Someone else's bearer on this turn's address goes as it came.
    expect((await request("stranger")).status).toBe(401);
    expect((await request()).status).toBe(200);
    release();
    expect((await request()).status).toBe(401);
    expect(upstream.seen).toEqual(["T1", "stranger", "T2", "T1"]);
});

test("the answer streams through as it comes, not after the provider has finished", async () => {
    const live = new Set(["T1"]);
    const { upstream, request } = await world({ live });
    const finish = upstream.hold();
    const release = holdToken("T1");
    try {
        const answer = await request();
        const reader = answer.body?.getReader();
        const first = await reader?.read();
        expect(new TextDecoder().decode(first?.value)).toContain("message_start");
        finish();
        let rest = "";
        for (let chunk = await reader?.read(); chunk !== undefined && !chunk.done; chunk = await reader?.read()) {
            rest += new TextDecoder().decode(chunk.value);
        }
        expect(rest).toContain("message_stop");
    } finally {
        release();
    }
});

test("on a runner, a borrowed account is served on the token the parent re-mints once the provider refuses the one lent", async () => {
    const live = new Set(["P2"]);
    const lent = new Map([["acct", "T1"]]);
    const asked: { account: string; rejected: string }[] = [];
    const claude: BorrowedClaude = {
        lent: (account) => lent.get(account),
        remint: async (account, rejected) => {
            asked.push({ account, rejected });
            lent.set(account, "P2");
            return "P2";
        },
    };
    const { upstream, request } = await world({ live, runnerParent: { current: { claude } } });
    const release = holdToken("T1");
    try {
        // The parent rotated T1 away: the first ask is refused, its successor is fetched once and spent from then on.
        expect((await request()).status).toBe(200);
        expect((await request()).status).toBe(200);
        expect(asked).toEqual([{ account: "acct", rejected: "T1" }]);
        expect(upstream.seen).toEqual(["T1", "P2", "P2"]);
        expect(servedFor("T1")).toBe("P2");
    } finally {
        release();
    }
});
