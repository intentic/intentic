import { access, constants } from "node:fs/promises";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { agentSessionName } from "@intentic/sandbox-contract/session-names";
import type { ParkedRequest } from "@intentic/sandbox-contract/events/requests";
import type { Services } from "../../../composition.js";
import type { ParkedCards } from "../../../conversations/actor/parked-cards.js";
import { adoptMountAnchor, daemonMountNs, lastingMountNs, type TurnPlacement } from "../../../conversations/worktrees/isolation.js";
import type { RefSnapshot } from "../../../conversations/worktrees/stray-work.js";
import { opt } from "../../../opt.js";
import { tokenDigest } from "../../../privacy/gateway/current-credential.js";
import { rebuilt } from "../../../seams/rebuilt-parts.js";
import type { RoutedTurn } from "../../../seams/turn-starter.js";
import { adoptProof, proofDigest } from "../../../seams/workload-stamp.js";
import { type HeldRecord, identityOf } from "../../../sessions/held-files.js";
import type { AgentRequest, TurnTools } from "../../providers/agent-request.js";
import { digestOf } from "../../tools/turn-mounts.js";
import type { Held, Takeover } from "./held.js";
import type { HeldEngine, HeldSessions } from "./held-engine.js";
import { HeldRun } from "./held-run.js";
import { holderBinary } from "./holder-client.js";
import { doorOrigin, startDoorRelay, throughRelay } from "./relay/door-relay.js";

// Which turns have their agent held (held-run.ts), and what a turn whose agent an earlier daemon started is given in place
// of what its own opening would have made.

/** The runtime a record without one is of: Claude Code's were the first to be held. */
const FIRST_RUNTIME: AgentCapabilities["runtime"] = "claude-code";

/** How the agents of a runtime are held, where they are. */
export const heldEngineOf = ({ adapters }: Pick<Services, "adapters">, runtime: string = FIRST_RUNTIME): HeldEngine | undefined =>
    runtime === FIRST_RUNTIME || rebuilt("held-engines") ? adapters.all.find((adapter) => adapter.runtime === runtime)?.held : undefined;

/** What holds the turns of a runtime by their sessions, where that is how they are held. */
export const heldSessionsOf = (services: Pick<Services, "adapters">, runtime: string | undefined): HeldSessions | undefined =>
    rebuilt("held-engines") ? heldEngineOf(services, runtime)?.sessions : undefined;

/** The tmux session the commands of an agent of `runtime` run in. */
export const heldTerminalOf = (services: Pick<Services, "adapters">, runtime: string | undefined, sessionId: string | undefined): string | undefined =>
    sessionId === undefined ? undefined : agentSessionName(heldEngineOf(services, runtime)?.terminalKey?.(sessionId) ?? sessionId);

// The bearer of this turn's own servers: every one of them is reached with the same (tools/turn-mounts.ts).
const mountsToken = ({ tools }: Pick<AgentRequest, "tools">): string | undefined => tools.remote?.find((tool) => tool.token !== undefined && tool.token !== "")?.token;

const tokensOf = (request: AgentRequest, conversationId: string): HeldRecord["tokens"] => {
    const mounts = mountsToken(request);
    return {
        ...opt("oauth", request.credential.kind === "claude-oauth" ? tokenDigest(request.credential.token) : undefined),
        ...opt("mounts", mounts === undefined ? undefined : digestOf(mounts)),
        proof: proofDigest(conversationId),
    };
};

// Said once for the daemon's life: an image without the holder holds nothing until the next one.
let missingSaid = false;
const holderInstalled = async (logger: Services["logger"]): Promise<boolean> => {
    try {
        await access(holderBinary(), constants.X_OK);
        return true;
    } catch (error) {
        if (!missingSaid) {
            missingSaid = true;
            logger.warn({ err: error, path: holderBinary() }, "held agents: this image has no holder, so agents run under the daemon as before and end with it");
        }
        return false;
    }
};

// A plain namespace of the turn's own, or none: a jail, a fence and an agent domain are built by this daemon around the
// agent, and hold doors and mounts of its that a later one could not take up.
const plainlyPlaced = (isolation: TurnPlacement | undefined): boolean =>
    isolation === undefined || (isolation.access === undefined && isolation.plan.fence === undefined && isolation.anchor?.sandbox === undefined && isolation.anchor?.domain === undefined);

// What the turn's agent reaches the door through where its own calls would not wait for a daemon (relay/door-relay-server.ts):
// the one it has, for an agent taken over. Undefined where it should have one and none starts, which leaves the agent
// under the daemon.
const relayFor = async (logger: Services["logger"], holds: HeldEngine, held: HeldRun, { tools, spec }: AgentRequest, conversationId: string): Promise<{ readonly relay?: HeldRecord["relay"] } | undefined> => {
    if (held.takeover !== undefined) {
        return opt("relay", held.takeover.record.relay);
    }
    const door = holds.relays === true ? doorOrigin(tools.remote ?? []) : undefined;
    if (door === undefined) {
        return {};
    }
    try {
        return { relay: await startDoorRelay(door, conversationId, { class: "agentRuntime", spawnDepth: spec.spawnDepth ?? 0 }) };
    } catch (error) {
        logger.warn({ err: error, conversationId }, "held agents: what this turn's agent would reach the daemon through did not start, so it runs under the daemon as before and ends with it");
        return undefined;
    }
};

/** The turn's tools as its agent reaches them: one with a relay of its own calls the daemon's door there. */
export const toolsHeld = (held: Held | undefined, tools: TurnTools): TurnTools => {
    const origin = held instanceof HeldRun ? held.relayOrigin : undefined;
    return origin === undefined || tools.remote === undefined ? tools : { ...tools, remote: throughRelay(tools.remote, origin) };
};

/**
 * Has `held` hold the turn's agent, and answers it for the runner; undefined for a turn whose agent runs under the daemon
 * as every turn's did.
 */
export const heldFor = async (
    services: Pick<Services, "adapters" | "runnerParent" | "logger">,
    turn: {
        readonly held: Held | undefined;
        readonly input: RoutedTurn;
        readonly turnId: string;
        readonly account: string | undefined;
        readonly request: AgentRequest;
        readonly isolation: TurnPlacement | undefined;
        readonly refs: RefSnapshot | undefined;
        readonly door: boolean;
    },
): Promise<Held | undefined> => {
    const { held, input, request, isolation } = turn;
    if (held === undefined) {
        return undefined;
    }
    const { runtime } = capabilitiesOf(input.agent, input.harness);
    const holds = heldEngineOf(services, runtime);
    const session = holds?.sessions?.holds(held) === true ? held : undefined;
    if (session?.takeover !== undefined) {
        return session;
    }
    // Where the turn's route went elsewhere than it was sent for, what was made to hold it holds another kind of agent.
    const own = held instanceof HeldRun && holds?.sessions === undefined ? held : undefined;
    if (holds === undefined || (session ?? own) === undefined || turn.door || !plainlyPlaced(isolation) || services.runnerParent.current !== undefined) {
        return undefined;
    }
    const { anchor } = isolation ?? {};
    const [engine, mountNs, installed] = await Promise.all([holds.now(), anchor === undefined ? daemonMountNs : lastingMountNs(), holderInstalled(services.logger)]);
    const holder = anchor === undefined ? undefined : identityOf(anchor.pid);
    if (engine === undefined || mountNs === undefined || !installed || (anchor !== undefined && holder === undefined)) {
        return undefined;
    }
    const reach = own === undefined ? {} : await relayFor(services.logger, holds, own, request, input.conversationId);
    if (reach === undefined) {
        return undefined;
    }
    const facts = {
        ...reach,
        turnId: turn.turnId,
        runtime,
        engine,
        ...opt("account", turn.account),
        ...opt("resumed", request.spec.sessionId),
        tokens: tokensOf(request, input.conversationId),
        ...opt("refs", turn.refs === undefined ? undefined : Object.fromEntries([...turn.refs].map(([repo, tips]) => [repo, [...tips]]))),
        ...opt("anchor", holder),
    };
    session?.prepare(facts);
    own?.prepare(facts, mountNs, holds);
    return session ?? own;
};

/** Where a taken-over agent runs: in the namespace it was started in, which this turn holds open from here on. */
export const placementTaken = async (services: Pick<Services, "turnIsolation">, localCwd: string, isolated: boolean, { record }: Takeover): Promise<TurnPlacement | undefined> => {
    if (!isolated) {
        return undefined;
    }
    const plan = await services.turnIsolation.planFor(localCwd, undefined);
    return record.anchor === undefined ? { plan } : { plan, anchor: adoptMountAnchor(plan, record.anchor) };
};

/**
 * Believes what the agent presents: what the earlier daemon gave it stands for what this one planned for the turn. At the
 * door only once the turn's loop has its gate there (`hooks.relay`): until then a call has nobody to be checked by, and
 * the agent's relay goes on waiting for a daemon that knows it. It waits for the past to be played as well, so that a card
 * its call brings up is drawn where it would have been.
 */
export const believeTokens = (services: Pick<Services, "turnMounts">, request: AgentRequest, conversationId: string, held: Held, { record }: Takeover): void => {
    const mounts = mountsToken(request);
    const before = record.tokens.mounts;
    if (mounts !== undefined && before !== undefined) {
        const adopt = (): void => services.turnMounts.adopt(before, mounts);
        if (request.hooks.relay === undefined) {
            adopt();
        } else {
            const played = held instanceof HeldRun && held.takeover?.record.relay !== undefined ? held.pastPlayed : undefined;
            request.hooks.relay.whenGuarded(played === undefined ? adopt : () => void played.then(adopt));
        }
    }
    if (record.tokens.proof !== undefined) {
        adoptProof(conversationId, record.tokens.proof);
    }
};

/**
 * The turn's cards, each raised under the id it had before the restart where it is one that was up then: a window showing
 * it goes on showing that one, and an answer on its way to it is an answer to this. The agent asks again in the order it
 * asked, so of one kind the first raised is the first that was up.
 */
export const reclaimingCards = (cards: ParkedCards, up: readonly ParkedRequest[]): ParkedCards => {
    const unclaimed = [...up];
    return {
        ...cards,
        create: <K extends AgentReply["kind"]>(kind: K, onAbort: Extract<AgentReply, { kind: K }>, conversationId?: string, options?: Parameters<ParkedCards["create"]>[3]) => {
            const at = unclaimed.findIndex((request) => request.kind === kind);
            const [request] = at === -1 ? [] : unclaimed.splice(at, 1);
            return request === undefined ? cards.create(kind, onAbort, conversationId, options) : cards.restore(request.requestId, kind, onAbort, conversationId, options);
        },
    };
};
