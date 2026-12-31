import { access, constants, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readJsonIfExists } from "@intentic/base/fs";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { ParkedRequest } from "@intentic/sandbox-contract/events/requests";
import { z } from "zod";
import type { Services } from "../../../composition.js";
import type { ParkedCards } from "../../../conversations/actor/parked-cards.js";
import { adoptMountAnchor, daemonMountNs, lastingMountNs, type TurnPlacement } from "../../../conversations/worktrees/isolation.js";
import type { RefSnapshot } from "../../../conversations/worktrees/stray-work.js";
import { claudeCliPath, refreshClaudeSdk } from "../../../engines/claude-sdk.js";
import { opt } from "../../../opt.js";
import { tokenDigest } from "../../../privacy/gateway/current-credential.js";
import type { RoutedTurn } from "../../../seams/turn-starter.js";
import { adoptProof, proofDigest } from "../../../seams/workload-stamp.js";
import { type HeldRecord, identityOf } from "../../../sessions/held-files.js";
import type { AgentRequest } from "../../providers/agent-request.js";
import { digestOf } from "../../tools/turn-mounts.js";
import type { HeldRun, Takeover } from "./held-run.js";
import { holderBinary } from "./holder-client.js";

// Which turns have their agent held (held-run.ts), and what a turn whose agent an earlier daemon started is given in place
// of what its own opening would have made.

const PackageSchema = z.object({ name: z.string(), version: z.string() });

/** The CLI this daemon starts, by its package and version: where it is installed may move with the daemon's own release. */
export const engineNow = async (): Promise<string | undefined> => {
    // The engine store may have moved since the daemon last looked, and the turn about to start would find that out.
    await refreshClaudeSdk();
    const path = claudeCliPath();
    // a CLI that is not there fails the turn where it is started, in its own words.
    const binary = path === undefined ? undefined : await realpath(path).catch(() => undefined);
    if (binary === undefined) {
        return undefined;
    }
    const from = await readJsonIfExists(join(dirname(binary), "package.json"), PackageSchema).catch(() => undefined);
    return from === undefined ? binary : `${from.name}@${from.version}`;
};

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

/**
 * Has `held` hold the turn's agent, and answers it for the runner; undefined for a turn whose agent runs under the daemon
 * as every turn's did.
 */
export const heldFor = async (
    services: Pick<Services, "runnerParent" | "logger">,
    turn: {
        readonly held: HeldRun | undefined;
        readonly input: RoutedTurn;
        readonly turnId: string;
        readonly account: string | undefined;
        readonly request: AgentRequest;
        readonly isolation: TurnPlacement | undefined;
        readonly refs: RefSnapshot | undefined;
        readonly door: boolean;
    },
): Promise<HeldRun | undefined> => {
    const { held, input, request, isolation } = turn;
    if (held === undefined || turn.door || capabilitiesOf(input.agent, input.harness).runtime !== "claude-code" || !plainlyPlaced(isolation) || services.runnerParent.current !== undefined) {
        return undefined;
    }
    const { anchor } = isolation ?? {};
    const [engine, mountNs, installed] = await Promise.all([engineNow(), anchor === undefined ? daemonMountNs : lastingMountNs(), holderInstalled(services.logger)]);
    const holder = anchor === undefined ? undefined : identityOf(anchor.pid);
    if (engine === undefined || mountNs === undefined || !installed || (anchor !== undefined && holder === undefined)) {
        return undefined;
    }
    held.prepare(
        {
            turnId: turn.turnId,
            engine,
            ...opt("account", turn.account),
            ...opt("resumed", request.spec.sessionId),
            tokens: tokensOf(request, input.conversationId),
            ...opt("refs", turn.refs === undefined ? undefined : Object.fromEntries([...turn.refs].map(([repo, tips]) => [repo, [...tips]]))),
            ...opt("anchor", holder),
        },
        mountNs,
    );
    return held;
};

/** Where a taken-over agent runs: in the namespace it was started in, which this turn holds open from here on. */
export const placementTaken = async (services: Pick<Services, "turnIsolation">, localCwd: string, isolated: boolean, { record }: Takeover): Promise<TurnPlacement | undefined> => {
    if (!isolated) {
        return undefined;
    }
    const plan = await services.turnIsolation.planFor(localCwd, undefined);
    return record.anchor === undefined ? { plan } : { plan, anchor: adoptMountAnchor(plan, record.anchor) };
};

/** Believes what the agent presents: what the earlier daemon gave it stands for what this one planned for the turn. */
export const believeTokens = (services: Pick<Services, "turnMounts">, request: AgentRequest, conversationId: string, { record }: Takeover): void => {
    const mounts = mountsToken(request);
    if (mounts !== undefined && record.tokens.mounts !== undefined) {
        services.turnMounts.adopt(record.tokens.mounts, mounts);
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
