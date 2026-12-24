import { routeAccess } from "@intentic/sandbox-contract/protocol/route-meta";
import { guardrailsContract } from "@intentic/sandbox-contract/contracts/guardrails.contract";
import { call } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { errorCode } from "../harness/route-client.testing.js";
import { createGuardrailsRoutes } from "./guardrails.routes.js";
import { guardrailsFake } from "./guardrails.testing.js";

// The owner's guardrails through their routes: every write answers the whole view again with what each use case answers
// now, an answer a use case does not take or an item of a use case set only as a whole is refused before anything is
// written, and only the owner or Full access reaches a write (the contract's meta, which the daemon's middleware holds).

const context: OrpcContext = { headers: new Headers(), method: "PUT", url: "/guardrails/posture" };

const setup = async () => {
    const guardrails = await guardrailsFake();
    return { guardrails, routes: createGuardrailsRoutes({ guardrails }) };
};

test("reads Comfort with every use case's answer and where it came from", async () => {
    const { routes } = await setup();
    const view = await call(routes.get, undefined, { context });
    expect(view.guardrails).toEqual({ posture: "comfort", useCases: {}, items: {}, paymentCapUsd: "10" });
    expect(view.unreadable).toBe(false);
    expect(view.effective).toHaveLength(19);
    expect(view.effective.find((row) => row.useCase === "outside.risky")).toEqual({ useCase: "outside.risky", rule: "queue", source: "posture" });
});

test("switches the posture, and a use case's own answer keeps winning over it", async () => {
    const { routes, guardrails } = await setup();
    await call(routes.setUseCase, { useCase: "devices.commands", rule: "allow" }, { context });
    const view = await call(routes.setPosture, { posture: "secure" }, { context });
    expect(view.guardrails.posture).toBe("secure");
    expect(view.effective.find((row) => row.useCase === "devices.commands")).toEqual({ useCase: "devices.commands", rule: "allow", source: "useCase" });
    expect(guardrails.rule("sandbox.commands")).toEqual({ rule: "ask", source: "posture" });
    const cleared = await call(routes.clearUseCase, { useCase: "devices.commands" }, { context });
    expect(cleared.guardrails.useCases).toEqual({});
    expect(guardrails.rule("devices.commands")).toEqual({ rule: "ask", source: "posture" });
});

test("sets and clears one item's answer, a name with a slash included", async () => {
    const { routes, guardrails } = await setup();
    const view = await call(routes.setItem, { useCase: "secrets.newHost", item: "github/token", rule: "never" }, { context });
    expect(view.guardrails.items).toEqual({ "secrets.newHost:github/token": "never" });
    expect(guardrails.rule("secrets.newHost", { item: "github/token" })).toEqual({ rule: "never", source: "item" });
    expect((await call(routes.clearItem, { useCase: "secrets.newHost", item: "github/token" }, { context })).guardrails.items).toEqual({});
});

test("refuses an answer a use case does not take, and an item of one set only as a whole, writing nothing", async () => {
    const { routes, guardrails } = await setup();
    const queued = call(routes.setUseCase, { useCase: "sandbox.commands", rule: "queue" }, { context });
    await expect(queued).rejects.toThrow("sandbox.commands cannot be set to queue: it takes allow, ask");
    expect(await errorCode(queued)).toBe("BAD_REQUEST");
    await expect(call(routes.setItem, { useCase: "payments", item: "card", rule: "allow" }, { context })).rejects.toThrow(
        "payments is set only as a whole, not per item",
    );
    expect(await errorCode(call(routes.setItem, { useCase: "devices.commands", item: "rog", rule: "never" }, { context }))).toBe("BAD_REQUEST");
    expect((await guardrails.read()).guardrails).toEqual({ posture: "comfort", useCases: {}, items: {}, paymentCapUsd: "10" });
});

test("sets the payment cap the resolver queues above", async () => {
    const { routes, guardrails } = await setup();
    expect((await call(routes.setPaymentCap, { paymentCapUsd: "2.50" }, { context })).guardrails.paymentCapUsd).toBe("2.50");
    expect(guardrails.rule("payments", { amountUsd: "2.51" })).toEqual({ rule: "queue", source: "cap" });
    expect(guardrails.rule("payments", { amountUsd: "2.50" })).toEqual({ rule: "allow", source: "posture" });
});

test("sets and clears what one conversation may spend in a day", async () => {
    const { routes, guardrails } = await setup();
    expect((await call(routes.setPaymentConversationCap, { paymentConversationCapUsd: "0.75" }, { context })).guardrails.paymentConversationCapUsd).toBe("0.75");
    expect((await guardrails.read()).guardrails.paymentConversationCapUsd).toBe("0.75");
    const cleared = await call(routes.setPaymentConversationCap, {}, { context });
    expect(cleared.guardrails).not.toHaveProperty("paymentConversationCapUsd");
    await expect(call(routes.setPaymentConversationCap, { paymentConversationCapUsd: "lots" }, { context })).rejects.toThrow();
});

test("keeps every write from agents, panels and anyone given only a part of the sandbox, and lets the agent read", () => {
    const { get, ...writes } = guardrailsContract;
    expect(routeAccess("GET", get["~orpc"].meta)).toMatchObject({ floor: "maintainer", right: "none", agent: true, control: "never" });
    for (const [name, write] of Object.entries(writes)) {
        expect([name, routeAccess(write["~orpc"].route.method ?? "PUT", write["~orpc"].meta)]).toMatchObject([
            name,
            { floor: "maintainer", right: "none", agent: false, panel: false, control: "never" },
        ]);
    }
});
