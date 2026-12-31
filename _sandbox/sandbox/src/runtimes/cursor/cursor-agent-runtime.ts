import { pathToFileURL } from "node:url";
import type * as CursorSdk from "@cursor/sdk";
import type { Run, SDKAgent, SDKCustomTool, SDKCustomToolResult } from "@cursor/sdk";
import { errorMessage } from "@intentic/base/errors";
import { opt } from "../../opt.js";
import { lineOf, lineReader, ON_LINES } from "./cursor-lines.js";
import { CODED_ERRORS, type CallResult, type HostCall, type HostMessage, type RuntimeMessage, type WireId, type WireTool } from "./cursor-runtime-protocol.js";

// The Cursor SDK's own process for a turn that runs in a mount namespace. @cursor/sdk spawns its shell and edits files
// in whatever process loads it, and offers no seam to move either, so an isolated turn loads it HERE, in a process
// cursor-host.ts starts through nsenter: its cwd and every absolute /work path are the turn's worktree, as they are for
// the Claude CLI and the Codex app-server. The daemon keeps everything else (the custom tools, the hook gate, the
// frames), and this process only drives the SDK, over the IPC channel it was started with.
//
// argv[2] is the SDK entry the daemon resolved (the engine store or the pack); empty means this package's own
// dependency, a dev checkout. argv[3] is ON_LINES for a runtime that outlives the daemon (agent/run/held): the same messages
// on its pipes, which its holder keeps while no daemon is there, so a custom tool's call waits for the next one.

type Sdk = typeof CursorSdk;

const entry = process.argv[2];
const sdkReady: Promise<Sdk> = entry !== undefined && entry !== "" ? import(pathToFileURL(entry).href) : import("@cursor/sdk");

const onLines = process.argv[3] === ON_LINES;

// On lines the output is the wire's alone. Whatever else prints there, the SDK or a console call, goes with the errors: in
// between two messages it would be read as one.
const say = process.stdout.write.bind(process.stdout);
if (onLines) {
    // SAFETY: the same method of another stream, taking the same arguments.
    process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
}

const post = (message: RuntimeMessage): void => {
    if (onLines) {
        say(`${lineOf(message)}\n`);
        return;
    }
    // The channel is gone only when the daemon is, and the disconnect handler below ends this process then.
    if (process.connected) {
        process.send?.(message);
    }
};

// A custom tool as the SDK sees it here: same description and schema, executed by the daemon, which answers with a
// tool-reply carrying the same call number.
const toolCalls = new Map<WireId, { readonly resolve: (value: SDKCustomToolResult) => void; readonly reject: (error: Error) => void }>();
let nextToolCall = 0;
const remoteTool = ({ name, ...advertised }: WireTool): SDKCustomTool => ({
    ...advertised,
    execute: (args, context) =>
        new Promise<SDKCustomToolResult>((resolve, reject) => {
            const call = nextToolCall++;
            toolCalls.set(call, { resolve, reject });
            post({ kind: "tool", call, name, args, ...opt("toolCallId", context.toolCallId) });
        }),
});

let agent: SDKAgent | undefined;
const runs = new Map<number, Run>();

const live = (): SDKAgent => {
    if (agent === undefined) {
        throw new Error("The Cursor runtime was sent a call before its agent was opened.");
    }
    return agent;
};

const runOf = (run: number): Run => {
    const handle = runs.get(run);
    if (handle === undefined) {
        throw new Error(`The Cursor runtime has no run ${String(run)}.`);
    }
    return handle;
};

const handle = async (call: HostCall): Promise<CallResult> => {
    switch (call.method) {
        case "open": {
            const sdk = await sdkReady;
            const customTools = Object.fromEntries(call.tools.map((tool) => [tool.name, remoteTool(tool)]));
            const options = { ...call.options, local: { ...call.options.local, customTools } };
            agent = call.resume !== undefined ? await sdk.Agent.resume(call.resume, options) : await sdk.Agent.create(options);
            return { agentId: agent.agentId };
        }
        case "send": {
            const run: Run = await live().send(call.prompt, {
                ...call.options,
                onDelta: ({ update }) => post({ kind: "delta", run: call.run, update }),
            });
            runs.set(call.run, run);
            return { steerable: run.steer !== undefined };
        }
        case "wait": {
            const result = await runOf(call.run).wait();
            return {
                status: result.status,
                ...opt("error", result.error === undefined ? undefined : { message: result.error.message, ...opt("code", result.error.code) }),
            };
        }
        case "cancel":
            await runOf(call.run).cancel();
            return null;
        case "steer": {
            const outcome = await runOf(call.run).steer?.(call.text);
            // `queued` crosses without its `run`, a live handle that does not serialise.
            return outcome === undefined || outcome === "complete_delivered" || outcome === "revert_to_followup" ? (outcome ?? null) : { outcome: "queued" };
        }
        case "close":
            agent?.close();
            agent = undefined;
            return null;
    }
};

// One call answered: its result, or the error as its message and the SDK class the daemon rebuilds it as.
const answer = async (seq: WireId, call: HostCall): Promise<void> => {
    try {
        post({ kind: "reply", seq, ok: true, value: await handle(call) });
    } catch (error) {
        // an SDK that failed to load has no classes to match, and its failure already went back as the open call's own error.
        const sdk = await sdkReady.catch(() => undefined);
        const coded = sdk === undefined ? undefined : CODED_ERRORS.find((name) => error instanceof sdk[name]);
        post({ kind: "reply", seq, ok: false, error: { message: errorMessage(error), ...opt("coded", coded) } });
    }
};

const heard = (message: HostMessage): void => {
    if (message.kind === "tool-reply") {
        const waiter = toolCalls.get(message.call);
        toolCalls.delete(message.call);
        if (message.ok) {
            waiter?.resolve(message.value);
        } else {
            waiter?.reject(new Error(message.message));
        }
        return;
    }
    void answer(message.seq, message.call);
};

// The daemon closed the channel (the turn ended) or died. The SDK may still be settling its local store, so the loop is
// let drain on its own, and cut off only if something it holds would keep it alive past the grace.
const EXIT_GRACE_MS = 3_000;
const leave = (): void => {
    setTimeout(() => process.exit(0), EXIT_GRACE_MS).unref();
};

if (onLines) {
    process.stdin.on("data", lineReader<HostMessage>(({ message }) => heard(message)));
    // The holder ends the input as the daemon does at the end of the turn, and when it goes itself.
    process.stdin.on("end", leave);
    // A holder that went took the reader of the output with it, which the end of the input says too.
    process.stdout.on("error", leave);
} else {
    process.on("message", heard);
    process.on("disconnect", leave);
}

// The SDK ran inside the daemon before this process existed, where a stray rejection was logged rather than fatal; a
// turn here keeps that, so one stray promise does not end the run it came from.
process.on("unhandledRejection", console.error.bind(console, "cursor runtime: unhandled rejection:"));
