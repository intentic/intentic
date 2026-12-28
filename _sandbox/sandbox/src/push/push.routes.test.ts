import type { PushChannel, PushReach } from "@intentic/sandbox-contract/schemas/push";
import { unstubbed } from "@intentic/testing";
import { call } from "@orpc/server";
import { contextAs, type OrpcContext } from "../app-env.js";
import type { Services } from "../composition.js";
import { createPushRoutes } from "./push.routes.js";
import { personActor, toolActor } from "../auth/actor.js";

/* A device is filed under the member whose verified session registered it, which is what lets a notification skip
 * only the devices of the member who is looking (push.ts). The daemon knows the caller; the device never says. */

const laptop: PushChannel = { kind: "webpush", endpoint: "https://push.example/laptop", keys: { p256dh: "p256dh-key", auth: "auth-secret" } };

// The request as the middleware hands it on: with no verified caller (loopback, no sign-in), or with the one it verified.
const anonymous: OrpcContext = { headers: new Headers(), method: "POST", url: "/push/subscribe", actor: toolActor("loopback") };
const signedIn = (email: string): OrpcContext => contextAs(personActor({ email, tier: "collaborator", methods: ["google"] }), anonymous);

const asGuest = (email: string): OrpcContext => contextAs(personActor({ email, tier: "guest", methods: ["google"] }), anonymous);
const config = { platform: { url: "https://api.intentic.dev" } } as Services["config"];

const routes = () => {
    const filed: { readonly channel: PushChannel; readonly member: string | undefined }[] = [];
    const push = createPushRoutes({
        config,
        push: unstubbed<Services["push"]>("push", {
            add: async (channel, member) => {
                filed.push({ channel, member });
            },
        }),
        pushSender: unstubbed<Services["pushSender"]>("pushSender", {}),
    });
    return { push, filed };
};

test("a device is filed under the verified caller, whatever member the device itself names", async () => {
    const { push, filed } = routes();
    await call(push.subscribe, laptop, { context: signedIn("ada@example.com") });
    // A member on the body is not the device's to claim: the contract drops it before the route sees it.
    const claiming = { ...laptop, member: "mallory@example.com" };
    await call(push.subscribe, claiming, { context: signedIn("ada@example.com") });
    expect(filed).toEqual([
        { channel: laptop, member: "ada@example.com" },
        { channel: laptop, member: "ada@example.com" },
    ]);
});

// The words of a notification are the caller's to read back only when it was sent to their own devices; every other
// asking (someone else's, never sent, no longer kept, no member identity) is the same not-found, so asking reveals nothing.
test("a notification's words are read back only by a member it was sent to", async () => {
    const sentToAda = { title: "Turn finished", body: "Fix the login redirect", url: "/?conversation=c1", tag: "turn-c1", sentAt: "2026-10-19T12:00:00.000Z" };
    const push = createPushRoutes({
        config,
        push: unstubbed<Services["push"]>("push", {}),
        pushSender: unstubbed<Services["pushSender"]>("pushSender", {
            sent: (tag, member) => (tag === "turn-c1" && member === "ada@example.com" ? sentToAda : undefined),
        }),
    });
    await expect(call(push.notification, { tag: "turn-c1" }, { context: signedIn("ada@example.com") })).resolves.toEqual(sentToAda);
    await expect(call(push.notification, { tag: "turn-c1" }, { context: signedIn("bob@example.com") })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(call(push.notification, { tag: "turn-c2" }, { context: signedIn("ada@example.com") })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(call(push.notification, { tag: "turn-c1" }, { context: anonymous })).rejects.toMatchObject({ code: "NOT_FOUND" });
});

// A device registered before devices named their member hears only the sandbox's own news (push.ts) until somebody claims it.
test("a device that names nobody becomes the member's whose signed-in editor asks after it", async () => {
    const filed: { readonly channel: PushChannel; readonly member: string | undefined }[] = [];
    const push = createPushRoutes({
        config,
        push: unstubbed<Services["push"]>("push", {
            keys: async () => ({ publicKey: "public-key", privateKey: "private-key" }),
            list: async () => [laptop],
            reach: async () => "smart",
            add: async (channel, member) => {
                filed.push({ channel, member });
            },
        }),
        pushSender: unstubbed<Services["pushSender"]>("pushSender", {}),
    });
    await call(push.config, { id: laptop.endpoint }, { context: anonymous });
    expect(filed).toEqual([]);
    await expect(call(push.config, { id: laptop.endpoint }, { context: signedIn("ada@example.com") })).resolves.toMatchObject({ subscribed: true });
    expect(filed).toEqual([{ channel: laptop, member: "ada@example.com" }]);
});

// A guest cannot make the daemon post anywhere in any other way, so their device may not be the way either.
test("a guest's device is notified at a push service or this sandbox's own platform, and at no other address", async () => {
    const { push, filed } = routes();
    const browser = (endpoint: string): PushChannel => ({ kind: "webpush", endpoint, keys: { p256dh: "key", auth: "secret" } });
    const app = (url: string): PushChannel => ({ kind: "relay", url, deviceId: "d1", secret: "s1" });
    const taken = [
        browser("https://fcm.googleapis.com/fcm/send/abc"),
        browser("https://updates.push.services.mozilla.com/wpush/v2/abc"),
        browser("https://web.push.apple.com/abc"),
        app("https://api.intentic.dev/api/push/send"),
    ];
    for (const channel of taken) {
        await call(push.subscribe, channel, { context: asGuest("sam@example.com") });
    }
    expect(filed.map(({ member }) => member)).toEqual(taken.map(() => "sam@example.com"));
    for (const channel of [
        browser("http://127.0.0.1:4100/agent"),
        browser("https://fcm.googleapis.com.evil.example/abc"),
        browser("https://evilpush.apple.com.example/abc"),
        browser("https://fcm.googleapis.com:8443/abc"),
        app("http://169.254.169.254/latest"),
        app("https://api.intentic.dev.evil.example/api/push/send"),
    ]) {
        await expect(call(push.subscribe, channel, { context: asGuest("sam@example.com") })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(filed).toHaveLength(taken.length);
});

test("a guest unregisters their own devices and nobody else's, and is told no different", async () => {
    const removed: string[] = [];
    const push = createPushRoutes({
        config,
        push: unstubbed<Services["push"]>("push", {
            list: async () => [
                { ...laptop, member: "ada@example.com" },
                { kind: "relay", url: "https://api.intentic.dev/api/push/send", deviceId: "sams", secret: "s", member: "Sam@example.com" },
            ],
            remove: async (id) => void removed.push(id),
        }),
        pushSender: unstubbed<Services["pushSender"]>("pushSender", {}),
    });
    expect(await call(push.unsubscribe, { id: "https://push.example/laptop" }, { context: asGuest("sam@example.com") })).toEqual({ ok: true });
    expect(removed).toEqual([]);
    await call(push.unsubscribe, { id: "sams" }, { context: asGuest("sam@example.com") });
    expect(removed).toEqual(["sams"]);
});

test("how much reaches a person is their own to choose and to read, by who they are signed in as", async () => {
    const chosen = new Map<string, PushReach>();
    const push = createPushRoutes({
        config,
        push: unstubbed<Services["push"]>("push", {
            keys: async () => ({ publicKey: "public-key", privateKey: "private-key" }),
            list: async () => [],
            reach: async (member) => chosen.get(member ?? "") ?? "smart",
            setReach: async (member, reach) => void chosen.set(member, reach),
        }),
        pushSender: unstubbed<Services["pushSender"]>("pushSender", {}),
    });
    await call(push.reach, { reach: "asks" }, { context: signedIn("ada@example.com") });
    await expect(call(push.config, {}, { context: signedIn("ada@example.com") })).resolves.toMatchObject({ reach: "asks" });
    await expect(call(push.config, {}, { context: signedIn("bob@example.com") })).resolves.toMatchObject({ reach: "smart" });
    await expect(call(push.reach, { reach: "all" }, { context: anonymous })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
});
