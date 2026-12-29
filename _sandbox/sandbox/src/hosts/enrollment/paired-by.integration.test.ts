import { once } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAdaptorServer, type WebSocketServerLike } from "@hono/node-server";
import { withTimeout } from "@intentic/base/async";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { unstubbed } from "@intentic/testing";
import { SETTLES, stubEnv } from "@intentic/testing/bun";
import { Hono } from "hono";
import { pino } from "pino";
import { WebSocket, WebSocketServer } from "ws";
import { createApp } from "../../app.js";
import type { AppEnv } from "../../app-env.js";
import { createAuthorizer } from "../../auth/auth.js";
import { createAuthSlice } from "../../auth/auth-slice.js";
import { createAuthConnections } from "../../auth/connections.js";
import { revokeHeld } from "../../auth/members/revoke-held.js";
import { memoryCapabilitiesStore } from "../../capabilities/capabilities-slice.testing.js";
import type { Services } from "../../composition.js";
import { testConfig } from "../../env.config.testing.js";
import { services } from "../../harness/route-services.testing.js";
import { createSyncSshRoute } from "../desktop-sync-ssh.js";
import { runDeviceCommand } from "../device-commands.js";
import { grantFiles } from "./file-access.js";

// WHO PAIRED A COMPUTER IS WHAT ITS ACCESS RESTS ON, as an API key's rests on whoever minted it
// (auth/tokens/control-token-minter.integration.test.ts): taken back or lowered, their computers, their pairings nobody
// spent and their open streams go with it, and nobody else's do. Driven through the slice's own roster and the real routes.

const OWNER = "ada@example.com";
const MAINTAINER = "max@example.com";
const COLLABORATOR = "cole@example.com";

const keyOf = (machine: string): string => `ssh-ed25519 AAAA${machine.replaceAll("-", "")} ${machine}`;

const sandbox = async (more: Parameters<typeof services>[0] = {}) => {
    const root = mkdtempSync(join(tmpdir(), "paired-by-"));
    stubEnv("HOME", join(root, "home"));
    const config = {
        ...testConfig,
        historyRoot: join(root, "history"),
        connectToken: "token",
        sandbox: { ...testConfig.sandbox, publicUrl: "https://work-abc.intentic.dev" },
    };
    const slice = createAuthSlice(config, join(root, "work"), pino({ level: "silent" }));
    await slice.members.add(MAINTAINER, { tier: "maintainer" });
    await slice.members.add(COLLABORATOR, { tier: "collaborator" });
    const emails: Record<string, string> = { "tok-owner": OWNER, "tok-max": MAINTAINER, "tok-cole": COLLABORATOR };
    let owner = OWNER;
    const authorizer = createAuthorizer({
        verify: async (bearer) => {
            const email = emails[bearer];
            if (email === undefined) {
                throw new Error("not a test bearer");
            }
            return { email };
        },
        owner: { read: async () => owner, write: async () => undefined },
        members: slice.members,
    });
    const svc = services({
        config,
        auth: { ...authorizer, connections: createAuthConnections() },
        members: slice.members,
        ownerEmail: async () => owner,
        scanPorts: async () => [],
        ...more,
    });
    const app = createApp(svc);
    const as = (bearer: string, method: string, path: string, body?: unknown) =>
        app.request(path, {
            method,
            headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
    const mint = async (bearer: string, mode: "sync" | "mirror" = "sync"): Promise<string> => {
        const minted = await as(bearer, "POST", `/system/sync/pair?mode=${mode}`);
        expect(minted.status).toBe(200);
        // SAFETY: a 200 from the pair route is always the pairing it minted, checked just above.
        return ((await minted.json()) as { token: string }).token;
    };
    const redeem = (pair: string, machine: string) =>
        app.request("/system/hosts/enroll", {
            method: "POST",
            headers: { "content-type": "application/json", "x-intentic-pair": pair },
            body: JSON.stringify({ key: keyOf(machine) }),
        });
    return {
        root,
        slice,
        svc,
        as,
        mint,
        redeem,
        handOver: (to: string) => void (owner = to),
        // A computer paired by whoever `bearer` signs in, and the sync token its agent was handed.
        pair: async (bearer: string, machine: string, mode: "sync" | "mirror" = "sync"): Promise<string> => {
            const enrolled = await redeem(await mint(bearer, mode), machine);
            expect(enrolled.status).toBe(200);
            // SAFETY: a 200 from the enroll route always carries the token, checked just above.
            return ((await enrolled.json()) as { token: string }).token;
        },
        polls: async (token: string): Promise<number> => (await app.request("/ports", { headers: { "x-intentic-sync": token } })).status,
        authorized: async () =>
            (await readFile(join(root, "home", ".ssh", "authorized_keys"), "utf8")).split("\n").flatMap((line) => line.split(" ").at(-1) || []),
        remove: async (email: string) => {
            const answer = await as("tok-owner", "DELETE", "/members", { email });
            expect(answer.status).toBe(200);
            return (await answer.json()) as { ended?: { computers?: string[]; unnamed?: string[] } };
        },
    };
};

test("removing a person takes back the computers they paired, and nobody else's", async () => {
    const { pair, polls, authorized, remove } = await sandbox();
    const [owners, cole, max] = [
        await pair("tok-owner", "ada-laptop", "mirror"),
        await pair("tok-cole", "cole-laptop"),
        await pair("tok-max", "max-laptop"),
    ];
    expect(await Promise.all([owners, cole, max].map(polls))).toEqual([200, 200, 200]);

    expect((await remove(MAINTAINER)).ended).toEqual({ computers: ["max-laptop"] });

    expect(await Promise.all([owners, cole, max].map(polls))).toEqual([200, 200, 401]);
    expect(await authorized()).toEqual(["ada-laptop", "cole-laptop"]);
});

test("a person who leaves takes their computers' access with them", async () => {
    const { as, pair, polls } = await sandbox();
    const token = await pair("tok-cole", "cole-laptop");
    expect((await as("tok-cole", "DELETE", "/members/self")).status).toBe(200);
    expect(await polls(token)).toBe(401);
});

test("lowering a person ends the file sync their access no longer allows, and leaves the ports it does", async () => {
    const { as, pair, polls, mint, redeem } = await sandbox();
    const [files, ports, unspent] = [
        await pair("tok-max", "max-desktop", "sync"),
        await pair("tok-max", "max-laptop", "mirror"),
        await mint("tok-max", "mirror"),
    ];

    const lowered = await as("tok-owner", "POST", "/members", { email: MAINTAINER, tier: "collaborator" });
    expect(lowered.status).toBe(200);
    expect(await lowered.json()).toMatchObject({ ended: { computers: ["max-desktop"] } });
    expect(await Promise.all([files, ports].map(polls))).toEqual([401, 200]);
    expect((await redeem(unspent, "max-phone")).status).toBe(200);

    const viewer = await as("tok-owner", "POST", "/members", { email: MAINTAINER, tier: "viewer" });
    expect(await viewer.json()).toMatchObject({ ended: { computers: ["max-laptop", "max-phone"] } });
    expect(await polls(ports)).toBe(401);
});

test("raising a person, or granting somebody new, takes back nothing", async () => {
    const { as, pair, polls, svc } = await sandbox();
    await grantFiles(svc, { key: keyOf("old-laptop"), mode: "mirror" }, {});
    const token = await pair("tok-cole", "cole-laptop");
    for (const [email, tier] of [
        [COLLABORATOR, "maintainer"],
        ["new@example.com", "viewer"],
    ] as const) {
        const answer = await as("tok-owner", "POST", "/members", { email, tier });
        expect(answer.status).toBe(200);
        expect(await answer.json()).not.toHaveProperty("ended");
    }
    expect(await polls(token)).toBe(200);
});

describe("a pairing whose person is gone", () => {
    it("is forgotten unspent, and in the window it stays open for the key that redeemed it", async () => {
        const { mint, redeem, remove, svc } = await sandbox();
        const [unspent, redeemed, others] = [await mint("tok-max"), await mint("tok-max", "mirror"), await mint("tok-cole")];
        expect((await redeem(redeemed, "max-laptop")).status).toBe(200);
        await remove(MAINTAINER);
        expect((await redeem(unspent, "max-desktop")).status).toBe(401);
        expect((await redeem(redeemed, "max-laptop")).status).toBe(401);
        expect((await redeem(others, "cole-laptop")).status).toBe(200);
        expect((await svc.hosts.records()).value.map(({ id }) => id)).toEqual(["files:cole-laptop"]);
    });

    // A row taken off the roster file by hand publishes nothing: the pairing and the enrollment are asked for their person
    // as they are used.
    it("opens nothing even where nothing said they went", async () => {
        const { slice, mint, redeem, pair, polls } = await sandbox();
        const [unspent, token] = [await mint("tok-max"), await pair("tok-max", "max-laptop", "mirror")];
        await slice.members.remove(MAINTAINER);
        expect((await redeem(unspent, "max-desktop")).status).toBe(401);
        // Refused as unavailable: an agent told "unauthorized" throws its pairing away, over what may be a slip of the hand.
        expect(await polls(token)).toBe(503);
        await slice.members.add(MAINTAINER, { tier: "maintainer" });
        expect(await polls(token)).toBe(200);
    });
});

describe("the owner's own computers", () => {
    it("stay whoever is removed, and whatever is said of the owner's own address", async () => {
        const { pair, polls, svc, remove } = await sandbox();
        const token = await pair("tok-owner", "ada-laptop");
        await remove(MAINTAINER);
        expect(await revokeHeld(svc, OWNER, "owner")).toEqual({});
        expect(await polls(token)).toBe(200);
    });

    it("go to nobody's keeping once the sandbox is another person's, unless they still run it", async () => {
        const { pair, polls, svc, handOver, slice } = await sandbox();
        const token = await pair("tok-owner", "ada-laptop");
        handOver(MAINTAINER);
        await slice.members.add(OWNER, { tier: "maintainer" });
        expect(await revokeHeld(svc, OWNER, "owner")).toEqual({});
        expect(await polls(token)).toBe(200);
        await slice.members.remove(OWNER);
        expect(await revokeHeld(svc, OWNER, "owner")).toEqual({ computers: ["ada-laptop"] });
        expect(await polls(token)).toBe(401);
    });

    // A roster this build cannot read lists nobody, which is no word that anybody went.
    it("and everybody else's outlive a roster that cannot be read", async () => {
        const { pair, polls, svc, root, slice } = await sandbox();
        const tokens = [await pair("tok-owner", "ada-laptop"), await pair("tok-cole", "cole-laptop")];
        const roster = join(root, "history", "identity", "members.json");
        const held = await readFile(roster, "utf8");
        writeFileSync(roster, "{ not json");
        await revokeHeld(svc, COLLABORATOR, "collaborator");
        expect(await Promise.all(tokens.map(polls))).toEqual([200, 503]);
        writeFileSync(roster, held);
        expect(await slice.members.list()).toHaveLength(2);
        expect(await Promise.all(tokens.map(polls))).toEqual([200, 200]);
    });
});

// Computers enrolled before the pairing kept who minted it, which no removal can tell apart: they stay, and whoever made
// the change is told which they are.
test("a computer nobody is named for goes on, and is named to whoever removes or lowers a person", async () => {
    const { svc, as, polls, remove } = await sandbox();
    const [files, ports] = [
        await grantFiles(svc, { key: keyOf("old-desktop"), mode: "sync" }, {}),
        await grantFiles(svc, { key: keyOf("old-laptop"), mode: "mirror" }, {}),
    ];
    const lowered = await as("tok-owner", "POST", "/members", { email: MAINTAINER, tier: "collaborator" });
    // A collaborator may still mirror ports, so only the file sync may be one they should have lost.
    expect(await lowered.json()).toMatchObject({ ended: { unnamed: ["old-desktop"] } });
    expect((await remove(COLLABORATOR)).ended).toEqual({ unnamed: ["old-laptop"] });
    expect((await remove(MAINTAINER)).ended).toEqual({ unnamed: ["old-laptop"] });
    expect(await Promise.all([files.token, ports.token].map(polls))).toEqual([200, 200]);
});

// The Devices page sets a connected computer up through its card, which anybody with Full access may press.
test("a press on a computer's card names whoever pressed it, and leaves one let in already to whoever it was named for", async () => {
    const lines: string[] = [];
    const hostHub = unstubbed<Services["hostHub"]>("hostHub", {
        connected: () => [],
        online: () => true,
        state: () => ({ online: true }),
        mcp: async (_id: string, message: unknown) => {
            // SAFETY: the one call a device command makes is `run_command`, whose arguments hold the line.
            lines.push((message as { params: { arguments: { command: string } } }).params.arguments.command);
            return { result: { content: [{ type: "text", text: "Exit code 0 (success)." }] } };
        },
    });
    // SAFETY: a device card is read here for its kind, id and platform alone.
    const cards = ["ada-pc", "old-pc", "max-pc", "new-pc"].map(
        (id) => ({ id, kind: "device", config: { platform: "linux" } }) as unknown as Capability,
    );
    const { svc, as, slice } = await sandbox({ hostHub, capabilities: memoryCapabilitiesStore(cards) });
    await slice.members.add("meg@example.com", { tier: "maintainer" });
    for (const [id, mintedBy] of [
        ["ada-pc", OWNER],
        ["old-pc", undefined],
        ["max-pc", MAINTAINER],
        ["new-pc", undefined],
    ] as const) {
        const files = id === "new-pc" ? {} : { files: { key: keyOf(id), mode: "mirror" as const, ...(mintedBy === undefined ? {} : { mintedBy }) } };
        await svc.hosts.enroll(svc.hosts.mintPairing(id).token, () => ({ machineId: `m-${id}-0123456789`, ...files }));
    }
    const press = async (id: string, by: string | undefined, mode: "sync" | "mirror" = "sync"): Promise<string | undefined> => {
        expect((await runDeviceCommand(svc, { id, command: "sync-install", mode, localDir: "/home/ada/work" }, by)).ok).toBe(true);
        const code = /\/([0-9A-HJKMNP-TV-Z]{8})\b/.exec(lines.at(-1) ?? "")?.[1] ?? "";
        const pair = svc.redeemCodes.redeem(code)?.pairToken ?? "";
        expect(svc.syncPairings.peek(pair)).toBe(mode);
        return svc.syncPairings.pairedFor(pair, keyOf(id))?.mintedBy;
    };
    expect(await press("new-pc", "Max@Example.com")).toBe(MAINTAINER);
    expect(await press("ada-pc", MAINTAINER)).toBe(OWNER);
    expect(await press("old-pc", MAINTAINER)).toBeUndefined();
    expect(await press("old-pc", OWNER)).toBe(OWNER);
    expect(await press("max-pc", "meg@example.com")).toBe(MAINTAINER);
    // Once its person holds no more than the ports, the files are whoever's gives them.
    expect((await as("tok-owner", "POST", "/members", { email: MAINTAINER, tier: "collaborator" })).status).toBe(200);
    expect(await press("max-pc", "meg@example.com", "mirror")).toBe(MAINTAINER);
    expect(await press("max-pc", "meg@example.com")).toBe("meg@example.com");
});

test("an open SSH stream is closed with the access it was let in on, and another computer's stays", async () => {
    const { svc, pair, remove } = await sandbox();
    // Stands in for the sandbox's sshd, which this suite never dials.
    const sshd = createTcpServer((socket) => void socket.on("error", () => undefined).write("SSH-2.0-test\r\n"));
    sshd.listen(0, "127.0.0.1");
    await once(sshd, "listening");
    const app = new Hono<AppEnv>().get("/system/sync/ssh", createSyncSshRoute(svc, (sshd.address() as AddressInfo).port));
    const sockets = new WebSocketServer({ noServer: true });
    const server = createAdaptorServer({ fetch: app.fetch, websocket: { server: sockets as unknown as WebSocketServerLike } });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const opened: WebSocket[] = [];
    const open = async (token: string): Promise<WebSocket> => {
        const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/system/sync/ssh`, {
            headers: { "x-intentic-sync": token },
        });
        opened.push(ws);
        await once(ws, "message");
        return ws;
    };
    try {
        const [max, cole] = [await open(await pair("tok-max", "max-laptop", "mirror")), await open(await pair("tok-cole", "cole-laptop"))];
        const closed = once(max, "close");
        await remove(MAINTAINER);
        const [code] = await withTimeout(closed, SETTLES.timeout, "the stream stayed open");
        expect(code).toBe(1008);
        expect(cole.readyState).toBe(WebSocket.OPEN);

        // The same computer enrolled again keeps the stream it had; one lowered to its ports alone does not keep a shell's.
        const desktop = await open(await pair("tok-owner", "ada-desktop", "sync"));
        await pair("tok-owner", "ada-desktop", "sync");
        await pair("tok-owner", "other-laptop", "mirror");
        expect(desktop.readyState).toBe(WebSocket.OPEN);
        const cut = once(desktop, "close");
        await pair("tok-owner", "ada-desktop", "mirror");
        await withTimeout(cut, SETTLES.timeout, "the shell stayed open");
        // A token that opens nothing any more, admitted a moment before it was taken back, is let go as it connects.
        const late = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/system/sync/ssh`, {
            headers: { "x-intentic-sync": "ist_gone" },
        });
        opened.push(late);
        await withTimeout(once(late, "close"), SETTLES.timeout, "the late stream stayed open");
    } finally {
        for (const ws of opened) {
            ws.terminate();
        }
        sockets.close();
        server.close();
        sshd.close();
    }
});
