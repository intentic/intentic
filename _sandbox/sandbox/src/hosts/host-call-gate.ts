import { sandboxSlugOf } from "@intentic/sandbox-run";
import { canonicalJson } from "@intentic/sandbox-contract/s2s";
import { programInCall } from "@intentic/sandbox-contract/policy/devices/device-tools";
import { z } from "zod";
import type { Services } from "../composition.js";
import type { PeerCallGate } from "../peers/peer-routes.js";
import { judgeHostCommand } from "./host-command-guard.js";
import type { HostGuardDeps } from "./host-guard-deps.js";
import { type DeviceToolCall, DeviceToolCallSchema, judgeHostRestart, restartInCall, restartInProgram } from "./host-restart-guard.js";
import type { RpcMessage } from "../agent/tools/turn-mounts.js";
import { opt } from "../opt.js";
import { type AdminAsk, type RunCall, RunCallSchema, withAdminGrant } from "./admin/host-admin-ask.js";

// THE OWNER'S POLICY ON EVERY CALL HEADED FOR THEIR COMPUTER. The bridge is the last thing to see a call while someone can
// still be asked, so two questions are put here, in this order, to the one call: does it restart the sandbox every other
// agent runs in (host-restart-guard.ts), and does it carry a program the safety policy has a view on
// (host-command-guard.ts). Which tools carry a program is the contract's one table; a restart is the device's own tool or
// the same restart spelled as a command, whichever tool carries it. A refusal is returned as a tool result the model
// reads; the machine's own scopes remain the floor under both. (2026-11-23) A run_command with `admin: true` that the
// owner approved (or the conversation's auto-approve mark did) goes on with the sandbox's signed grant for exactly its
// command added, which the computer's service runs it on (admin/host-admin-ask.ts).

/** The two judges, so the order they are asked in can be tested without a card for each. */
export interface HostJudges {
    readonly restart: typeof judgeHostRestart;
    readonly command: typeof judgeHostCommand;
}

const JUDGES: HostJudges = { restart: judgeHostRestart, command: judgeHostCommand };

// run_command's `admin: true`, with the agent's reason for the card; undefined for any other call.
const adminOf = (toolCall: DeviceToolCall): AdminAsk | undefined => {
    const args = toolCall.params.arguments;
    return toolCall.params.name === "run_command" && args?.admin === true ? { why: args.why } : undefined;
};

// An approved administrator run goes with the sandbox's signed grant for exactly its command, which is what the
// computer's service runs it on (admin/host-admin-ask.ts): signed here, after the owner's yes, and never before it. Any other
// call goes as it came.
const granted = async (services: Services, call: RunCall | undefined, admin: AdminAsk | undefined): Promise<{ readonly forward: RpcMessage } | undefined> =>
    admin === undefined || call === undefined ? undefined : { forward: await withAdminGrant(services, call) };

// A tools/call the device runs: its MCP server answers every one that carries an id, null included, and ignores one that
// carries none (peer-mcp-server.ts). (2026-11-24) Only those can be refused, and every one of them must be judged: a call
// this gate could not read was once forwarded unjudged, so `slug: 0` beside a command skipped the judge, the card and the
// restart guard together.
const runsOnDevice = (payload: unknown): boolean =>
    typeof payload === "object" && payload !== null && !Array.isArray(payload) && "id" in payload && payload.id !== undefined && "method" in payload && payload.method === "tools/call";

// What the agent's case (`why`) and the sandbox's own signed yes (`grant`) add to a call: neither changes what it runs.
const NOT_RUN = new Set(["why", "grant"]);
const SentArgumentsSchema = z.record(z.string(), z.json());
type SentArguments = z.infer<typeof SentArgumentsSchema>;
const RawArgumentsSchema = z.looseObject({ params: z.looseObject({ arguments: SentArgumentsSchema.optional() }) });

/**
 * The call as the device would run it: its tool and every argument as the agent sent it, but `why` and `grant`, in one
 * spelling (keys sorted). The owner's yes on a card or a queued need is kept under it, so `rm -rf build` approved in one
 * working directory, WSL distro, phone or window is not spent on the same words aimed somewhere else. Pure.
 */
export const exactCall = (tool: string, sent: SentArguments | undefined): string => {
    const args = Object.fromEntries(Object.entries(sent ?? {}).filter(([key]) => !NOT_RUN.has(key)));
    try {
        return canonicalJson([tool, args]);
    } catch {
        // A value JSON cannot carry exactly (none arrives over JSON-RPC): its plain spelling still names this call alone.
        return JSON.stringify([tool, args]);
    }
};

const UNREADABLE =
    "Refused: this call could not be read (a field is missing or of a type no device tool takes), so it was not judged and nothing ran. " +
    "Make it again with the arguments the tool's schema names, each of the type it gives.";

export const hostCallGate =
    (services: Services, guards: HostGuardDeps, judges: HostJudges = JUDGES): PeerCallGate =>
    async (payload, call) => {
        // A notification, or any message other than a tools/call, runs nothing on the device and has nowhere to send a
        // refusal: forwarded. A tools/call with an id that does not parse is refused, never forwarded unjudged.
        const parsed = DeviceToolCallSchema.safeParse(payload);
        if (!parsed.success) {
            return runsOnDevice(payload) ? { refusal: UNREADABLE } : undefined;
        }
        const toolCall = parsed.data;
        // Text typed, pasted or set into a field is a program too: typing into a terminal IS running a command.
        const program = programInCall(toolCall.params.name, toolCall.params.arguments ?? {});
        // The slug is the one docker knows this container by (self-host.ts's ownSlug, not imported: it imports host-peer).
        const container = services.config.sandbox.name;
        const slug = sandboxSlugOf(container);
        const own = container === undefined || slug === undefined ? undefined : { slug, container };
        const restart = restartInCall(toolCall, slug) ?? (program === undefined ? undefined : restartInProgram(program, own));
        if (restart !== undefined) {
            const held = await judges.restart(services, guards, { machine: call.id, call: restart, conversationId: call.conversationId });
            if (held !== undefined) {
                return held;
            }
        }
        // The restart's yes is not a yes to the rest of the command: `ic sandbox restart work; rm -rf ~` is still judged.
        if (program === undefined) {
            return undefined;
        }
        const admin = adminOf(toolCall);
        const judged = await judges.command(services, guards, {
            machine: call.id,
            command: program.commandLine,
            kind: program.kind,
            conversationId: call.conversationId,
            ...opt("admin", admin),
            ...opt("cwd", program.cwd),
            ...opt("in", program.in),
            // As sent, not as read above: a field the reading drops still changes what the device runs.
            exact: exactCall(toolCall.params.name, RawArgumentsSchema.safeParse(payload).data?.params.arguments),
        });
        return judged ?? (await granted(services, RunCallSchema.safeParse(payload).data, admin));
    };
