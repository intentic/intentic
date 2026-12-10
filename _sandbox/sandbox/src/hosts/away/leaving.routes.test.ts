import type { HostLeft } from "@intentic/sandbox-contract/schemas/hosts";
import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import type { Presented } from "../../peers/enrollment.js";
import { leavingRawRoutes } from "./leaving.routes.js";

const TOKEN = "iht_jurek";
const TOKENS = new Map<string, Presented>([[TOKEN, { kind: "enrolled", id: "jurek", card: "jurek" }]]);

const appWith = (heard: [string, HostLeft][]): Hono => {
    const app = new Hono();
    app.post(
        "/system/hosts/leaving",
        leavingRawRoutes({
            hosts: unstubbed("hosts", { verify: async (token: string) => TOKENS.get(token) ?? { kind: "unknown" } }),
            computersAway: unstubbed("computersAway", { leaving: (id: string, left: HostLeft) => void heard.push([id, left]) }),
        })["POST /system/hosts/leaving"],
    );
    return app;
};

const post = (app: Hono, token: string, body: unknown) =>
    app.request("/system/hosts/leaving", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
    });

test("a computer saying it is leaving is heard as itself, with what goes and why", async () => {
    const heard: [string, HostLeft][] = [];
    const response = await post(appWith(heard), TOKEN, {
        removing: "agent",
        reason: "ic uninstall (Remove everything), started from the desktop app",
    });
    expect(response.status).toBe(202);
    expect(heard).toEqual([["jurek", { removing: "agent", reason: "ic uninstall (Remove everything), started from the desktop app" }]]);
});

test("a leaving without a computer's token, or that says nothing readable, is not heard", async () => {
    const heard: [string, HostLeft][] = [];
    const app = appWith(heard);
    expect((await post(app, "nope", { removing: "agent", reason: "x" })).status).toBeGreaterThanOrEqual(400);
    expect((await post(app, TOKEN, { removing: "everything", reason: "x" })).status).toBe(400);
    expect((await post(app, TOKEN, { removing: "link", reason: "  " })).status).toBe(400);
    expect(heard).toEqual([]);
});
