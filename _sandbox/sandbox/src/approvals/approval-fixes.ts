import { fnvDigest, latestFixAttempt } from "@intentic/sandbox-contract/ids/conversation-ids";
import { APPROVAL_FIX_PREFIX } from "@intentic/sandbox-contract/policy/approvals-execution";
import type { ExtensionProblem } from "@intentic/sandbox-contract/protocol/raw/extension-problems";
import type { ActionApprovalSummary, ApprovalFix, ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { fixStance } from "@intentic/sandbox-contract/state/fix-stance";
import type { Services } from "../composition.js";
import { opt } from "../opt.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { approvalsDocument } from "./approvals-store.js";

/* THE AGENT ON WHAT STOPPED AN ITEM (2026-12-30). The item's own run is told to do exactly what was approved and nothing
   more, so it reports a cause and never touches it, and Retry sent the same instructions at the same cause: a release was
   carried out three times over two days, failing on a different test each time, while agents mending those tests told the
   owner in chats of their own not to press it yet. Started and planned as every other failure's agent is
   (extensions/problems/); which attempt answers a failure is read off the roster by its derived id, so nothing is filed. */

// One failure, not one item: failing again is a new problem, whose agent is not the one that settled the last.
const failureId = ({ id, startedAt, finishedAt }: ApprovalSummary): string => `${APPROVAL_FIX_PREFIX}${fnvDigest([id, startedAt ?? "", finishedAt ?? ""].join("\n"))}`;

const quoted = (words: string): string => words.replaceAll(/^/gm, "> ");

/** What stopped an item, as the agent put on it is handed it. */
export const approvalFailure = (item: ActionApprovalSummary): ExtensionProblem => {
    const file = `${approvalsDocument.path.replace(/\/$/, "")}/${item.id}.json`;
    const found = [item.error, item.report].filter((part) => part !== undefined);
    const about = [
        ...(found.length === 0 ? [] : [`What its run reported:\n\n${quoted(found.join("\n\n"))}`]),
        [
            `- The whole item, with what it was told to do${item.earlier === undefined ? "" : " and how its earlier tries ended"}: ${file}`,
            ...(item.conversationId === undefined ? [] : [`- The run itself: \`agents show ${item.conversationId}\``]),
        ].join("\n"),
        `Carrying the action out is not part of this: I approved it once, that yes is spent, and I give it again from its card when the cause is gone. ` +
            `End by saying in a sentence or two what stopped it, what you changed, and whether it can be tried again now.`,
    ].join("\n\n");
    return {
        id: failureId(item),
        title: `Fix: ${item.summary}`,
        brief: `An action I approved failed: ${item.summary}\n\nFind what stopped it and put that right.\n\n${about}`,
        nudge: `This has still not been put right: ${item.summary}\n\n${about}`,
    };
};

/** The agent on each failed item that has had one since it failed, by the item's id. */
export const approvalFixes = ({ agents }: Pick<Services, "agents">, items: readonly ApprovalSummary[]): Record<string, ApprovalFix> => {
    const roster = agents.list();
    const failed = items.filter((item) => item.status === "failed");
    return Object.fromEntries(
        failed.flatMap((item): (readonly [string, ApprovalFix])[] => {
            const agent = latestFixAttempt(failureId(item), roster)?.agent;
            if (agent === undefined) {
                return [];
            }
            const { kind, ongoing, label, hint, said, failure, files } = fixStance(agent);
            return [[item.id, { conversationId: agent.id, ongoing, stance: kind, label, hint, said, ...opt("failure", failure), ...opt("files", files) }]];
        }),
    );
};

/** Has an open board read the queue again as an agent on one of its failures starts, stops, or comes to wait on a person. */
export const followApprovalFixes = ({ events }: Pick<Services, "events">): (() => void) => {
    const moved = ({ conversationId }: { readonly conversationId: string }): void => {
        if (conversationId.startsWith(APPROVAL_FIX_PREFIX)) {
            publishRuntimeChange("approvals");
        }
    };
    const heard = [
        events.subscribe("run.began", moved),
        events.subscribe("run.settled", moved),
        events.subscribe("turn.awaiting", moved),
        events.subscribe("card.settled", moved),
        // A fix held for review reaches the workspace long after its run ended.
        events.subscribe("landing.described", moved),
    ];
    return () => heard.forEach((stop) => stop());
};
