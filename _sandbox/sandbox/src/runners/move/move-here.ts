import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { newRowId } from "@intentic/sandbox-contract/ids/row-ids";
import { errorMessage } from "@intentic/base/errors";
import { ORPCError } from "@orpc/server";
import type { Services } from "../../composition.js";
import { keptRemoteJobs, quietRemoteHalted } from "../live/remote-halt.js";
import { sweepOutputsHome } from "../held-turns/runner-artifacts.js";
import { bringNewReferenceEntriesHome } from "../refs/refs-sync.js";
import type { PersistedAgent } from "../../conversations/registry/agents-store.js";
import type { AgentWorktrees } from "../../conversations/worktrees/worktrees.js";
import { workNotice } from "../held-turns/runner-work-notices.js";
import { outdatedRunner, pushHome, syncRepos } from "../runner-dispatch.js";
import type { RunnerClient, RunnerHub } from "../runner-peer.js";

/* MOVING A CONVERSATION OFF ITS RUNNER (2026-11-24). A conversation's machine latches with its first turn, so one whose
   runner could not go on (an outdated build the dispatch now refuses, a machine that keeps failing) had no way forward
   but a new conversation told to "pick up the work of" the old one. zipper-a6t4 did that for ginger-v2nz: it read the
   transcript, found the work on the runner's disk by hand, exported it as patches through Windows, applied them and
   rebuilt, and went on without the session. Here the same conversation comes home: the runner pushes what it holds (its
   last turn's leftovers committed, any snapshot an older build set aside), the mirror moves onto it, the conversation
   is taken off the runner (`placeHere`, as a spawned child whose runner could not prepare is), and its session, which
   lives on the runner, is let go, so its next turn here opens one seeded from its record. */

const MOVE_HERE_BUSY = "the conversation's turn is running, wait for it to finish (or stop it), then move it";
// Every ignored output the conversation's checkout holds, however old: once it is off the runner nothing sweeps them again.
const EVERY_OUTPUT_MS = Number.MAX_SAFE_INTEGER;
// Slack on the second sweep's window, since the runner dates its files by its own clock.
const RESWEEP_SLACK_MS = 5 * 60 * 1000;
// Names listed in a notice before the rest are counted.
const NAMED = 10;

// The doors of a runner a move uses.
type MoveDoor = RunnerClient;

/** What a move reads and does, each the daemon's own (moveHereDeps). */
export interface MoveHereDeps {
    readonly entry: (id: string) => PersistedAgent | undefined;
    readonly agents: Pick<Services["agents"], "entry">;
    readonly conversations: Services["conversations"];
    readonly workspace: Pick<Services["workspace"], "root">;
    readonly config: Pick<Services["config"], "historyRoot">;
    readonly placeHere: (id: string) => Promise<void>;
    readonly runnerHub: { readonly client: (id: string) => MoveDoor | undefined; readonly offline: RunnerHub["offline"]; readonly state: RunnerHub["state"] };
    readonly logger: Services["logger"];
    readonly agentWorktrees: Pick<AgentWorktrees, "mainDir" | "worktreeDir">;
    // Runs `work` while no turn or rewind holds the conversation; undefined when one does.
    readonly withRewindLease: <T>(id: string, work: () => Promise<T>) => Promise<T | undefined>;
    // Lets go of the conversation's runtime session, so its next turn opens one seeded from its record.
    readonly clearSession: (id: string) => Promise<void>;
    readonly note: (id: string, rows: readonly TranscriptRow[]) => Promise<void>;
}

export const moveHereDeps = (services: Pick<Services, "agents" | "runnerHub" | "logger" | "agentWorktrees" | "conversations" | "transcripts" | "workspace" | "config">): MoveHereDeps => ({
    entry: (id) => services.agents.entry(id),
    agents: services.agents,
    conversations: services.conversations,
    workspace: services.workspace,
    config: services.config,
    placeHere: async (id) => {
        await services.agents.placeHere(id);
    },
    runnerHub: services.runnerHub,
    logger: services.logger,
    agentWorktrees: services.agentWorktrees,
    withRewindLease: (id, work) => services.conversations.withRewindLease(id, work),
    clearSession: async (id) => {
        await services.conversations.send(id, { kind: "session-cleared" }).settled;
    },
    note: async (id, rows) => {
        await services.transcripts.append({ id }, [...rows]);
    },
});

// Drawn at its level, as the dispatch's own notices of a runner's work are (agent_notice frames).
const notice = (text: string, level: "info" | "warning"): TranscriptRow => ({ role: "notice", text, rowId: newRowId(), agentNotice: { level } });

const listed = (names: readonly string[]): string =>
    [...names.slice(0, NAMED).map((name) => `refs/${name}`), ...(names.length > NAMED ? [`${names.length - NAMED} more`] : [])].join(", ");

// What the runner holds of the conversation's turns that would be lost by moving now; undefined when nothing.
const heldBack = async (client: MoveDoor, conversationId: string, runner: string): Promise<string | undefined> => {
    // a runner too old to say holds nothing it could hand over, as the dispatch reads it (runner-relay.ts).
    const held = await client.heldTurn({ conversationId }).catch(() => undefined);
    if (held?.state === "live") {
        return `its turn is still running on the runner "${runner}": stop it first, then move it`;
    }
    if (held?.state === "finished" && held.events > held.acked) {
        return `the runner "${runner}" still holds a turn of it this sandbox has not shown yet: send it any message, which brings that turn here first, then move it`;
    }
    return undefined;
};

/** Brings a runner conversation's work home and takes it off the runner; refused (CONFLICT) while that would leave work
 *  behind: a turn running, a runner out of reach, a push that failed. Answers with the runner it was on. */
export const moveConversationHere = async (services: MoveHereDeps, conversationId: string): Promise<{ readonly from: string }> => {
    const entry = services.entry(conversationId);
    const placement = entry?.placement.kind === "worktree" ? entry.placement : undefined;
    const runner = placement?.runner;
    if (placement === undefined || runner === undefined) {
        throw new ORPCError("BAD_REQUEST", { message: "this conversation already runs in this sandbox" });
    }
    const client = services.runnerHub.client(runner);
    if (client === undefined) {
        throw new ORPCError("CONFLICT", {
            message: `the runner "${runner}" is offline, so what its last turn left there cannot come here yet: wake its machine, then move it`,
        });
    }
    const moved = await services.withRewindLease(conversationId, async () => {
        const held = await heldBack(client, conversationId, runner);
        if (held !== undefined) {
            throw new ORPCError("CONFLICT", { message: held });
        }
        if (keptRemoteJobs(services, conversationId) > 0) {
            throw new ORPCError("CONFLICT", {
                message: `a deliberately kept server is still running on the runner "${runner}". Stop it from the conversation's card before moving here, so it is not left without controls.`,
            });
        }
        const sync = { op: "push" as const, conversationId, branch: placement.branch, repos: await syncRepos(services, placement) };
        const applied = new Map<string, string>();
        const push = async (): Promise<Awaited<ReturnType<typeof pushHome>>> => {
            const pushed = await pushHome(services, client, sync, placement, applied);
            if (pushed.failure !== undefined) {
                throw new ORPCError("CONFLICT", { message: `the runner "${runner}" could not send this conversation's work here (${pushed.failure}), so it stays on the runner` });
            }
            return pushed;
        };
        const bringOutputs = async (withinMs: number): Promise<readonly AgentEvent[]> => {
            try {
                return await sweepOutputsHome(
                    {
                        hub: services.runnerHub,
                        logger: services.logger,
                        runnerId: runner,
                        workspaceRoot: services.workspace.root,
                        conversationId,
                    },
                    withinMs,
                    placement.repos.map(({ repo }) => ({ repo, checkout: services.agentWorktrees.worktreeDir(conversationId, repo) })),
                    undefined,
                    true,
                );
            } catch (error) {
                throw new ORPCError("CONFLICT", { message: `the runner "${runner}" could not send every ignored output here (${errorMessage(error)}), so it stays on the runner` });
            }
        };
        // Everything that can refuse the move comes first: what runs there is stopped only once the rest is here, so a
        // refused move leaves the conversation as it was.
        const pushed = await push();
        const sweptAt = Date.now();
        const outputs = [...(await bringOutputs(EVERY_OUTPUT_MS))];
        let leftRefs: readonly string[];
        try {
            leftRefs = await bringNewReferenceEntriesHome(services.workspace.root, client);
        } catch (error) {
            throw new ORPCError("CONFLICT", { message: `the runner "${runner}" could not bring every new reference entry here (${errorMessage(error)}), so it stays on the runner` });
        }
        if (leftRefs.length > 0) {
            throw new ORPCError("CONFLICT", {
                message: `the runner "${runner}" still holds reference entries that cannot come here (${listed(leftRefs)}). Copy or remove them there first, so the move leaves no work behind`,
            });
        }
        const watched = (services.conversations.state(conversationId)?.runnerWatches ?? []).map(({ note }) => note);
        const quieted = await quietRemoteHalted(services, conversationId, "person");
        if (quieted.unreachable === true) {
            throw new ORPCError("CONFLICT", { message: `the runner "${runner}" could not stop this conversation's background work, so it stays on the runner` });
        }
        const works = [...pushed.works];
        if (quieted.jobs > 0) {
            // What a job wrote between the first push and its stop.
            works.push(...(await push()).works);
            outputs.push(...(await bringOutputs(Date.now() - sweptAt + RESWEEP_SLACK_MS)));
        }
        await services.placeHere(conversationId);
        // The runtime's session is on the runner's disk: the next turn here opens one seeded from the record.
        await services.clearSession(conversationId);
        const outdated = outdatedRunner(services, runner) !== undefined;
        const rows = [
            notice(
                `Moved here from the runner "${runner}" with its work. The next message runs in this sandbox, in the same checkout, with a fresh session that starts from this conversation's record.${ 
                    outdated ? ` That runner runs an older build, which sends a branch's commits only: anything its last turn left uncommitted there is still on it.` : ""}`,
                outdated ? "warning" : "info",
            ),
            // Said, since nothing here takes them up: breeze-4vhr came home on 2026-12-28 without the reminder it had set.
            ...(watched.length === 0 ? [] : [notice(`What it waited for on the runner no longer wakes it: ${watched.join("; ")}. Set it again here if it still matters.`, "warning")]),
            ...works.map((work) => {
                const said = workNotice(work, runner);
                return notice(said.text, said.level);
            }),
            ...outputs.flatMap((event) => (event.kind === "agent_notice" ? [notice(event.text, "warning")] : [])),
        ];
        await services.note(conversationId, rows);
        return true;
    });
    if (moved === undefined) {
        throw new ORPCError("CONFLICT", { message: MOVE_HERE_BUSY });
    }
    services.logger.info({ id: conversationId, runner }, "runners: moved a conversation off its runner");
    return { from: runner };
};
