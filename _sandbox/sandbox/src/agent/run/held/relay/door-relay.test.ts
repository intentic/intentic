import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { killIdentity, stillRuns } from "../../../../sessions/held-files.js";
import { DOOR_CLOSED, UNKNOWN_OUTCOME } from "../asked-again.js";
import { type DoorRelay, doorOrigin, startDoorRelay, throughRelay } from "./door-relay.js";
import { createDoorRelay, NETD_AWAY, NETD_CUT } from "./door-relay-server.js";

interface Heard {
    readonly path: string;
    readonly token: string | undefined;
    readonly body: string;
}
type Answers = (heard: Heard, answer: ServerResponse) => void;

const servers: Server[] = [];
const relays: DoorRelay[] = [];

const listening = async (server: Server, port = 0): Promise<number> => {
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
    return (server.address() as AddressInfo).port;
};

const daemonAt = (port: number, heard: Heard[], answers: Answers): Promise<number> =>
    listening(
        createServer((request, answer) => {
            let body = "";
            request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
            request.on("end", () => {
                const asked = { path: request.url ?? "", token: request.headers.authorization, body };
                heard.push(asked);
                answers(asked, answer);
            });
        }),
        port,
    );

const gone = async (): Promise<void> => {
    const server = servers.shift();
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
};

afterEach(async () => {
    while (servers.length > 0) {
        await gone();
    }
    for (const relay of relays.splice(0)) {
        killIdentity(relay);
    }
});

const says = (answer: ServerResponse, body: object, status = 200): void => {
    answer.writeHead(status, { "content-type": "application/json" });
    answer.end(JSON.stringify(body));
};
const text = (words: string) => ({ jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: words }] } });
const plain = (answer: ServerResponse, { status, says: words }: { readonly status: number; readonly says: string }): void => {
    answer.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
    answer.end(words);
};

const call = (tool: string) => JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: tool, arguments: {} } });

const TIMES = { patienceMs: 1_500, undecidedMs: 300, againMs: 20 };

/** The relay before a daemon at `port`, asked by an agent. */
const agentAt = async (port: number): Promise<(server: string, body: string) => Promise<{ readonly status: number; readonly body: string }>> => {
    const relay = await listening(createDoorRelay(`http://127.0.0.1:${String(port)}`, TIMES));
    return async (server, body) => {
        const response = await fetch(`http://127.0.0.1:${String(relay)}/mcp/${server}`, { method: "POST", headers: { authorization: "Bearer of-this-turn", "content-type": "application/json" }, body });
        return { status: response.status, body: await response.text() };
    };
};

// A port nobody listens on: a daemon that is not there yet.
const freePort = async (): Promise<number> => {
    const port = await listening(createServer());
    const server = servers.pop();
    await new Promise((resolve) => server?.close(resolve));
    return port;
};

const denied = JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "the owner's rule" } });
const resultOf = (body: string) => JSON.parse(body).result as { readonly isError?: boolean; readonly content: readonly [{ readonly type: string; readonly text: string }] };

describe("the door of a daemon that is there", () => {
    test("answers as it does, with the caller's own bearer", async () => {
        const heard: Heard[] = [];
        const ask = await agentAt(await daemonAt(0, heard, (_, answer) => says(answer, text("done"))));
        expect(await ask("deps", call("install"))).toEqual({ status: 200, body: JSON.stringify(text("done")) });
        expect(heard).toEqual([{ path: "/mcp/deps", token: "Bearer of-this-turn", body: call("install") }]);
    });

    test("a server the turn does not have is refused as the daemon refuses it", async () => {
        const ask = await agentAt(await daemonAt(0, [], (_, answer) => says(answer, { error: "not mounted" }, 403)));
        expect((await ask("deps", call("install"))).status).toBe(403);
    });
});

describe("while no daemon is there", () => {
    test("a call waits, and is made once there is one", async () => {
        const port = await freePort();
        const ask = await agentAt(port);
        const answered = ask("deps", call("install"));
        // allow(timing-hazards): a refused connection is an event nobody can await here; the test holds whichever comes first.
        await sleep(150);
        const heard: Heard[] = [];
        await daemonAt(port, heard, (_, answer) => says(answer, text("done")));
        expect(resultOf((await answered).body).content[0].text).toBe("done");
        expect(heard).toHaveLength(1);
    });

    // Where a server's answers are read by the privacy shield, its own proxy in the daemon is what the agent calls.
    test("so does one to the privacy shield's proxy, and nothing else is passed on", async () => {
        const port = await freePort();
        const relay = await listening(createDoorRelay(`http://127.0.0.1:${String(port)}`, TIMES));
        const asked = (path: string) => fetch(`http://127.0.0.1:${String(relay)}${path}`, { method: "POST", body: call("install") });
        const answered = asked("/privacy/mcp/a-session");
        // allow(timing-hazards): a refused connection is an event nobody can await here; the test holds whichever comes first.
        await sleep(150);
        const heard: Heard[] = [];
        await daemonAt(port, heard, (_, answer) => (heard.length === 1 ? says(answer, text("done")) : answer.destroy()));
        expect(resultOf(await (await answered).text()).content[0].text).toBe("done");
        expect(resultOf(await (await asked("/privacy/mcp/a-session")).text())).toEqual({ content: [{ type: "text", text: UNKNOWN_OUTCOME }], isError: true });
        expect((await asked("/privacy/policy")).status).toBe(404);
        expect(heard.map(({ path }) => path)).toEqual(["/privacy/mcp/a-session", "/privacy/mcp/a-session"]);
    });

    test("nothing is asked of a daemon that does not know the turn yet but whether it does now", async () => {
        const heard: Heard[] = [];
        const ask = await agentAt(await daemonAt(0, heard, (_, answer) => (heard.length < 4 ? says(answer, { error: "unauthorized" }, 401) : says(answer, text(denied)))));
        expect(resultOf((await ask("gate", call("pre_tool_use"))).body).content[0].text).toBe(denied);
        expect(heard).toHaveLength(4);
    });

    test("netd's word that it handed nothing on is no answer", async () => {
        const heard: Heard[] = [];
        const ask = await agentAt(await daemonAt(0, heard, (_, answer) => (heard.length < 3 ? plain(answer, NETD_AWAY) : says(answer, text("done")))));
        expect(resultOf((await ask("deps", call("install"))).body).content[0].text).toBe("done");
    });

    test("a gated call nobody comes to decide on does not run", async () => {
        const ask = await agentAt(await freePort());
        const [before, after] = await Promise.all([ask("gate", call("pre_tool_use")), ask("gate", call("post_tool_use"))]);
        expect(JSON.parse(resultOf(before.body).content[0].text)).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
        expect(resultOf(after.body)).toEqual({ content: [{ type: "text", text: "{}" }] });
    });

    test("any other call nobody comes for is an error, not a silence", async () => {
        const ask = await agentAt(await freePort());
        expect(resultOf((await ask("deps", call("install"))).body).isError).toBe(true);
    });
});

describe("a daemon that goes away with a call in hand", () => {
    const cutThenBack = async (server: string, body: string, how: Answers) => {
        const heard: Heard[] = [];
        const ask = await agentAt(await daemonAt(0, heard, (asked, answer) => (heard.length === 1 ? how(asked, answer) : says(answer, text(denied)))));
        return { answered: await ask(server, body), heard };
    };
    const hangUp: Answers = (_, answer) => answer.socket?.destroy();
    const halfSaid: Answers = (_, answer) => {
        answer.writeHead(200, { "content-type": "application/json", "content-length": 500 });
        answer.write("{");
        setTimeout(() => answer.socket?.destroy(), 20);
    };

    for (const [how, cut] of [
        ["hangs up", hangUp],
        ["stops half way through its answer", halfSaid],
        ["is said by netd not to have answered", (_: Heard, answer: ServerResponse) => plain(answer, NETD_CUT)],
        ["closes its door under the call as it stops", (_: Heard, answer: ServerResponse) => says(answer, { jsonrpc: "2.0", id: 7, error: { code: -32000, message: DOOR_CLOSED } })],
    ] as const) {
        test(`a call that may have run is not made again where it ${how}`, async () => {
            const { answered, heard } = await cutThenBack("deps", call("install"), cut);
            expect(resultOf(answered.body)).toEqual({ isError: true, content: [{ type: "text", text: UNKNOWN_OUTCOME }] });
            expect(heard).toHaveLength(1);
        });

        test(`the gate and a card are asked again where it ${how}`, async () => {
            for (const [server, tool] of [
                ["gate", "pre_tool_use"],
                ["ui", "ask"],
            ] as const) {
                const { answered, heard } = await cutThenBack(server, call(tool), cut);
                expect(resultOf(answered.body).content[0].text).toBe(denied);
                expect(heard).toHaveLength(2);
            }
        });
    }

    test("what is no call at all is said again", async () => {
        const { heard } = await cutThenBack("deps", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }), hangUp);
        expect(heard).toHaveLength(2);
    });

    test("an answer read as it comes ends with what became of the call", async () => {
        const ask = await agentAt(
            await daemonAt(0, [], (_, answer) => {
                answer.writeHead(200, { "content-type": "text/event-stream" });
                answer.write("id: 1\ndata: \n\n");
                setTimeout(() => answer.socket?.destroy(), 20);
            }),
        );
        const { body } = await ask("connected", call("deploy"));
        expect(body).toStartWith("id: 1\ndata: \n\n");
        expect(body).toContain(JSON.stringify(UNKNOWN_OUTCOME));
    });
});

describe("the gate of a daemon that is stopping", () => {
    for (const [answers, how] of [
        ["an error", (_: Heard, answer: ServerResponse) => says(answer, { jsonrpc: "2.0", id: 7, error: { code: -32000, message: "closed" } })],
        ["a failed tool", (_: Heard, answer: ServerResponse) => says(answer, { jsonrpc: "2.0", id: 7, result: { isError: true, content: [{ type: "text", text: "{}" }] } })],
        ["a refusal of its caller", (_: Heard, answer: ServerResponse) => says(answer, { error: "not mounted" }, 403)],
        ["a failure of its own", (_: Heard, answer: ServerResponse) => says(answer, { error: "boom" }, 500)],
    ] as const) {
        test(`${answers} is no decision: the next daemon makes it, and without one the call does not run`, async () => {
            const heard: Heard[] = [];
            const ask = await agentAt(await daemonAt(0, heard, (asked, answer) => (heard.length === 1 ? how(asked, answer) : says(answer, text("{}")))));
            expect(resultOf((await ask("gate", call("pre_tool_use"))).body).content[0].text).toBe("{}");

            const never = await agentAt(await daemonAt(0, [], how));
            expect(JSON.parse(resultOf((await never("gate", call("pre_tool_use"))).body).content[0].text)).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
        });
    }
});

test("the agent that hangs up takes its call with it", async () => {
    const [reached, left] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const daemon = await daemonAt(0, [], (_, answer) => {
        answer.on("close", () => left.resolve());
        reached.resolve();
    });
    const relay = await listening(createDoorRelay(`http://127.0.0.1:${String(daemon)}`, TIMES));
    const stop = new AbortController();
    const asked = fetch(`http://127.0.0.1:${String(relay)}/mcp/ui`, { method: "POST", body: call("ask"), signal: stop.signal }).catch(() => "gave up");
    await reached.promise;
    stop.abort();
    expect(await asked).toBe("gave up");
    await left.promise;
});

test("the words it knows netd by are netd's", () => {
    const netd = new URL("../../../../../../netd/crates/netd/src/", import.meta.url);
    const words = ["answer.blood", "proxy.blood"].map((name) => readFileSync(new URL(name, netd), "utf8")).join("\n");
    expect(words).toContain(NETD_AWAY.says);
    expect(words).toContain(NETD_CUT.says);
});

describe("a relay of an agent's own", () => {
    test("answers in a process of its own until it is ended", async () => {
        const port = await daemonAt(0, [], (_, answer) => says(answer, text("done")));
        const relay = await startDoorRelay(`http://127.0.0.1:${String(port)}`, "conversation", { class: "agentRuntime", spawnDepth: 0 });
        relays.push(relay);
        const response = await fetch(`${relay.origin}/mcp/deps`, { method: "POST", body: call("install") });
        expect(await response.json()).toEqual(text("done"));
        killIdentity(relay);
        await waitFor(() => expect(stillRuns(relay)).toBe(false), SETTLES);
    });

    test("stands in for the daemon's door and for nothing else", () => {
        const door = { name: "gate", url: "http://127.0.0.1:8787/mcp/gate", token: "t" };
        const elsewhere = { name: "docs", url: "https://docs.example.com/mcp/x" };
        expect(doorOrigin([elsewhere, door])).toBe("http://127.0.0.1:8787");
        expect(doorOrigin([elsewhere])).toBeUndefined();
        expect(throughRelay([elsewhere, door], "http://127.0.0.1:9")).toEqual([elsewhere, { ...door, url: "http://127.0.0.1:9/mcp/gate" }]);
    });
});
