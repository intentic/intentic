import type { Logger } from "pino";
import type { ActivityStore } from "../../../activity/activity-store.js";
import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";
import { DAEMON_OWNER, ONE_SHOT_OWNER } from "../../../seams/workload-stamp.js";
import type { LimitHolder, LimitMeeting, LimitedPart } from "../../../system/resources/limits/limit-watch.js";
import { steerTurn } from "../../checkpoints/agent-steering.js";
import { jobCommandLine, JOBS } from "../jobs/background-jobs.js";
import { readRunFile } from "../jobs/run-files.js";

/* THE LIMIT ON PROCESSES, TOLD TO THE CONVERSATION THAT HOLDS THE MOST OF IT AND TO THE OWNER (2026-12-31). The command that
   was refused a process hears so from bin/tmux-run, in its own output. That is often not the one to stop: an agent's fork
   loop in the background takes every process another agent's build then asks for. So the conversation whose command runs the
   most of them (system/resources/limits/limit-watch.ts) hears it in its live turn, with the command and how to end it,
   and Activity keeps it for the owner beside the memory kills, filed under that conversation. */

export interface ProcessLimitDeps {
    readonly conversations: Pick<ConversationActors, "holdings" | "send" | "steer">;
    readonly activity: Pick<ActivityStore, "append">;
    readonly logger: Pick<Logger, "warn">;
    // The command of an agent's call, as the agent wrote it: injected by tests.
    readonly commandOf?: (runDir: string) => Promise<string | undefined>;
}

const WHO: Readonly<Record<LimitedPart, string>> = {
    agents: "Agents' commands in this sandbox",
    workload: "Everything running in this sandbox",
    engine: "The containers started in this sandbox",
};

const counted = (count: number): string => count.toLocaleString("en-US");

// Written by the agent's hook beside the line its pane runs (agent-terminals.ts); a jailed turn's is inside its jail.
const saidIn = async (runDir: string): Promise<string | undefined> => {
    try {
        return (await readRunFile(runDir, "said", 4_096)).text;
    } catch {
        // no such file here: its command line is told instead.
        return undefined;
    }
};

/** What a conversation and the owner read of one meeting of the limit. Pure. */
const processLimitWords = (meeting: LimitMeeting, command: string | undefined, jobId: string | undefined): string => {
    const { part, allowed, holder } = meeting;
    const met = `${WHO[part]} reached their limit of ${counted(allowed)} processes and threads, so starting another was refused.`;
    if (holder === undefined) {
        return met;
    }
    const whose =
        holder.owner === undefined
            ? "No conversation is known to have started most of them"
            : `This conversation runs ${counted(holder.ofOwner)} of them`;
    const most =
        command === undefined ? "" : `, ${counted(holder.ofCommand)} in ${jobId === undefined ? "" : `background job ${jobId}, `}\`${command}\``;
    const until = part === "agents" ? " No agent's command starts more until some end." : "";
    const end = jobId === undefined ? " End it if it should not run that many." : ` The \`stop\` tool (target "${jobId}") ends it.`;
    return `${met} ${whose}${most}.${until}${holder.owner === undefined ? "" : end}`;
};

const conversationOf = (owner: string | undefined): string | undefined =>
    owner === undefined || owner === "" || owner === DAEMON_OWNER || owner === ONE_SHOT_OWNER ? undefined : owner;

const commandOf = async (deps: ProcessLimitDeps, holder: LimitHolder): Promise<string | undefined> => {
    const written = holder.runDir === undefined ? undefined : await (deps.commandOf ?? saidIn)(holder.runDir);
    const line = written === undefined || written.trim() === "" ? holder.argv : written;
    return line === undefined || line === "" ? undefined : jobCommandLine(line);
};

/** One meeting of the limit: its holder's conversation told, and the owner. */
export const tellProcessLimit = async (deps: ProcessLimitDeps, meeting: LimitMeeting): Promise<void> => {
    const { part, running, allowed, holder } = meeting;
    const conversationId = conversationOf(holder?.owner);
    const known = holder === undefined ? undefined : { ...holder, owner: conversationId };
    // The id the agent's own tools name it by.
    const record = holder?.jobId === undefined ? undefined : deps.conversations.holdings(JOBS).get(holder.jobId);
    const said = processLimitWords({ ...meeting, holder: known }, known === undefined ? undefined : await commandOf(deps, known), record?.job.id);
    deps.logger.warn(
        { part, running, allowed, conversationId, ofOwner: holder?.ofOwner, ofCommand: holder?.ofCommand, job: record?.job.id },
        "process limit: starting a process was refused",
    );
    if (conversationId !== undefined) {
        // Into the live turn, between two tool calls, as the sandbox's words: a turn at rest is never started for it.
        steerTurn(deps.conversations, conversationId, { text: said, voice: "sandbox" });
    }
    await deps.activity.append({
        direction: "system",
        type: "processes.limited",
        ...(conversationId === undefined ? {} : { conversationId }),
        content: said,
        extra: { part, running, allowed },
    });
};
