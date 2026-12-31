import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { classifyCommand, matchCommand } from "@intentic/sandbox-contract/policy/command-classes";
import { noticeCode } from "@intentic/sandbox-contract/events/sandbox-notice";
import type { TurnProfile } from "@intentic/sandbox-contract/schemas/agent";
import { toolAnnotations } from "@intentic/sandbox-contract/peer-mcp-server";
import { briefDuration } from "@intentic/base/format";
import { wrapOutsideContent } from "@intentic/base/outside-text";
import { sdk } from "../../engines/claude-sdk.js";
import type { ConversationActors } from "../../conversations/actor/conversation-actors.js";
import { turnRunOf } from "../../conversations/actor/conversation-holdings.js";
import { z } from "zod";
import { commandRun } from "../../guard/actions.js";
import { classifiedWithSecrets } from "../../guard/credential-files.js";
import { guard } from "../../guard/guard.js";
import { markConversationTaint } from "../../guard/turn-taint.js";
import { loadedTools, type ToolLoading } from "../../engines/tool-loading.js";
import {
    armTime,
    armWatcher,
    cancelWatcher,
    type CheckResult,
    DEFAULT_INTERVAL_S,
    DEFAULT_TIMEOUT_S,
    listWatchers,
    type WatchPlacement,
} from "./watchers.js";

// Watches outlive the turn in the daemon. Checks are gated at arm time; held or denied checks cannot run unattended. A turn
// that runs no commands has no check to give, and gets the rest: a time it wakes itself at, and the stop of one.

export interface WatchServerDeps {
    // Where the arming turn's run is held, for the row it leaves there.
    readonly conversations: Pick<ConversationActors, "holdings">;
    // Absent for a conversationless turn (the bench): a watch with no conversation has nowhere to deliver its wake.
    readonly conversationId: string | undefined;
    // The tree and credentials the check runs with, snapshotted since the turn will be long gone at check time.
    readonly cwd: string;
    readonly env: Readonly<Record<string, string>>;
    // The isolated world the turn's shell ran in, rebuilt for every check; absent on the workspace root.
    readonly placement?: WatchPlacement;
    // The arming turn's profile, which its wake runs as.
    readonly profile: TurnProfile;
    // Whether the turn may run commands, and so name one as a check.
    readonly checks: boolean;
    // Whether its tools ride every request (engines/tool-loading.ts); absent loads them all.
    readonly loading?: ToolLoading;
}

const answer = (payload: Record<string, unknown>): { content: [{ type: "text"; text: string }] } => ({
    content: [{ type: "text", text: JSON.stringify(payload) }],
});

// A watch check is judged only against the hard rule, never the safety judge: every judge input is a property of a turn
// that won't exist when the check fires, and `ask` has nobody to answer it at 3am. Everything else arms; the refusal
// reports that constraint.
const ruleRefusal = async (command: string, cwd: string): Promise<string | undefined> => {
    // Same fact-check the command gate runs, at the sandbox locus, so a `.env` of ports isn't refused as secret.
    for (const match of await classifiedWithSecrets(cwd, (holdsSecret) => matchCommand(command, { locus: "sandbox", holdsSecret }))) {
        const verdict = guard(commandRun, { commandClass: match.commandClass, locus: "sandbox", live: match.live });
        if (verdict.effect !== "allow") {
            return `${verdict.reason}: a watch check runs unattended, so it cannot ask. The check requires a permission that is unavailable to an unattended watch.`;
        }
    }
    return undefined;
};

// A fetching check's output is outside content, as a fetching Bash result is (outside-results.ts).
const WATCH_FETCH = "watch-fetch";
const outsideOf = (command: string): string | undefined =>
    classifyCommand(command, { locus: "sandbox" }).includes("network.outbound") ? WATCH_FETCH : undefined;

const firstCheckOf = (conversationId: string, check: CheckResult, outside: string | undefined): CheckResult => {
    if (outside === undefined || check.output === "") {
        return check;
    }
    markConversationTaint(conversationId, outside);
    return { ...check, output: wrapOutsideContent(check.output, { source: outside }) };
};

const startTool = (deps: WatchServerDeps) =>
    sdk().tool(
        "start",
        "Run a condition check immediately and then at an interval after this turn ends. Exit 0 means the condition is met; nonzero means it is still pending. The daemon wakes this conversation once with the output when the check passes or the deadline expires. Watches last up to one day. Background commands and subagents have their own completion notifications.",
        {
            command: z.string().min(1).describe("The check. Exit 0 = condition met (fires the wake); non-zero = still waiting."),
            note: z
                .string()
                .min(1)
                .max(200)
                .describe('One line on what is being watched, e.g. "CI run 316 on intentic/intentic": shown in the wake and to the user.'),
            // Bounds are clamped by armWatcher and the armed answer says what was set: a refused call costs a retry.
            intervalSeconds: z.number().optional().describe(`Seconds between checks. Default ${DEFAULT_INTERVAL_S}; clamped to 10..1800.`),
            timeoutSeconds: z
                .number()
                .optional()
                .describe(
                    `Deadline, clamped to 60s..a day. If the check never passes, you are woken anyway with its last output. Default ${DEFAULT_TIMEOUT_S}. Longer than a day is \`automations propose\`.`,
                ),
        },
        async (args) => {
            if (deps.conversationId === undefined) {
                return answer({
                    outcome: "refused",
                    reason: "This turn has no conversation, so a watch would have nowhere to deliver its wake.",
                });
            }
            const refusal = await ruleRefusal(args.command, deps.cwd);
            if (refusal !== undefined) {
                return answer({ outcome: "refused", reason: refusal });
            }
            const outside = outsideOf(args.command);
            const outcome = await armWatcher({
                conversationId: deps.conversationId,
                command: args.command,
                note: args.note,
                ...(args.intervalSeconds !== undefined ? { intervalSeconds: args.intervalSeconds } : {}),
                ...(args.timeoutSeconds !== undefined ? { timeoutSeconds: args.timeoutSeconds } : {}),
                cwd: deps.cwd,
                env: deps.env,
                ...(deps.placement === undefined ? {} : { placement: deps.placement }),
                ...(outside === undefined ? {} : { outside }),
                profile: deps.profile,
            });
            if (outcome.kind === "refused") {
                return answer({ outcome: "refused", reason: outcome.reason });
            }
            const firstCheck = firstCheckOf(deps.conversationId, outcome.firstCheck, outside);
            if (outcome.kind !== "armed") {
                return answer({
                    outcome: "already-met",
                    note: "The check already exits 0, the condition holds now. Nothing was armed and no wake is coming.",
                    firstCheck,
                });
            }
            // The wait made visible: without this row the turn ends, the chat looks finished, and the wake
            // hours later arrives as a non-sequitur. Only an arm inside a turn writes one — a watch restored
            // after a restart is already on the record.
            turnRunOf(deps.conversations, deps.conversationId)?.note({
                role: "notice",
                text: `Watching for ${args.note}, checked every ${briefDuration(outcome.intervalSeconds)}.`,
                noticeCode: noticeCode({ code: "watching", params: { note: args.note, every: briefDuration(outcome.intervalSeconds) } }),
                noticeWait: "watch",
                noticeWaitId: outcome.id,
                noticeAction: "watchStop",
            });
            return answer({
                outcome: "armed",
                watchId: outcome.id,
                intervalSeconds: outcome.intervalSeconds,
                timeoutSeconds: outcome.timeoutSeconds,
                firstCheck,
                note: "The watch continues after this turn and wakes this conversation when it fires or times out.",
            });
        },
        { annotations: toolAnnotations("write") },
    );

export const watchServer = (deps: WatchServerDeps): McpSdkServerConfigWithInstance =>
    sdk().createSdkMcpServer({
        name: "watch",
        ...loadedTools(
            "watch",
            [
                ...(deps.checks ? [startTool(deps)] : []),
                sdk().tool(
                    "later",
                    "Wake this conversation once, up to a day from now, to do or say something then: a reminder, a follow-up. Nothing is checked meanwhile.",
                    {
                        minutes: z.number().min(1).max(1440),
                        note: z
                            .string()
                            .min(1)
                            .max(200)
                            .describe("What for, as you will read it then. The person here sees it too."),
                    },
                    async ({ minutes, note }) => {
                        if (deps.conversationId === undefined) {
                            return answer({ outcome: "refused", reason: "This turn has no conversation, so there is nothing to wake." });
                        }
                        const set = await armTime({
                            conversationId: deps.conversationId,
                            note,
                            seconds: minutes * 60,
                            cwd: deps.cwd,
                            profile: deps.profile,
                        });
                        if (set.kind === "refused") {
                            return answer({ outcome: "refused", reason: set.reason });
                        }
                        const after = briefDuration(set.seconds);
                        turnRunOf(deps.conversations, deps.conversationId)?.note({
                            role: "notice",
                            text: `Set for ${after} from now: ${note}`,
                            noticeCode: noticeCode({ code: "timeSet", params: { note, after } }),
                            noticeWait: "watch",
                            noticeWaitId: set.id,
                            noticeAction: "watchStop",
                        });
                        return answer({
                            outcome: "set",
                            watchId: set.id,
                            seconds: set.seconds,
                            note: "This conversation wakes by itself then. `stop` with this id calls it off.",
                        });
                    },
                    { annotations: toolAnnotations("write") },
                ),
                sdk().tool(
                    "stop",
                    "Stop an armed watch, or a time set with `later`, by id. With no id, list this conversation’s.",
                    {
                        watchId: z.string().min(1).optional().describe("The id to stop. Omit to list armed watches."),
                    },
                    async (args) => {
                        if (deps.conversationId === undefined) {
                            return answer({ outcome: "none", watches: [] });
                        }
                        if (args.watchId === undefined) {
                            return answer({ outcome: "listed", watches: listWatchers(deps.conversationId) });
                        }
                        // Awaited: the disarm reaches the watch journal too, so a container recreate can't undo a stop
                        // moments later.
                        const stopped = await cancelWatcher(deps.conversationId, args.watchId);
                        return stopped
                            ? answer({ outcome: "stopped", watchId: args.watchId })
                            : answer({
                                  outcome: "unknown-watch",
                                  note: "No armed watch of this conversation has that id, it may have fired, timed out, or been stopped already.",
                              });
                    },
                    { annotations: toolAnnotations("write") },
                ),
            ],
            deps.loading,
        ),
    });
