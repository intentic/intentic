import { memberRefusal } from "@intentic/sandbox-contract/protocol/member-reach";
import type { AlertRaise } from "@intentic/sandbox-contract/schemas/alerts";
import { call } from "@orpc/server";
import { createTurnMounts, type InProcessServer, type RpcMessage } from "../agent/tools/turn-mounts.js";
import { contextAs, type OrpcContext } from "../app-env.js";
import { provenTurnHeaders } from "../seams/workload-stamp.testing.js";
import { createAlertStore } from "./alerts-store.js";
import { createAlertsRoutes } from "./alerts.routes.js";
import { personActor, toolActor } from "../auth/actor.js";

const RAISE: AlertRaise = {
    title: "theo posted on X",
    action: "Reply",
    minutes: 15,
    otherwise: "Nothing is sent",
    choices: [{ id: "a", text: "first" }],
};

const nothing = (): void => undefined;
const routesOver = (router?: InProcessServer) => {
    const alerts = createAlertStore({ changed: nothing, raised: nothing, nudged: nothing, ended: nothing, wake: () => nothing });
    const turnMounts = createTurnMounts({ baseUrl: () => "http://127.0.0.1:1/mcp" });
    const lease = turnMounts.lease("canoe", { granted: ["x"] });
    if (router !== undefined) {
        lease.open({ name: "browser", target: { kind: "browser", router } });
    }
    return {
        alerts,
        lease,
        routes: createAlertsRoutes({ alerts, turnMounts, capabilities: { get: async (id) => ({ id, kind: "browser", config: { platform: "x" } }) } }),
    };
};
const turn = (conversation: string): OrpcContext => ({
    headers: new Headers(provenTurnHeaders(conversation)),
    method: "POST",
    url: "/alerts/raise",
    actor: toolActor("agent"),
});
const PERSON = contextAs(personActor({ email: "owner@example.com", tier: "owner", methods: ["google"] }), {
    headers: new Headers(),
    method: "POST",
    url: "/alerts/x/answer",
});

const DIRECT: AlertRaise = {
    ...RAISE,
    delivery: { kind: "x-reply", account: "x" },
    limit: 280,
    as: { name: "Me", handle: "@me" },
    source: { logo: "x", url: "https://x.com/theo/status/1", author: { name: "Theo", handle: "@theo" } },
};
const result = (value: unknown): RpcMessage => ({ result: { content: [{ type: "text", text: `### Result\n${JSON.stringify(value)}` }] } });

test("the press dispatches exactly once even without a waiter, and the raiser only receives the receipt", async () => {
    const sent: RpcMessage[] = [];
    const receipt = Promise.withResolvers<RpcMessage>();
    const { routes } = routesOver({
        close: nothing,
        handle: async (message) => {
            sent.push(message);
            return sent.length === 1 ? result({ state: "ready" }) : receipt.promise;
        },
    });
    const context = turn("canoe");
    const { id } = await call(routes.raise, DIRECT, { context });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.params).toMatchObject({ name: "browser_run_code_unsafe", arguments: { account: "x" } });
    const text = 'my edit "with quotes"\nand a newline';
    const answer = { kind: "send", text, choice: "a" } as const;
    await call(routes.answer, { id, answer }, { context: PERSON });
    expect(sent).toHaveLength(2);
    expect(sent[1]?.params).toMatchObject({ arguments: { code: expect.stringContaining(JSON.stringify(text)), account: "x" } });
    const waited = call(routes.wait, { id, seconds: 5 }, { context });
    await expect(call(routes.answer, { id, answer }, { context: PERSON })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(call(routes.done, { id, ok: true, words: "fake" }, { context })).rejects.toMatchObject({ code: "CONFLICT" });
    receipt.resolve(result({ state: "posted", path: "/me/status/2" }));
    expect(await waited).toMatchObject({ answer: { text }, outcome: { ok: true, url: "https://x.com/me/status/2" } });
    expect(sent).toHaveLength(2);
});

test("a reply requires the raiser's live X account and the exact post on the card", async () => {
    const { routes, lease } = routesOver({ close: nothing, handle: async () => result({ state: "ready" }) });
    const context = turn("canoe");
    await expect(call(routes.raise, DIRECT, { context: turn("otter") })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(call(routes.raise, { ...DIRECT, delivery: { kind: "x-reply", account: "other" } }, { context })).rejects.toMatchObject({
        code: "FORBIDDEN",
    });
    for (const url of ["https://x.com.evil/theo/status/1", "https://x.com/other/status/1", "https://x.com/theo/status/1/likes"]) {
        await expect(call(routes.raise, { ...DIRECT, source: { ...DIRECT.source, url } }, { context })).rejects.toMatchObject({
            code: "BAD_REQUEST",
        });
    }
    const { id } = await call(routes.raise, DIRECT, { context });
    lease.release();
    await call(routes.answer, { id, answer: { kind: "send", text: "first" } }, { context: PERSON });
    expect(await call(routes.wait, { id, seconds: 1 }, { context })).toMatchObject({
        outcome: { ok: false, words: expect.stringContaining("session ended") },
    });
});

// What the browser router answers for an account another conversation has open: a sentence, and no page ever hears the call.
test("a browser another conversation holds raises no card, and a reply it stops is said as not sent", async () => {
    const held: RpcMessage = {
        result: { isError: true, content: [{ type: "text", text: 'x: conversation "otter" has this account\'s browser open.' }] },
    };
    const context = turn("canoe");
    const busy = routesOver({ close: nothing, handle: async () => held });
    await expect(call(busy.routes.raise, DIRECT, { context })).rejects.toMatchObject({
        code: "CONFLICT",
        message: expect.stringContaining('conversation "otter"'),
    });
    expect(busy.alerts.list().alerts).toEqual([]);

    const answers = [result({ state: "ready" }), held];
    const { routes } = routesOver({ close: nothing, handle: async () => answers.shift() });
    const { id } = await call(routes.raise, DIRECT, { context });
    await call(routes.answer, { id, answer: { kind: "send", text: "first" } }, { context: PERSON });
    expect(await call(routes.wait, { id, seconds: 1 }, { context })).toMatchObject({
        outcome: { ok: false, words: expect.stringMatching(/^Reply not sent/u) },
    });
});

test("only the conversation that raised an alert waits on it or closes it", async () => {
    const { routes } = routesOver();
    const { id, conversationId } = await call(routes.raise, RAISE, { context: turn("canoe") });
    expect(conversationId).toBe("canoe");
    await expect(call(routes.wait, { id, seconds: 0 }, { context: turn("otter") })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(call(routes.done, { id, ok: true, words: "Reply posted" }, { context: turn("otter") })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await call(routes.wait, { id, seconds: 0 }, { context: turn("canoe") })).toMatchObject({ state: "open" });
});

test("an alert may come with no words to pick from: the person writes them", async () => {
    const { routes } = routesOver();
    const { id } = await call(routes.raise, { ...RAISE, choices: [] }, { context: turn("canoe") });
    await call(routes.answer, { id, answer: { kind: "send", text: "only mine" } }, { context: PERSON });
    const { answer } = await call(routes.wait, { id, seconds: 1 }, { context: turn("canoe") });
    expect(answer).toMatchObject({ text: "only mine" });
    expect(answer?.choice).toBeUndefined();
});

test("a person's answer says who gave it, and a second one hears it was too late", async () => {
    const { routes } = routesOver();
    const { id } = await call(routes.raise, RAISE, { context: turn("canoe") });
    expect(await call(routes.answer, { id, answer: { kind: "send", choice: "a", text: "first, mine" } }, { context: PERSON })).toMatchObject({
        state: "answered",
        answer: { text: "first, mine", by: "owner@example.com" },
    });
    await expect(call(routes.answer, { id, answer: { kind: "skip" } }, { context: PERSON })).rejects.toMatchObject({ code: "CONFLICT" });
});

// An answer sends words in the owner's name, so neither reading nor answering is open below the operating tier.
test("reading and answering are the operating tier's", () => {
    expect(memberRefusal({ tier: "maintainer" }, "GET", "/alerts")).toBeUndefined();
    expect(memberRefusal({ tier: "writer" }, "GET", "/alerts")).toMatchObject({ floor: "maintainer" });
    expect(memberRefusal({ tier: "writer" }, "POST", "/alerts/x/answer")).toMatchObject({ floor: "maintainer" });
});
