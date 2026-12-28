import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAdaptorServer, type WebSocketServerLike } from "@hono/node-server";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { homeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { phoneConnectUrl, phoneEnrollUrl } from "@intentic/sandbox-contract/protocol/doors/phone-links";
import { PHONE_SIGNALS_READY } from "@intentic/sandbox-contract/protocol/doors/phone-protocol";
import { NOTHING_TO_SAY } from "@intentic/sandbox-contract/schemas/automation-target";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { type PhoneFacts, PhoneScopesSchema } from "@intentic/sandbox-contract/schemas/phone";
import { PhoneRulesConfigSchema, type PhonePolicy, type PhoneSignal } from "@intentic/sandbox-contract/schemas/phone-rules";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { Hono } from "hono";
import { pino } from "pino";
import { WebSocket, WebSocketServer } from "ws";
import { conversationIdentity, mainTreePlacement, placedTurn } from "../../agent/run/placement/turn-placement.js";
import { turnDoors } from "../../agent/run/turn/turn-doors.js";
import { rosterReader } from "../../auth/members/member-caller.js";
import { fileAutomationsStore } from "../../automations/automations-store.js";
import { fileSendersStore } from "../../automations/senders-store.js";
import { automationIdle } from "../../automations/fire/automation-fire.js";
import type { CompositionCore, Services } from "../../composition.js";
import { beginTurn } from "../../conversations/actor/conversation-actors.testing.js";
import { BOOT_QUIET_MS, FINISHED_STANDS_MS, openNewsDesk } from "../../conversations/news/news-desk.js";
import { deskClock } from "../../conversations/news/news-desk.testing.js";
import { fleetStoreOver, memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { conversationEntry } from "../../conversations/registry/agents-store.testing.js";
import { services as routeServices } from "../../harness/route-services.testing.js";
import { automationConfig } from "../../harness/route-stores.testing.js";
import { testConfig } from "../../env.config.testing.js";
import { createPeerHub } from "../../peers/peer-hub.js";
import { filePeerStore } from "../../peers/peer-store.js";
import { pushNews } from "../../push/news-push.js";
import { createPushSender } from "../../push/push.js";
import { pacedOver } from "../../push/pace/pace.testing.js";
import { filePushStore } from "../../push/push-store.js";
import type { TurnStarter } from "../../seams/turn-starter.js";
import { conversationsDbPath, openConversationsDb } from "../../store/conversations-db.js";
import { sqliteTurnJournal } from "../../store/journals/turn-journal.js";
import { PHONE_PEER, type PhoneAnnounced, type PhoneClient, phonePeerRoutes } from "../phone-peer.js";
import { filePhoneWake } from "../phone-wake.js";
import { phoneRulesSlice } from "./phone-rules-slice.js";

/* From twenty minutes of scrolling to a sentence on the phone's lock screen, with only the model scripted: a phone on a
   real socket says a rule was met, the rules keep it, an automation pointed at its user's assistant wakes, the turn runs
   through the engine's own doors, and what it ends with, once it has stood, is posted to that person's device and nobody
   else's. */

const SAM = "sam@example.com";
const OWNER = "owner@example.com";
const TIKTOK = "com.zhiliaoapp.musically";

const facts: PhoneFacts = {
    device: "Google Pixel 9",
    android: "16",
    sdk: 36,
    build: "direct",
    paused: false,
    access: { accessibility: true, notifications: true, screenCapture: "accessibility" },
    folders: [],
    apps: [],
    features: ["rules"],
    rules: { revision: 0, management: "none", enforcement: "basic", watching: true },
};

const scrolled = (seq: number): PhoneSignal => ({ seq, at: Date.now(), kind: "rule_met", rule: "feed", ruleKind: "streak", package: TIKTOK, label: "TikTok", minutes: 20, act: "remind" });

// Waits on something the chain does by itself; what the daemon warned of meanwhile is the first thing to read when it never does.
const until = (met: () => boolean, what: string, warned: readonly string[]): Promise<void> =>
    waitFor(() => {
        if (!met()) {
            throw new Error(`never happened: ${what}\n${warned.join("\n")}`);
        }
    }, SETTLES);

// The phone's app as the wire sees it: it keeps the policy it is sent, and its signals until it is asked for them.
const dialPhone = async (url: string, token: string) => {
    const held: PhonePolicy[] = [];
    const kept: PhoneSignal[] = [];
    const socket = new WebSocket(phoneConnectUrl(url));
    await once(socket, "open");
    socket.on("message", (data) => {
        const { id, method, params } = JSON.parse(String(data)) as { id: number; method: string; params?: Record<string, unknown> };
        const answer = (): unknown => {
            switch (method) {
                case "describe":
                    return { ...facts, rules: { ...facts.rules, revision: held.at(-1)?.revision ?? 0 } };
                case "setRules":
                    held.push(params as unknown as PhonePolicy);
                    return { ok: true };
                case "signals":
                    return { epoch: "first", signals: kept.filter((signal) => signal.seq > Number(params?.["after"])), more: false };
                case "mcp":
                    return { jsonrpc: "2.0", id: params?.["id"], result: { tools: [] } };
                default:
                    return { ok: true };
            }
        };
        socket.send(JSON.stringify({ jsonrpc: "2.0", id, result: answer() }));
    });
    socket.send(JSON.stringify({ type: "hello", token, version: "1.0.0" }));
    return {
        held,
        close: () => socket.close(),
        report: (signal: PhoneSignal) => {
            kept.push(signal);
            socket.send(JSON.stringify({ jsonrpc: "2.0", method: PHONE_SIGNALS_READY }));
        },
    };
};

const stand = async (says: string) => {
    const root = mkdtempSync(join(tmpdir(), "phone-assistant-"));
    const warned: string[] = [];
    const logger = pino({ level: "warn" }, { write: (line: string) => void warned.push(line) });
    const db = openConversationsDb(conversationsDbPath(root));
    const store = fleetStoreOver(db);
    const home = homeConversationId(SAM);
    // Sam has opened their assistant before; it is theirs alone, and runs on the model they picked.
    store.agents.save([conversationEntry({ id: home, identity: { home: true, startedBy: SAM }, social: { owner: { email: SAM, since: 0 }, reactions: [] } })]);
    const { agents, conversations } = memoryFleet(store);
    await agents.init();
    const prompts: string[] = [];
    const posted: { readonly deviceId: string; readonly notification: { readonly title: string; readonly body: string } }[] = [];
    const push = filePushStore(join(root, "push.json"));
    const config = { ...testConfig, historyRoot: join(root, "history"), workspaceRoot: root };
    const card = { id: "pixel", kind: "phone", config: { ...PhoneScopesSchema.parse({ control: "on" }), platform: "android" } } as unknown as Capability;
    let services: Services;
    const whole = (): Services => services;
    const answer = async function* (): AsyncGenerator<AgentEvent> {
        yield { kind: "delta", text: says };
        yield { kind: "done" };
    };
    // Begun, heard and settled on the fleet as streamAgent does it: the desk tells what a card says, and nothing else.
    const turn: TurnStarter["stream"] = async function* (input) {
        prompts.push(input.prompt);
        const { conversationId } = input;
        await beginTurn(conversations, conversationIdentity(input, conversationId, { isolated: false, runner: undefined }), Date.now());
        yield* placedTurn(conversations, conversationId, mainTreePlacement(answer));
    };
    // The route suites' daemon, its reactions wired as composition wires them, with every link of this chain the real one but the turn itself.
    services = routeServices({
        config,
        logger,
        turns: turnDoors(whole, turn),
        agents,
        conversations,
        turnJournal: sqliteTurnJournal(db),
        automations: fileAutomationsStore(join(root, "automations.json"), join(root, "automation-runs.json")),
        senders: fileSendersStore(join(root, "senders.json")),
        auth: {},
        ownerEmail: async () => OWNER,
        // Without commands or scripts: nobody whose agents here run either is managed (phone-rules.ts `save`).
        members: unstubbed<Services["members"]>("members", { list: async () => [{ email: SAM, tier: "guest", agents: "home", tools: { shell: false, code: false } }] }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [card] }),
        phones: filePeerStore(root, PHONE_PEER.store),
        phoneHub: createPeerHub<PhoneClient, PhoneAnnounced, PhoneFacts, ReturnType<typeof PhoneScopesSchema.parse>>(PHONE_PEER.hub, logger),
        phoneWake: filePhoneWake(root, logger, async () => ({ delivered: true })),
        pushSender: pacedOver(createPushSender(push, logger, async () => rosterReader(whole)()), { agents, roster: rosterReader(whole) }),
        ...phoneRulesSlice.build(unstubbed<CompositionCore>("core", { authRoot: join(root, "auth"), config, logger, whole })),
    });

    // The desk every ending is told by, opened as composition opens it, on a clock this suite moves.
    const clock = deskClock(Date.now());
    let turnsEnded = 0;
    const desk = openNewsDesk({
        agents,
        turns: (ended) =>
            services.events.subscribe("turn.finished", (finished) => {
                turnsEnded += 1;
                return ended(finished);
            }),
        told: (news) =>
            pushNews({ agents, pushSender: services.pushSender, roster: rosterReader(whole) }, news).catch((error: unknown) =>
                logger.warn({ err: error }, "telling the devices failed"),
            ),
        failed: (error) => logger.warn({ err: error }, "reading the fleet failed"),
        now: clock.now,
        wake: clock.wake,
    });

    const routes = phonePeerRoutes(services);
    const app = new Hono()
        .post("/system/phones/enroll", routes.enroll)
        .get("/system/phones/connect", routes.connect)
        .post("/relay", async (context) => {
            posted.push(await context.req.json());
            return context.json({ ok: true });
        });
    const sockets = new WebSocketServer({ noServer: true });
    const server = createAdaptorServer({ fetch: app.fetch, websocket: { server: sockets as unknown as WebSocketServerLike } });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const [deviceId, member] of [["sams", SAM], ["owners", OWNER]] as const) {
        await push.add({ kind: "relay", url: `${url}/relay`, deviceId, secret: "s" }, member);
    }
    const pairing = services.phones.mintPairing("pixel");
    const enrolled = await fetch(phoneEnrollUrl(url), { method: "POST", headers: { "x-intentic-pair": pairing.token } });
    const phone = await dialPhone(url, ((await enrolled.json()) as { token: string }).token);
    await services.phoneHub.whenOnline("pixel", 5_000);
    await services.phoneRules.save(
        "pixel",
        PhoneRulesConfigSchema.parse({ user: SAM, rules: [{ id: "feed", name: "Endless feeds", kind: "streak", apps: { only: [TIKTOK] }, minutes: 20, rest: 15, act: "remind" }] }),
        OWNER,
    );
    await services.automations.upsert(
        automationConfig("scrolling", {
            trigger: { kind: "listener", provider: "phone", eventType: "rule_met" },
            target: { kind: "assistant", member: SAM },
            prompt: "Talk to them about it.",
        }),
    );
    return {
        services,
        phone,
        prompts,
        posted,
        warned,
        home,
        // The assistant's turn is over, and what it ended with has stood on a desk past the quiet it keeps after a start.
        endingStood: async () => {
            await until(() => turnsEnded > 0, "the assistant's turn ended", warned);
            await clock.pass(BOOT_QUIET_MS + 2 * FINISHED_STANDS_MS);
        },
        close: () => {
            desk.stop();
            phone.close();
            server.close();
            sockets.close();
        },
    };
};

test("twenty minutes of scrolling wakes the user's assistant, and what it says reaches their device alone", async () => {
    const world = await stand("That was twenty minutes of TikTok. Fancy a walk before it gets dark?");
    try {
        await until(() => world.phone.held.some((policy) => policy.rules.some((rule) => rule.id === "feed")), "the phone was sent its rules", world.warned);
        world.phone.report(scrolled(1));
        await world.endingStood();
        await until(() => world.posted.length > 0, "a notification was posted", world.warned);
        await automationIdle("scrolling");

        expect(world.prompts).toHaveLength(1);
        expect(world.prompts[0]).toContain("TikTok met");
        expect(world.prompts[0]).toContain("Endless feeds");
        expect(world.prompts[0]).not.toContain("armed for");
        expect(world.prompts[0]).toContain("Talk to them about it.");
        expect(world.posted.map(({ deviceId }) => deviceId)).toEqual(["sams"]);
        expect(world.posted[0]?.notification.body).toBe("That was twenty minutes of TikTok. Fancy a walk before it gets dark?");
        expect((await world.services.automations.get("scrolling"))?.runs[0]).toMatchObject({ outcome: "completed", conversationId: world.home });
        // Kept for whoever manages the phone, and for Sam, whose phone it is.
        const kept = await world.services.phoneRules.signalsOf("pixel", { manages: false, email: SAM }, { limit: 10 });
        expect(kept.signals.map((signal) => signal.kind)).toEqual(["rule_met"]);
    } finally {
        world.close();
    }
});

test("an assistant with nothing to say sends nothing, and the same signal read twice wakes it once", async () => {
    const world = await stand(NOTHING_TO_SAY);
    try {
        world.phone.report(scrolled(1));
        await until(() => world.prompts.length > 0, "the assistant was woken", world.warned);
        await automationIdle("scrolling");
        await world.services.phoneRules.drain("pixel");
        await automationIdle("scrolling");
        expect(world.prompts).toHaveLength(1);
        await world.endingStood();
        expect(world.services.agents.entry(world.home)?.news?.finished).toMatchObject({ quiet: true });
        expect(world.posted).toEqual([]);
    } finally {
        world.close();
    }
});

test("more time asked for on the phone reaches its manager's device, and their yes lifts the rule on the phone", async () => {
    const world = await stand(NOTHING_TO_SAY);
    const { phoneRules } = world.services;
    try {
        const { config } = await phoneRules.get("pixel", { manages: true });
        await phoneRules.save("pixel", { ...config, managed: true }, OWNER);
        await until(() => world.phone.held.some((policy) => policy.managed !== undefined), "the phone was asked to be managed", world.warned);
        world.phone.report({ seq: 1, at: Date.now(), kind: "time_asked", rule: "feed", minutes: 15, text: "one more video from my sister" });
        await until(() => world.posted.length > 0, "the manager was asked", world.warned);
        expect(world.posted.map(({ deviceId }) => deviceId)).toEqual(["owners"]);

        const [ask] = (await phoneRules.get("pixel", { manages: true })).asks;
        await phoneRules.answer("pixel", ask?.id ?? "", { give: true });
        await until(() => (world.phone.held.at(-1)?.exceptions ?? []).length > 0, "the phone was told", world.warned);
        expect(world.phone.held.at(-1)?.exceptions).toMatchObject([{ rule: "feed" }]);
        await until(() => world.posted.some(({ deviceId }) => deviceId === "sams"), "the person who asked heard", world.warned);
    } finally {
        world.close();
    }
});
