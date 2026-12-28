import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { channelId, type RelayChannel, type WebPushChannel } from "@intentic/sandbox-contract/schemas/push";
import pino from "pino";
import webpush, { WebPushError } from "web-push";
import { createPushSender } from "./push.js";
import { OPERATORS } from "./push-audience.js";
import { filePushStore } from "./push-store.js";
import { proxyPage, relayRefusal } from "./senders/relay.testing.js";

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
    jest.restoreAllMocks();
});

const storePath = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-push-"));
    tempDirs.push(dir);
    return join(dir, "push.json");
};

const subscription = (endpoint: string): WebPushChannel => ({ kind: "webpush", endpoint, keys: { p256dh: "p256dh-key", auth: "auth-secret" } });

const relayChannel = (deviceId: string): RelayChannel => ({
    kind: "relay",
    url: "https://platform.example/rpc/push/send",
    deviceId,
    secret: `secret-${deviceId}`,
});

const idsOf = (channels: readonly (WebPushChannel | RelayChannel)[]): string[] => channels.map(channelId);

// Two pairs, or a new one after a restart, and every browser is subscribed to a key the daemon no longer signs with.
test("one VAPID keypair is minted, for concurrent first requests and across restarts, and only the daemon can read it", async () => {
    const path = await storePath();
    const store = filePushStore(path);
    const [first, second] = await Promise.all([store.keys(), store.keys(), store.list()]);
    expect(first.privateKey).not.toBe("");
    expect(second).toEqual(first);
    expect(await filePushStore(path).keys()).toEqual(first);
    // It can forge notifications to the owner's devices.
    expect((await stat(path)).mode & 0o777).toBe(0o600);
});

test("concurrent registrations all survive a reload, a device registered again replaces its row under its new member, and one is removed alone", async () => {
    const path = await storePath();
    const store = filePushStore(path);
    const filed = async (): Promise<[string, string | undefined][]> => (await filePushStore(path).list()).map((entry) => [channelId(entry), entry.member]);
    await Promise.all([store.add(subscription("https://push.example/laptop"), "ada@example.com"), store.add(relayChannel("phone")), store.add(subscription("https://push.example/old"))]);
    expect(await filed()).toEqual([
        ["https://push.example/laptop", "ada@example.com"],
        ["phone", undefined],
        ["https://push.example/old", undefined],
    ]);

    const rotated: WebPushChannel = { ...subscription("https://push.example/laptop"), keys: { p256dh: "rotated", auth: "rotated" } };
    await store.add(rotated, "bob@example.com");
    await store.remove("https://push.example/old");
    expect(await filed()).toEqual([
        ["phone", undefined],
        ["https://push.example/laptop", "bob@example.com"],
    ]);
    expect((await store.list())[1]).toMatchObject(rotated);
});

test("a file from before devices named their member still reads back, and a corrupt one is replaced rather than crashing the daemon", async () => {
    const path = await storePath();
    const earlier = [subscription("https://push.example/old"), relayChannel("old-phone")];
    await writeFile(path, JSON.stringify({ publicKey: "public-key", privateKey: "private-key", channels: earlier }));
    expect(await filePushStore(path).list()).toEqual(earlier);

    await writeFile(path, "{ not json");
    expect((await filePushStore(path).keys()).publicKey).not.toBe("");
    expect(JSON.parse(await readFile(path, "utf8")).channels).toEqual([]);
});

const sample = { title: "intentic", body: "done", tag: "t" };

// What a send to these devices reported, and the ones left registered after it. The
// devices name no member, so they are the owner's own tools' and hear the sandbox's own news (push.ts).
const sendingTo = async (devices: readonly (WebPushChannel | RelayChannel)[]) => {
    const store = filePushStore(await storePath());
    for (const device of devices) {
        await store.add(device);
    }
    const delivery = await createPushSender(store, pino({ level: "silent" }), async () => ({ callerOf: () => undefined })).notify(sample, OPERATORS);
    return { delivery, left: idsOf(await store.list()) };
};

const LIVE = "https://push.example/live";
const REFUSING = "https://push.example/refusing";

// 403 is a stale key's: a recreated sandbox's old endpoints must not be retried forever.
test.each([
    [403, [LIVE]],
    [410, [LIVE]],
    [500, [REFUSING, LIVE]],
])("a browser whose push service answers %i leaves %j registered, and the others are still notified", async (status, left) => {
    jest.spyOn(webpush, "setVapidDetails").mockImplementation(() => undefined);
    jest.spyOn(webpush, "sendNotification").mockImplementation(async (target) => {
        if (target.endpoint === REFUSING) {
            throw new WebPushError("refused", status, {}, "", target.endpoint);
        }
        return { statusCode: 201, body: "", headers: {} };
    });
    expect(await sendingTo([subscription(REFUSING), subscription(LIVE)])).toEqual({ delivery: { delivered: 1, failed: 1 }, left });
});

// A platform that is down answers through its proxy, or not at all, and neither says anything about the phone.
test.each([
    ["the relay's own gone answer", async () => relayRefusal(410, "GONE", true), ["live"]],
    ["a proxy's 404 in front of the relay", async () => proxyPage(404), ["refusing", "live"]],
    ["a relay that cannot be reached", () => Promise.reject(new Error("connect ECONNREFUSED")), ["refusing", "live"]],
])("%s leaves the right phones registered, and the others are still notified", async (_name, answer, left) => {
    const posted: unknown[] = [];
    const relay = async (url: URL | RequestInfo, init?: RequestInit): Promise<Response> => {
        const sent = JSON.parse(String(init?.body));
        if (sent.deviceId === "refusing") {
            const { body, status } = await answer();
            return new Response(body, { status });
        }
        posted.push([url, sent]);
        return new Response(`{"delivered":true}`);
    };
    jest.spyOn(globalThis, "fetch").mockImplementation(Object.assign(relay, { preconnect: globalThis.fetch.preconnect }));
    expect(await sendingTo([relayChannel("refusing"), relayChannel("live")])).toEqual({ delivery: { delivered: 1, failed: 1 }, left });
    expect(posted).toEqual([["https://platform.example/rpc/push/send", { deviceId: "live", secret: "secret-live", notification: sample }]]);
});

test("how much reaches a person is kept for them alone, and is the default until they choose", async () => {
    const path = await storePath();
    const store = filePushStore(path);
    await store.add(subscription("https://push.example/laptop"), "ada@example.com");
    expect(await store.reach("ada@example.com")).toBe("smart");
    await store.setReach("Ada@Example.com", "asks");
    const reloaded = filePushStore(path);
    expect([await reloaded.reach("ada@example.com"), await reloaded.reach("bob@example.com"), await reloaded.reach(undefined)]).toEqual(["asks", "smart", "smart"]);
    expect(await reloaded.list()).toHaveLength(1);
});
