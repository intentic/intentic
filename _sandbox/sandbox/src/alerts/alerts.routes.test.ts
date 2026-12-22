import { memberRefusal } from "@intentic/sandbox-contract/protocol/member-reach";
import type { AlertRaise } from "@intentic/sandbox-contract/schemas/alerts";
import { call } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { provenTurnHeaders } from "../seams/workload-stamp.testing.js";
import { createAlertStore } from "./alerts-store.js";
import { createAlertsRoutes } from "./alerts.routes.js";

const RAISE: AlertRaise = { title: "theo posted on X", action: "Reply", minutes: 15, otherwise: "Nothing is sent", choices: [{ id: "a", text: "first" }] };

const nothing = (): void => undefined;
const routesOver = () => {
    const alerts = createAlertStore({ changed: nothing, raised: nothing, nudged: nothing, ended: nothing, wake: () => nothing });
    return { alerts, routes: createAlertsRoutes({ alerts }) };
};
const turn = (conversation: string): OrpcContext => ({ headers: new Headers(provenTurnHeaders(conversation)), method: "POST", url: "/alerts/raise" });
const PERSON: OrpcContext = { headers: new Headers(), method: "POST", url: "/alerts/x/answer", identity: { email: "owner@example.com", tier: "owner", methods: ["google"] } };

test("only the conversation that raised an alert waits on it or closes it", async () => {
    const { routes } = routesOver();
    const { id, conversationId } = await call(routes.raise, RAISE, { context: turn("canoe") });
    expect(conversationId).toBe("canoe");
    await expect(call(routes.wait, { id, seconds: 0 }, { context: turn("otter") })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(call(routes.done, { id, ok: true, words: "Reply posted" }, { context: turn("otter") })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await call(routes.wait, { id, seconds: 0 }, { context: turn("canoe") })).toMatchObject({ state: "open" });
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
