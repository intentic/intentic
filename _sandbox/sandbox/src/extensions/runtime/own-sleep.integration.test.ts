import { ExtensionSleepFrameSchema } from "@intentic/sandbox-contract/extension-protocol";
import { waitFor } from "@intentic/testing/bun";
import { Hono } from "hono";
import { memoryDoorTokens } from "../../auth/tokens/door-tokens.testing.js";
import { testConfig } from "../../env.config.testing.js";
import { beforeHostedSleep, setSleepBootFacts } from "./extension-sleep.js";
import { as, framesOf, ownDaemon } from "./own-doors.testing.js";
import { createExtensionSleepDoors } from "./own-sleep.js";

// Hosted sleep's doors for an extension's own code (own-sleep.ts, extension-sleep.ts): a wake URL only for its own
// `wakes` routes and the same one every time, the before-sleep watch told and waited on, and what the boot follows.

const PUBLIC_URL = "https://sandbox-abcdef012345.sbx.test";

const setup = () => {
    const doorTokens = memoryDoorTokens();
    const listener = {
        provider: "chatty",
        events: [{ type: "message", label: "Messages" }],
        automation: { label: "Chatty", channel: { label: "Room", placeholder: "every room" }, starterPrompt: "A message." },
    };
    const publicRoutes = [
        { path: "*/events", methods: ["POST"], automation: true, wakes: true },
        { path: "status", methods: ["GET"] },
    ];
    const { services } = ownDaemon({ chatty: { engines: { intentic: "^2.57.0" }, contributes: { listener, publicRoutes } }, plain: {} }, { doorTokens });
    services.config.sandbox = { ...testConfig.sandbox, publicUrl: PUBLIC_URL };
    const sleep = createExtensionSleepDoors(services);
    const app = new Hono()
        .post("/extension/sleep/wake-url", sleep.wakeUrl)
        .get("/extension/sleep/boot", sleep.boot)
        .post("/extension/sleep/watch", sleep.watch)
        .post("/extension/sleep/ready", sleep.ready)
        .post("/extension/sleep/heard", sleep.heard);
    return { app, doorTokens };
};

test("a wake URL names one of the caller's own `wakes` routes, keeps one secret for it, and refuses anything else", async () => {
    const { app, doorTokens } = setup();
    const asked = async (token: string, body: object) => app.request("/extension/sleep/wake-url", as(token, body));
    const first = await (await asked("chatty-token", { route: "*/events", automationId: "auto-1" })).json();
    const secret = await doorTokens.peek("wake", "/door/acme.chatty/auto-1/events");
    expect(first).toEqual({ url: `${PUBLIC_URL}/door/acme.chatty/auto-1/events?wake=${secret}` });
    expect(await (await asked("chatty-token", { route: "*/events", automationId: "auto-1" })).json()).toEqual(first);
    expect((await asked("chatty-token", { route: "status" })).status).toBe(400);
    expect((await asked("chatty-token", { route: "*/events" })).status).toBe(400);
    expect((await asked("plain-token", { route: "*/events", automationId: "auto-1" })).status).toBe(400);
    expect((await asked("nobody", { route: "*/events", automationId: "auto-1" })).status).toBe(403);
});

test("a sleep tells every watch and waits until each answered ready, until its deadline for one that does not, and for nobody once they let go", async () => {
    const { app } = setup();
    const { frames, stop } = framesOf(await app.request("/extension/sleep/watch", as("chatty-token", {})), ExtensionSleepFrameSchema);
    await waitFor(() => expect(frames).toEqual([{ kind: "heartbeat" }]));
    const sleeping = beforeHostedSleep(5_000);
    await waitFor(() => expect(frames.map((frame) => frame.kind)).toEqual(["heartbeat", "sleep"]));
    const told = frames[1];
    const id = told?.kind === "sleep" ? told.id : "";
    let slept = false;
    void sleeping.then(() => (slept = true));
    // Another extension cannot answer a sleep it was not told.
    expect((await app.request("/extension/sleep/ready", as("plain-token", { id }))).status).toBe(200);
    await Promise.resolve();
    expect(slept).toBe(false);
    expect((await app.request("/extension/sleep/ready", as("chatty-token", { id }))).status).toBe(200);
    expect(await sleeping).toEqual({ told: 1, answered: 1 });
    expect(await beforeHostedSleep(20)).toEqual({ told: 1, answered: 0 });
    await stop();
    await waitFor(async () => expect(await beforeHostedSleep(20)).toEqual({ told: 0, answered: 0 }));
});

test("a boot says what it follows, from what is known until the platform has spoken", async () => {
    const { app } = setup();
    const spoken = Promise.withResolvers<{ afterSleep: boolean; requestWake: boolean }>();
    setSleepBootFacts({ afterSleep: true, requestWake: false }, () => spoken.promise);
    const asked = app.request("/extension/sleep/boot", as("chatty-token"));
    spoken.resolve({ afterSleep: true, requestWake: true });
    expect(await (await asked).json()).toEqual({ afterSleep: true, requestWake: true });
    expect((await app.request("/extension/sleep/boot", as("nobody"))).status).toBe(403);
});

test("what the platform heard while it slept is nothing on a sandbox it does not host, and only for a known extension", async () => {
    const { app } = setup();
    expect(testConfig.sandbox.vm).toBe(false);
    expect(await (await app.request("/extension/sleep/heard", as("chatty-token", {}))).json()).toEqual({ heard: [] });
    expect((await app.request("/extension/sleep/heard", as("nobody", {}))).status).toBe(403);
});
