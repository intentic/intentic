import { WORKSPACE_ROOT } from "@intentic/constants";
import type { WebExtCookie } from "@intentic/sandbox-contract/schemas/webext";
import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import type { Presented } from "../peers/enrollment.js";
import { createWebExtPageRoute } from "./webext.routes.js";

const TOKEN = "iwx_intentic";
const TOKENS = new Map<string, Presented>([[TOKEN, { kind: "enrolled", id: "intentic", card: "intentic" }]]);

const cookie = (domain: string, over: Partial<WebExtCookie> = {}): WebExtCookie => ({
    name: "sid",
    value: "a-value-nobody-logs",
    domain,
    path: "/",
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    ...over,
});

const door = (fails?: Error) => {
    const opened: { url: string | undefined; signIn: unknown }[] = [];
    const logged: string[] = [];
    const log = (fields: unknown, message?: string): void => void logged.push(`${JSON.stringify(fields)} ${message ?? ""}`);
    const app = new Hono();
    app.post(
        "/system/webext/page",
        createWebExtPageRoute(
            {
                webexts: unstubbed("webexts", { verify: async (token: string) => TOKENS.get(token) ?? { kind: "unknown" } }),
                workspace: unstubbed("workspace", { root: WORKSPACE_ROOT }),
                logger: unstubbed("logger", { info: log, warn: log }),
            },
            async (_deps, url, signIn) => {
                if (fails !== undefined) {
                    throw fails;
                }
                opened.push({ url, signIn });
                return { name: "browser-own" };
            },
        ),
    );
    const send = (body: unknown, token = TOKEN) =>
        app.request("/system/webext/page", {
            method: "POST",
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify(body),
        });
    return { opened, logged, send };
};

test("a page the person sends opens in their own window, by its address alone", async () => {
    const { opened, send } = door();
    const response = await send({ url: "https://app.example.co.uk/inbox?x=1" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(opened).toEqual([{ url: "https://app.example.co.uk/inbox?x=1", signIn: [] }]);
});

test("their sign-in comes along as Chromium takes it, and no line of the log holds it", async () => {
    const { opened, logged, send } = door();
    const response = await send({
        url: "https://app.example.co.uk/",
        cookies: [cookie("app.example.co.uk", { path: "/api" }), cookie(".example.co.uk", { expires: 1_900_000_000 })],
    });
    expect(response.status).toBe(200);
    expect(opened[0]?.signIn).toEqual([
        { ...cookie("app.example.co.uk", { path: "/api" }), expires: -1 },
        { ...cookie(".example.co.uk"), expires: 1_900_000_000 },
    ]);
    expect(logged.join("\n")).toContain('"signedIn":true');
    expect(logged.join("\n")).not.toMatch(/a-value-nobody-logs|sid/u);
});

test("a cookie the page's own host would not be sent opens nothing", async () => {
    for (const domain of ["example.co.uk", "mail.example.co.uk", ".mail.example.co.uk", ".bank.co.uk", ".ample.co.uk"]) {
        const { opened, send } = door();
        const response = await send({ url: "https://app.example.co.uk/", cookies: [cookie("app.example.co.uk"), cookie(domain)] });
        expect(response.status, domain).toBe(400);
        expect(opened, domain).toEqual([]);
    }
});

test("only a web page opens, and only for a browser that is paired", async () => {
    const { opened, send } = door();
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "chrome://settings", "not an address"]) {
        expect((await send({ url })).status, url).toBe(400);
    }
    expect((await send({ url: "https://a.test/" }, "someone-else")).status).toBe(401);
    expect((await send({})).status).toBe(400);
    expect(opened).toEqual([]);
});

test("a browser that will not start says why, and never beside a sign-in", async () => {
    const { send } = door(new Error("the browser is not installed"));
    const bare = await send({ url: "https://a.test/" });
    expect([bare.status, await bare.json()]).toEqual([
        503,
        { ok: false, message: "The sandbox's browser did not open the page: the browser is not installed" },
    ]);
    const signedIn = await send({ url: "https://a.test/", cookies: [cookie("a.test")] });
    expect(await signedIn.json()).toEqual({ ok: false, message: "The sandbox's browser did not open the page." });
});
