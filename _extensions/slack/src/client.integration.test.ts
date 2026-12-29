import timers from "node:timers/promises";
import { withTimeout } from "@intentic/base/async";
import { localOnly } from "@intentic/connector-runtime/testing";
import { stubGlobal, unstubAllGlobals, waitFor } from "@intentic/testing/bun";
import { closeSlackConnection, FatalSlackError, openSlackConnection, slackConnection, watchSlackConnection } from "./client.js";
import { type FakeSlack, fakeSlack, REFRESH, refusal } from "./testing.js";

// What a connection says of its Socket Mode socket, on the SDK's own client against the Slack of testing.ts.

const open = () => withTimeout(openSlackConnection("slack", "xoxb-1", { mode: "socket", appToken: "xapp-1" }), 2_000, "still opening");

let slack: FakeSlack;

beforeEach(() => {
    slack = fakeSlack();
    stubGlobal("fetch", localOnly(slack.redirects));
    // The client waits five seconds and more before each reconnect.
    const realTimeout = timers.setTimeout;
    jest.spyOn(timers, "setTimeout").mockImplementation((_ms, value, options) => realTimeout(1, value, options));
});

afterEach(async () => {
    await closeSlackConnection("slack");
    await slack.stop();
    unstubAllGlobals();
    jest.restoreAllMocks();
});

// The connection the gateway holds, and what the gateway was told of it, in order: whether it hears Slack at each change,
// and why it was lost.
const connected = async () => {
    const connection = await open();
    const told: (boolean | Error)[] = [];
    watchSlackConnection(connection, {
        onChange: () => void told.push(connection.hearing()),
        onLost: (error) => void told.push(error),
    });
    return { connection, told };
};

const PASTE = (code: string): string => `Slack rejected the appToken (${code}): paste a fresh xapp- token on the Slack capability`;

// What only the owner can end, with what they are told: the codes the client gives up on by itself, then those it would
// ask about forever.
const ENDED: readonly (readonly [string, string])[] = [
    ...["invalid_auth", "not_authed", "account_inactive", "team_disabled", "user_removed_from_team"].map((code) => [code, PASTE(code)] as const),
    ...["token_revoked", "token_expired", "not_allowed_token_type"].map((code) => [code, PASTE(code)] as const),
    [
        "missing_scope",
        "The appToken is missing the connections:write scope (missing_scope): generate an app-level token with it and paste it on the Slack capability",
    ],
];

test("a socket that ended is not hearing until the client has another, and says so at each turn", async () => {
    const { connection, told } = await connected();
    const back = Promise.withResolvers<undefined>();
    slack.answers = () => back.promise as Promise<never>;
    expect(connection.hearing()).toBe(true);
    slack.sockets[0]?.close();
    await waitFor(() => expect(told).toEqual([false]));
    expect(slackConnection("slack")).toBe(connection);
    back.resolve(undefined);
    await waitFor(() => expect(told).toEqual([false, true]));
});

test("a refresh, which opens the next socket before the last one ends, is no change", async () => {
    const { connection, told } = await connected();
    slack.sockets[0]?.send(REFRESH);
    await waitFor(() => expect(slack.sockets).toHaveLength(2));
    slack.sockets[0]?.close();
    await Bun.sleep(50);
    expect(told).toEqual([]);
    expect(connection.hearing()).toBe(true);
});

test.each(ENDED)("a reconnect Slack refuses with %s takes the connection out of the pool and says what to do", async (code, words) => {
    const { told } = await connected();
    slack.answers = () => refusal(code);
    slack.sockets[0]?.close();
    await waitFor(() => expect(told).toHaveLength(2));
    expect(told).toEqual([false, new FatalSlackError(words)]);
    expect(told[1]).toBeInstanceOf(FatalSlackError);
    expect(slackConnection("slack")).toBeUndefined();
    expect(slack.asked()).toBe(2);
});

test.each(ENDED)("a first connect Slack refuses with %s fails at once, saying what to do", async (code, words) => {
    slack.answers = () => refusal(code);
    const failure = await open().catch((error: unknown) => error);
    expect(failure).toEqual(new FatalSlackError(words));
    expect(failure).toBeInstanceOf(FatalSlackError);
    expect(slack.asked()).toBe(1);
});

test("a refusal that can pass by itself is asked about again, on a reconnect and on a first connect", async () => {
    let passing = ["internal_error", "team_added_to_org", "internal_error"];
    slack.answers = () => {
        const [code, ...later] = passing;
        passing = later;
        return code === undefined ? undefined : refusal(code);
    };
    const { told } = await connected();
    expect(slack.asked()).toBe(4);
    passing = ["internal_error", "org_login_required"];
    slack.sockets[0]?.close();
    await waitFor(() => expect(told).toEqual([false, true]));
    expect(slack.asked()).toBe(7);
});

test("a refused refresh leaves the socket that still hears, until Slack ends that one too", async () => {
    const { connection, told } = await connected();
    slack.answers = () => refusal("token_revoked");
    slack.sockets[0]?.send(REFRESH);
    await waitFor(() => expect(slack.asked()).toBe(2));
    await Bun.sleep(50);
    expect(told).toEqual([]);
    expect(slackConnection("slack")).toBe(connection);
    slack.sockets[0]?.close();
    await waitFor(() => expect(told).toHaveLength(2));
    expect(slackConnection("slack")).toBeUndefined();
});

test("a connection the gateway closes itself says nothing", async () => {
    const { told } = await connected();
    await closeSlackConnection("slack");
    await Bun.sleep(50);
    expect(told).toEqual([]);
    expect(slack.asked()).toBe(1);
});
