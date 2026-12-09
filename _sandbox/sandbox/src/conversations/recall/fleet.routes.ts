import { turnReader } from "../../auth/scope/turn-reader.js";
import type { Context } from "hono";
import type { RunnerFleetWrite } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { Services } from "../../composition.js";
import type { AppEnv } from "../../app-env.js";
import { type SenderTurnRead, senderTaintOf } from "./fleet-message.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { turnClaimOf, unprovenTurnWords } from "../../seams/workload-stamp.js";
import { createFleetReads } from "./fleet-reads.js";
import { createFleetWrites, type FleetCaller } from "./fleet-writes.js";
import { recordedPromptReader } from "../../agent/prompt/prompt-disclosure.js";
import { relayFleetRead } from "../../links/link-records-relay.js";
import { type FleetRelayDeps, relayFleetToParent, relayFleetWriteToParent } from "../../runners/fleet/parent-fleet.js";
import { indexedPath, worktreesRootOf } from "./fleet-overlap.js";

// The shell door onto the daemon's fleet knowledge (registry, record, worktree composition, phrase index), joined into
// one answer. Its own namespace, not `/agents`: the board's router can land, discard and rename, so what lives here
// costs one grants.ts line each and cannot reach those. Serves a CLI parsing JSON, not a typed client.
//
// Reads, and two writes, each something a person does in a conversation's chat: `message` says something to it
// (fleet-message.ts), rate-limited and attributed there, and `resume` presses its Continue (fleet-resume.ts), which
// re-runs a turn a spent allowance or a stop held, optionally on another model or account. Neither can land, archive,
// rename or discard anything (fleet-writes.ts).

// Who is writing: the turn's own stamp, believed only with its proof (seams/workload-stamp.ts), else nobody. (2026-11-24)
// A bare name, or the one turn in flight read for a shell naming none, once let a sender pass as the target's own parent
// or sibling, whose words taint nothing; since 2026-12-02 so are any conversation's whose live turn is clean
// (fleet-message.ts messageTaint). A name without its proof is refused.
const callerOf = (c: Context<AppEnv>): FleetCaller => {
    const claim = turnClaimOf((name) => c.req.header(name));
    if (claim.kind === "unproven") {
        return { refused: c.json({ ok: false, message: `Refused: ${unprovenTurnWords(claim.named)}.` }, 403) };
    }
    return { from: claim.kind === "proven" ? claim.conversationId : undefined };
};

// Where a read is answered: a linked sandbox's records doors for the agent's `--on <link>`; the parent's fleet when this
// daemon is a runner and a turn the parent placed here asks (runners/fleet/parent-fleet.ts); otherwise here.
const answeredWhere =
    (services: Services, read: (c: Context<AppEnv>) => Promise<Response>) =>
    async (c: Context<AppEnv>): Promise<Response> => {
        const on = c.req.query("on");
        if (on !== undefined && on !== "") {
            return relayFleetRead(services, c, on);
        }
        const relative = (path: string): string => indexedPath(path, services.workspace.root, worktreesRootOf(services.agentWorktrees));
        return (await relayFleetToParent(services, c, relative)) ?? (await read(c));
    };

/**
 * Where a write is done: at the parent when this daemon is a runner and a turn the parent placed here makes it (the
 * conversations it names are there, and only some of this one's turns ran here: runners/fleet/parent-fleet.ts),
 * otherwise here. `senderTurn` reads the writing turn's taint here, where it runs, for a message.
 */
export const doneWhere =
    (services: FleetRelayDeps, write: RunnerFleetWrite, here: (c: Context<AppEnv>) => Promise<Response>, senderTurn?: SenderTurnRead) =>
    async (c: Context<AppEnv>): Promise<Response> =>
        (await relayFleetWriteToParent(services, c, write, senderTurn)) ?? (await here(c));

// The fleet surface: which conversations exist, what one is, which said a phrase — joined from the registry, the
// record, the worktree composition and the phrase index — and saying something to one of them or pressing its Continue.
// Scoped to the agent token like `services`/`capabilities`, unlike `/agents`: the reads cannot change anything, and the
// two writes only do what a person can do in a conversation's chat: type, or press Continue.
export const fleetRawRoutes = defineRawRoutes((services: Services) => {
    // The bundle's system prompt with its base's own text, as GET /agents/{id}/system-prompt answers it.
    const reads = createFleetReads(services, (c) => turnReader(services, c), recordedPromptReader(services.promptRecord, services.workspace.root));
    const writes = createFleetWrites(services, { callerOf, readerOf: (c) => turnReader(services, c) });
    return {
        "GET /fleet": answeredWhere(services, reads.list),
        "POST /fleet/message": doneWhere(services, "/message", writes.message, senderTaintOf(services)),
        "POST /fleet/resume": doneWhere(services, "/resume", writes.resume),
        "GET /fleet/{handle}": answeredWhere(services, reads.show),
        "GET /fleet/{handle}/bundle": answeredWhere(services, reads.bundle),
    };
});
