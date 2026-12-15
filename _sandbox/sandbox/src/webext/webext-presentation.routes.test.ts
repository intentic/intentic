import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import type { Presented } from "../peers/enrollment.js";
import type { HeldPresentation } from "../system/presentation/presentation-store.js";
import { createWebExtPresentationRoute } from "./webext.routes.js";

const TOKEN = "iwx_chrome";
const TOKENS = new Map<string, Presented>([[TOKEN, { kind: "enrolled", id: "chrome", card: "chrome" }]]);
const LOGO = "data:image/svg+xml;utf8,%3Csvg%2F%3E";

const appHolding = (held: HeldPresentation | undefined): Hono => {
    const app = new Hono();
    app.get(
        "/system/webext/presentation",
        createWebExtPresentationRoute({
            webexts: unstubbed("webexts", { verify: async (token: string) => TOKENS.get(token) ?? { kind: "unknown" } }),
            presentation: unstubbed("presentation", { held: async () => held }),
        }),
    );
    return app;
};

test("a paired browser reads the sandbox's name and logo, and nothing else the daemon keeps with them", async () => {
    const app = appHolding({ name: "intentic", image: LOGO, digest: "d1", at: "2026-12-15T00:00:00.000Z" });
    const response = await app.request("/system/webext/presentation", { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ name: "intentic", image: LOGO });
});

test("before the sandbox has heard them, both are null", async () => {
    const response = await appHolding(undefined).request("/system/webext/presentation", { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(await response.json()).toEqual({ name: null, image: null });
});

test("without a paired browser's token the door does not answer", async () => {
    const response = await appHolding({ name: "intentic", at: "2026-12-15T00:00:00.000Z" }).request("/system/webext/presentation", {
        headers: { authorization: "Bearer someone-else" },
    });
    expect(response.status).toBe(401);
});
