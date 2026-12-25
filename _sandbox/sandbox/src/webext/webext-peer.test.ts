import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { unstubbed } from "@intentic/testing";
import type { RpcMessage } from "../agent/tools/turn-mounts.js";
import type { Services } from "../composition.js";
import { createPeerHub } from "../peers/peer-hub.js";
import { memoryPeerTools } from "../peers/peer-tool-memory.js";
import { sealAnswer } from "../peers/seal-answer.js";
import { ownBrowserReach, type WebExtHub, webextPeerRoutes, withoutDaemonTools } from "./webext-peer.js";

/* THE SEAL. */

const seal = sealAnswer("webext", "browser");

const text = (tool: string, said: string): string => {
    const sealed = seal("my-chrome", tool, { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: said }], isError: false } }) as {
        result: { content: { text: string }[] };
    };
    return sealed.result.content[0]?.text ?? "";
};

// Fail-closed: the extension's own voice is a short list, and everything else is outside content. A tab's title is
// whatever a page says it is, so `tabs` is not on that list however much it looks like the extension talking.
test("only the extension's own account of itself is not sealed; a page, the tab list and an unknown tool are", () => {
    expect(text("describe", "Chrome 141 on Windows")).toBe("Chrome 141 on Windows");
    for (const tool of ["read", "tabs", "some_new_tool_from_a_future_release"]) {
        expect(text(tool, "whatever it says"), tool).toStartWith(`<untrusted-content source="browser:my-chrome"`);
    }
});

/* WHAT A TURN MAY BE TOLD ABOUT A BROWSER: only one whose bridge would list tools is called connected. */

const card = (id: string): Capability => ({ id, kind: "webext", config: { platform: "chrome" } }) as unknown as Capability;
const hubWith = (remembered: Record<string, unknown>): WebExtHub => {
    const memory = memoryPeerTools();
    for (const [id, tools] of Object.entries(remembered)) {
        memory.set(`webext:${id}`, tools);
    }
    return createPeerHub(
        { domain: "webext", heartbeatMs: 20_000, callTimeoutMs: 60_000, offline: (id) => `"${id}" is away` },
        { warn: () => undefined },
        memory,
    );
};

test("an asleep browser is named by the tools it is remembered to have; one with none is unlisted", async () => {
    const webextHub = hubWith({ asleep: { tools: [{ name: "describe", inputSchema: { type: "object" } }] }, empty: { tools: [] } });
    expect(await ownBrowserReach({ webextHub }, ["asleep", "empty", "new"].map(card))).toEqual({ browsers: [{ id: "asleep" }], unlisted: ["empty", "new"] });
    expect(await ownBrowserReach({ webextHub }, [])).toBeUndefined();
});

/* WHAT THE AGENT'S OWN MOUNT OF A BROWSER OFFERS: everything the browser serves but `type_ticket`, which takes a ticket
   only the daemon mints (secret-tickets.ts) and is called by the daemon alone. */

const TOOLS = [
    { name: "describe", inputSchema: { type: "object" } },
    { name: "type_ticket", inputSchema: { type: "object", properties: { ticket: { type: "string" } } } },
    { name: "fill", inputSchema: { type: "object" } },
];
const turn = { name: "chrome", conversationId: "c1", signal: new AbortController().signal };

// The browser's mount as a turn reaches it, over an asleep browser whose tool table was remembered from its last connect.
const mountOfAsleepBrowser = () => {
    const hub = hubWith({ chrome: { tools: TOOLS } });
    const services = unstubbed<Services>("services", {
        webexts: unstubbed<Services["webexts"]>("webexts", { enrolled: async () => true }),
        webextHub: hub,
        logger: unstubbed<Services["logger"]>("logger", {}),
    });
    return webextPeerRoutes(services).mcp;
};

test("an agent listing a browser's tools is not shown the one only the daemon calls", async () => {
    const listed = await mountOfAsleepBrowser()({ id: "chrome" }, { jsonrpc: "2.0", id: 1, method: "tools/list" }, turn);
    expect(listed).toEqual({ jsonrpc: "2.0", id: 1, result: { tools: [TOOLS[0], TOOLS[2]] } });
});

test("an agent calling it is answered as for a tool the browser does not have, and the browser never hears of it", async () => {
    const reached: RpcMessage[] = [];
    const mount = withoutDaemonTools(async (_target, message) => {
        reached.push(message);
        return { jsonrpc: "2.0", id: message.id ?? null, result: { content: [{ type: "text", text: "done" }], isError: false } };
    });
    const called = await mount({ id: "chrome" }, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "type_ticket", arguments: { ticket: "guessed" } } }, turn);
    expect(called).toEqual({ jsonrpc: "2.0", id: 3, result: { content: [{ type: "text", text: `This browser has no tool called "type_ticket".` }], isError: true } });
    expect(reached).toEqual([]);
    const fill: RpcMessage = { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "fill", arguments: { ref: "e1", text: "hi" } } };
    expect(await mount({ id: "chrome" }, fill, turn)).toEqual({ jsonrpc: "2.0", id: 5, result: { content: [{ type: "text", text: "done" }], isError: false } });
    expect(reached).toEqual([fill]);
});
