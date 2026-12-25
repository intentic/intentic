import { waitFor } from "@intentic/testing/bun";
import { z } from "zod";
import type { RpcMessage } from "../../agent/tools/turn-mounts.js";
import { sdk } from "../../engines/claude-sdk.js";
import { sdkServerDoor } from "./sdk-door.js";

// A real SDK server built for the Claude Code loop, served as the door's in-process server to any other runtime.

const call = (id: string | number, name: string, args: Record<string, string> = {}): RpcMessage => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
const said = (text: string) => ({ result: { content: [{ type: "text", text }] } });

// A server that echoes, and one tool that parks until its caller's signal ends; `parked` is that signal once it runs.
// The handler's second argument is the MCP SDK's: its signal is what a cancellation ends.
const ExtraSchema = z.object({ signal: z.instanceof(AbortSignal) });
const probe = () => {
    const seen: { parked?: AbortSignal } = {};
    const door = sdkServerDoor(
        sdk().createSdkMcpServer({
            name: "probe",
            tools: [
                sdk().tool("echo", "Echo", { word: z.string() }, async ({ word }) => ({ content: [{ type: "text", text: word }] })),
                sdk().tool("park", "Park", {}, async (_args, extra) => {
                    const { signal } = ExtraSchema.parse(extra);
                    seen.parked = signal;
                    await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
                    return { content: [{ type: "text", text: "late" }] };
                }),
            ],
        }),
    );
    return { door, seen, parked: () => waitFor(() => expect(seen.parked).not.toBeUndefined()) };
};

test("the handshake is answered, a notification is not, and two clients' colliding ids each get their own answer", async () => {
    const { door } = probe();
    const params = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "codex", version: "1" } };
    expect(await door.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params })).toMatchObject({ id: 1, result: { serverInfo: { name: "probe" } } });
    expect(await door.handle({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeUndefined();
    const answers = await Promise.all([door.handle(call(1, "echo", { word: "one" })), door.handle(call(1, "echo", { word: "two" }))]);
    expect(answers).toMatchObject([{ id: 1, ...said("one") }, { id: 1, ...said("two") }]);
    door.close();
});

test("a closed door answers the call it holds, and every later one, with an error", async () => {
    const { door, parked } = probe();
    const waiting = door.handle(call("p", "park"));
    await parked();
    door.close();
    expect(await waiting).toMatchObject({ id: "p", error: { code: -32000 } });
    expect(await door.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" })).toMatchObject({ id: 2, error: { code: -32000 } });
});

test("a client that hangs up gets its call abandoned, and the server is told", async () => {
    const { door, seen, parked } = probe();
    const hangUp = new AbortController();
    const answer = door.handle(call(3, "park"), hangUp.signal);
    await parked();
    hangUp.abort();
    expect(await answer).toMatchObject({ id: 3, error: { code: -32000 } });
    await waitFor(() => expect(seen.parked?.aborted).toBe(true));
    door.close();
});
