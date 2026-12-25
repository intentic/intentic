import type { OpenCodeClient, OpenCodeEvent } from "@opencode/client";
import { unstubbed } from "@intentic/testing";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { OpenCodeService } from "../opencode/opencode.js";
import type { OpenCodeListener } from "../opencode/opencode-events.js";
import type { AnswerWatch } from "../../usage/drift/answer-vocabulary.js";
import type { HeadroomService, RefreshOptions } from "../../usage/headroom.js";
import { grokAccountDoor, type GrokAccountDeps, openCodeGrokHeadroom } from "./grok-accounts.js";

/* xAI's device sign-in through OpenCode: the runtime it runs on is leased until the attempt is over, and only then given
   back, however it ends. */

type Integration = OpenCodeClient["integration"];
type ConnectCall = Integration["oauth"]["connect"];
type StatusCall = Integration["oauth"]["status"];
type CancelCall = Integration["oauth"]["cancel"];
type GetCall = Integration["get"];
type GetReply = Awaited<ReturnType<GetCall>>;
type ConnectReply = Awaited<ReturnType<ConnectCall>>;
type StatusReply = Awaited<ReturnType<StatusCall>>;
const DEVICE_URL = "https://accounts.x.ai/oauth2/device?user_code=FRESH-CODE";
const ATTEMPT = "con_attempt";
// As OpenCode 2.0.26 answers a device sign-in's start: the attempt, the pre-filled URL, and how long xAI allows.
const attempt = (expires = Date.now() + 30 * 60_000): ConnectReply =>
    unstubbed<ConnectReply>("connect reply", {
        data: { attemptID: ATTEMPT, url: DEVICE_URL, instructions: "Enter code: STALE-CODE", mode: "auto", time: { created: Date.now(), expires } },
    });
const statusOf = (status: "pending" | "complete" | "failed" | "expired"): StatusReply =>
    unstubbed<StatusReply>("status reply", { data: { status, time: { created: 0, expires: 0 } } } as never);
// xAI as OpenCode lists it: its API-key method from the start, the device sign-in once its own xAI plugin has loaded.
const integration = (signIn: boolean): GetReply =>
    unstubbed<GetReply>("integration", {
        data: { methods: [{ type: "key" }, ...(signIn ? [{ type: "oauth", id: "device" }] : [])] },
    } as never);
// What OpenCode says on its stream once a sign-in stored an integration's credential.
const credentialStored = (integrationID: string): OpenCodeEvent => ({
    id: "evt_credential",
    created: 0,
    type: "credential.updated",
    data: { integrationID, credentialID: "cred_1" },
});
const POLL_PAUSE_MS = 5_000;

// OpenCode's client as a sign-in uses it, each of its answers a test's to script.
const fakeDoor = () => {
    const get = jest.fn<GetCall>().mockResolvedValue(integration(true));
    const connect = jest.fn<ConnectCall>().mockImplementation(async () => attempt());
    const status = jest.fn<StatusCall>().mockResolvedValue(statusOf("pending"));
    const cancel = jest.fn<CancelCall>().mockResolvedValue(undefined);
    const oauth = { connect, status, cancel };
    // SAFETY: the sign-in uses only these integration calls; each mock derives from the client's own method types.
    const client = unstubbed<OpenCodeClient>("client", {
        integration: unstubbed<Integration>("integration", { get, oauth: unstubbed<Integration["oauth"]>("oauth", oauth) }),
    });
    // How often each lease taken was released.
    const released: number[] = [];
    const listeners = new Set<OpenCodeListener>();
    const refreshed: (RefreshOptions | undefined)[] = [];
    const door = grokAccountDoor(
        unstubbed<GrokAccountDeps>("services", {
            openCode: unstubbed<OpenCodeService>("openCode", {
                acquire: async () => {
                    const lease = released.push(0) - 1;
                    return {
                        client,
                        listen: (listener) => {
                            listeners.add(listener);
                            return () => void listeners.delete(listener);
                        },
                        release: () => {
                            released[lease] = (released[lease] ?? 0) + 1;
                        },
                    };
                },
            }),
            headroom: unstubbed<HeadroomService>("headroom", { refresh: async (options) => void refreshed.push(options) }),
        }),
    );
    const emit = (event: OpenCodeEvent): void => {
        for (const listener of listeners) {
            listener.event(event);
        }
    };
    return { door, start: () => door.start(undefined), get, connect, status, cancel, released, refreshed, emit, listening: () => listeners.size };
};

beforeEach(() => {
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
});

test("a sign-in hands out xAI's own page and code, and one cancelled is cancelled at OpenCode too", async () => {
    const fake = fakeDoor();
    const login = await fake.start();
    expect(login).toMatchObject({ url: DEVICE_URL, code: "FRESH-CODE", flow: "device" });
    expect(fake.connect).toHaveBeenCalledWith({ integrationID: "xai", methodID: "device" });
    expect(fake.released).toEqual([0]);

    fake.door.cancel(login.handshake);
    await advanceTimersByTimeAsync(0);

    expect(fake.released).toEqual([1]);
    expect(fake.status).not.toHaveBeenCalled();
    // Or OpenCode goes on polling xAI for nothing.
    expect(fake.cancel).toHaveBeenCalledWith({ integrationID: "xai", attemptID: ATTEMPT });
});

// OpenCode answers before its catalog has loaded: that xAI is unknown, then xAI with its API-key method alone. A connect
// sent then is a bare HTTP 500 (OpenCode 2.6.7, 2026-12-22).
test("a sign-in started while OpenCode is still loading its catalog waits for xAI's device method", async () => {
    const fake = fakeDoor();
    fake.get
        .mockRejectedValueOnce(Object.assign(new Error("Integration not found: xai"), { name: "IntegrationNotFoundError" }))
        .mockResolvedValueOnce(integration(false));
    const starting = fake.start();
    await advanceTimersByTimeAsync(250);
    expect(fake.connect).not.toHaveBeenCalled();
    await advanceTimersByTimeAsync(250);
    expect((await starting).code).toBe("FRESH-CODE");
});

test.each<[string, (fake: ReturnType<typeof fakeDoor>) => unknown, string]>([
    ["never offers the device method", (fake) => fake.get.mockResolvedValue(integration(false)), "OpenCode isn't offering the SuperGrok sign-in"],
    ["cannot say what it offers", (fake) => fake.get.mockRejectedValue(new Error("integration unavailable")), "integration unavailable"],
    ["refuses the connect", (fake) => fake.connect.mockRejectedValue(new Error("connect unavailable")), "connect unavailable"],
])("an OpenCode that %s fails the start and gives the runtime back", async (_what, arrange, said) => {
    const fake = fakeDoor();
    arrange(fake);
    const refusal = fake.start().catch((error: unknown) => error);
    await advanceTimersByTimeAsync(11_000);
    expect(String(await refusal)).toContain(said);
    expect(fake.released).toEqual([1]);
});

test("an approved sign-in is read the moment OpenCode says xAI's credential landed, and releases its runtime once", async () => {
    const fake = fakeDoor();
    fake.status.mockResolvedValue(statusOf("complete"));
    const login = await fake.start();

    fake.emit(credentialStored("anthropic"));
    await advanceTimersByTimeAsync(0);
    expect(fake.status).not.toHaveBeenCalled();
    fake.emit(credentialStored("xai"));
    await advanceTimersByTimeAsync(0);

    expect(fake.released).toEqual([1]);
    expect(fake.listening()).toBe(0);
    // A finished attempt is OpenCode's to forget; nothing is cancelled.
    expect(fake.cancel).not.toHaveBeenCalled();
    // The account just signed in is read at once: a person is watching its row.
    expect(fake.refreshed).toEqual([{ scope: { providers: ["grok"], account: "xai" }, maxAgeMs: 0, watched: true }]);
    fake.door.cancel(login.handshake);
    await advanceTimersByTimeAsync(POLL_PAUSE_MS);
    expect(fake.released).toEqual([1]);
});

test("a credential that lands while the attempt is being read has it read again at once", async () => {
    const fake = fakeDoor();
    fake.status.mockImplementationOnce(async () => {
        fake.emit(credentialStored("xai"));
        return statusOf("pending");
    });
    fake.status.mockResolvedValueOnce(statusOf("complete"));
    await fake.start();

    await advanceTimersByTimeAsync(POLL_PAUSE_MS);

    expect(fake.status).toHaveBeenCalledTimes(2);
    expect(fake.released).toEqual([1]);
});

test("a failed read is tried again, and an attempt that failed or that OpenCode no longer knows ends the poll", async () => {
    for (const ending of [async () => statusOf("failed"), () => Promise.reject(Object.assign(new Error("OAuth attempt not found"), { name: "IntegrationAttemptNotFoundError" }))]) {
        const fake = fakeDoor();
        fake.status.mockRejectedValueOnce(new Error("socket hang up")).mockImplementationOnce(ending);
        await fake.start();
        await advanceTimersByTimeAsync(POLL_PAUSE_MS);
        expect(fake.released).toEqual([0]);
        await advanceTimersByTimeAsync(POLL_PAUSE_MS);
        expect(fake.released).toEqual([1]);
        expect(fake.status).toHaveBeenCalledTimes(2);
    }
});

test("cancellation aborts a status read under way before it releases the runtime", async () => {
    const fake = fakeDoor();
    fake.status.mockImplementationOnce(
        (_input, options) =>
            new Promise<StatusReply>((_resolve, reject) => options?.signal?.addEventListener("abort", () => reject(new Error("status cancelled")), { once: true })),
    );
    const login = await fake.start();
    await advanceTimersByTimeAsync(POLL_PAUSE_MS);
    expect(fake.status).toHaveBeenCalledTimes(1);
    expect(fake.released).toEqual([0]);

    fake.door.cancel(login.handshake);
    await advanceTimersByTimeAsync(0);

    expect(fake.released).toEqual([1]);
    expect(fake.status).toHaveBeenCalledTimes(1);
});

test("a second sign-in ends the first and its lease alone, and the first's handshake no longer cancels anything", async () => {
    const fake = fakeDoor();
    const first = await fake.start();
    const second = await fake.start();
    await advanceTimersByTimeAsync(0);
    expect(fake.released).toEqual([1, 0]);

    fake.door.cancel(first.handshake);
    await advanceTimersByTimeAsync(0);
    expect(fake.released).toEqual([1, 0]);

    fake.door.cancel(second.handshake);
    await advanceTimersByTimeAsync(0);
    expect(fake.released).toEqual([1, 1]);
});

test.each([
    ["at fifteen minutes, whatever xAI allows", 30, 15],
    ["when xAI's own shorter window does", 5, 5],
])("a sign-in nobody approves expires %s", async (_when, allowed, minutes) => {
    const fake = fakeDoor();
    fake.connect.mockImplementationOnce(async () => attempt(Date.now() + allowed * 60_000));
    const login = await fake.start();
    expect(login.expiresAt).toBe(Date.now() + minutes * 60_000);
    await advanceTimersByTimeAsync(minutes * 60_000 - 1);
    expect(fake.released).toEqual([0]);
    await advanceTimersByTimeAsync(1);
    expect(fake.released).toEqual([1]);
});

// OpenCode's one xAI sign-in, as the list and the headroom service see it.
const signedIn = (connected: boolean) => {
    const refreshed: (RefreshOptions | undefined)[] = [];
    const usage = { measuredAt: 1, groups: [] };
    const openCode = unstubbed<OpenCodeService>("openCode", { connected: async () => connected, xaiUsage: async () => ({ groups: [] }) });
    const door = grokAccountDoor(
        unstubbed<GrokAccountDeps>("services", {
            openCode,
            headroom: unstubbed<HeadroomService>("headroom", { refresh: async (options) => void refreshed.push(options) }),
            accountUsage: unstubbed<GrokAccountDeps["accountUsage"]>("accountUsage", { read: async () => ({ xai: usage, other: { measuredAt: 2, groups: [] } }) }),
        }),
    );
    return { door, openCode, refreshed, usage };
};

test("the account's row carries its reading on file, re-read only when somebody asks for it", async () => {
    const { door, refreshed, usage } = signedIn(true);
    expect(await door.list(false)).toEqual([{ id: "xai", label: "Grok", connectedAt: 0, usage }]);
    expect(refreshed).toEqual([]);
    await door.list(true);
    expect(refreshed).toEqual([{ scope: { providers: ["grok"], account: "xai" }, maxAgeMs: 0, watched: true, withinMs: 9_000 }]);
    const out = signedIn(false);
    expect(await out.door.list(true)).toEqual([]);
    expect(out.refreshed).toEqual([]);
});

test("the sign-in is one target to read, and none while signed out", async () => {
    const watch: AnswerWatch = { observe: () => {}, disagree: () => {}, omits: () => {} };
    const { openCode } = signedIn(true);
    const [target, ...more] = await openCodeGrokHeadroom(openCode, watch).targets();
    expect([target?.key, target?.provider, target?.whole, more.length]).toEqual(["xai", "grok", true, 0]);
    expect(await target?.read()).toEqual({ groups: [] });
    expect(await openCodeGrokHeadroom(signedIn(false).openCode, watch).targets()).toEqual([]);
});
