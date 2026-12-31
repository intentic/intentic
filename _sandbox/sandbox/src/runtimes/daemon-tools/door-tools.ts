import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentTurn, RoutedAgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { type ArmPlan, armPlan, type TurnArmPlan, type TurnContext, type TurnRefusal } from "../../agent/providers/adapter.js";
import type { AgentRequest, TurnCredential } from "../../agent/providers/agent-request.js";
import { turnSecretAccess } from "../../agent/run/harness/harness-servers.js";
import { devicesNoteOf, REACH_SERVER } from "../../agent/run/harness/devices-on-demand.js";
import { releasingMounts } from "../../agent/tools/turn-mounts.js";
import { turnToolsOf, type TurnToolsDeps } from "../../agent/tools/turn-tools.js";
import { browserFields } from "../../browser/tools/browser-fields.js";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";
import { turnRole } from "../../roles/roles.js";
import { withAttachments } from "../../sessions/vocabulary/attachment-note.js";
import { type DaemonServersDeps, daemonServersFor } from "./daemon-servers.js";
import { doorReachOf } from "./door-reach.js";

// The daemon's half of a turn on every runtime that reaches MCP over HTTP. An adapter states its arm: the credential and
// model on the turn's request, the account they are, the loop that spends them, and what its MCP client needs of the
// mounts. The rest goes on here, once, after the arm agreed to serve, so a refusal leaves nothing leased: the turn's
// servers at the daemon's door (turnToolsOf), the daemon's own beside them on the same lease (daemon-servers.ts), the relay
// the loop attaches its stream, watchdog and gate to, one secret seam for the typist and the loop's own shell, the turn's
// steering and its attached files. The lease goes with the loop, or at once when anything here fails.

export type DoorToolsDeps = TurnToolsDeps & DaemonServersDeps & Pick<Services, "sandboxSettings"> & Partial<Pick<Services, "hostReach">>;

// What a runtime's MCP client needs of the turn's mounts, each absent where it needs nothing.
export interface DoorMounts {
    // The runtime keeps its session's MCP config across turns, so its turns share the conversation's bearer. A server a later
    // turn adds (a role change) is not seen until a new session opens.
    readonly warmSession?: boolean;
    // The policy gate's server (policy-gate-server.ts), for a runtime whose own hooks call it; one that asks the daemon over
    // its own permission channel, or through a hook socket, gains nothing from three more tools.
    readonly gate?: boolean;
    // Defer rarely used heavy servers (`devices`, `camera`, `audio`, `desktop`, `images`, `onDemand` extensions) behind a
    // compact `reach` MCP server (door-reach.ts), saving ~25-40k prompt tokens/turn on OpenCode, Codex and Pi.
    readonly onDemand?: boolean;
    // The longest its MCP client waits on one call, where nothing can tell it longer: the daemon's own servers that need more
    // are handed to its loop to serve itself (TurnTools.inProcess), and a peer's call is cut to fit.
    readonly clientCeilingMs?: number;
    // The age at which its MCP client drops an HTTP exchange, whatever is said on it, where it picks the stream up again by
    // `Last-Event-ID`: a longer call goes over several exchanges (agent/tools/answering/resumable-calls.ts), at no cost to the call.
    readonly exchangeLimitMs?: number;
}

/** What an adapter decides for one turn it agrees to serve. */
export interface DoorArm<C extends TurnCredential> {
    readonly ok: true;
    readonly loop: (request: AgentRequest<C>) => AsyncGenerator<AgentEvent>;
    readonly request: AgentRequest<C>;
    // The account that serves, stamped on the turn's usage and refusal frames.
    readonly account?: string | undefined;
    readonly mounts?: DoorMounts;
    readonly unheld?: ArmPlan["unheld"];
}

// The mounted half of a turn's request, and the lease under it.
const doorToolsOf = async (
    services: DoorToolsDeps,
    input: AgentTurn,
    context: TurnContext,
    granted: readonly Capability[],
    { request, mounts = {} }: Pick<DoorArm<TurnCredential>, "request" | "mounts">,
): Promise<Pick<AgentRequest, "tools" | "hooks"> & { readonly release: () => void }> => {
    // Resolved by planTurn; without one the turn is the open, attended default.
    const role = context.role ?? turnRole({ roles: [], actsAs: undefined, unattended: false });
    // Read before the lease opens, so a settings read that throws leaves nothing leased.
    const settings = context.settings ?? (await services.sandboxSettings.get());
    const mounted = await turnToolsOf(services, granted, {
        conversationId: input.conversationId,
        anonymousBrowser: role.powers.browser,
        shell: role.powers.shell,
        extensions: role.powers.extensions,
        ...opt("warmSession", mounts.warmSession),
        ...opt("clientCeilingMs", mounts.clientCeilingMs),
        ...opt("exchangeLimitMs", mounts.exchangeLimitMs),
    });
    try {
        const secrets = context.base.tools.secrets ?? turnSecretAccess(services, input, context.base.signal);
        const withSecrets: TurnContext = { ...context, base: { ...context.base, tools: { ...context.base.tools, secrets } } };
        const daemon = daemonServersFor(services, { input, context: withSecrets, role, granted, settings, mounted, ...mounts });
        const allRemote = [...mounted.tools, ...daemon.tools];
        const daemonSealed = new Set(daemon.tools.map((tool) => tool.name));
        const reached =
            mounts.onDemand === true
                ? await doorReachOf({
                      tools: allRemote,
                      daemonSealed,
                      lease: mounted.lease,
                      relay: daemon.relay,
                      note: {
                          path: devicesNoteOf(services.config.historyRoot, input.conversationId),
                          resumed: request.spec.sessionId !== undefined,
                      },
                      ...(services.hostReach === undefined ? {} : { hostReach: () => services.hostReach!(granted) }),
                  })
                : { tools: allRemote, reachLoaders: [] };
        const remote = reached.tools;
        const sealedAtDoor = [...daemonSealed, ...(reached.reachLoaders.length > 0 ? [REACH_SERVER] : [])];
        return {
            tools: {
                ...request.tools,
                ...opt("remote", remote.length > 0 ? remote : undefined),
                ...opt("inProcess", daemon.inProcess.length > 0 ? daemon.inProcess : undefined),
                sealedAtDoor,
                ...opt("reachLoaders", reached.reachLoaders.length > 0 ? reached.reachLoaders : undefined),
                ...browserFields(services.workspace.root, mounted),
                secrets,
                diagnostics: daemon.diagnostics,
            },
            hooks: { ...request.hooks, ...daemon.hooks },
            release: mounted.release,
        };
    } catch (error) {
        mounted.release();
        throw error;
    }
};

/**
 * An adapter's `preflight` from its arm. A sealed request reads nothing past its prompt and the files it was handed, so
 * nothing is mounted for one: the arm's own half is all it runs on.
 */
export const doorServed =
    <D extends DoorToolsDeps, C extends TurnCredential, I extends AgentTurn = RoutedAgentTurn>(
        arm: (services: D, input: I, context: TurnContext, granted: readonly Capability[]) => Promise<DoorArm<C> | TurnRefusal>,
    ) =>
    async (services: D, input: I, context: TurnContext, granted: readonly Capability[]): Promise<TurnArmPlan> => {
        const armed = await arm(services, input, context, granted);
        if (!armed.ok) {
            return armed;
        }
        const request = withAttachments(armed.request, context.attachmentPaths);
        if (context.base.policy.sealed === true) {
            return armPlan(armed.loop, request, armed.account);
        }
        const { tools, hooks, release } = await doorToolsOf(services, input, context, granted, armed);
        const spec = { ...request.spec, ...opt("steering", context.steering) };
        return { ...armPlan(releasingMounts(armed.loop, { release }), { ...request, spec, tools, hooks }, armed.account), release, ...opt("unheld", armed.unheld) };
    };
