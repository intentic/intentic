import { noteAudit } from "../audit/audit-http.js";
import { type ApprovalSummary, type ApprovalUpsert, fixable } from "@intentic/sandbox-contract/schemas/approvals";
import type { AuthenticationResponse } from "@intentic/sandbox-contract/schemas/system";
import { APPROVAL_HOLD_MS } from "@intentic/sandbox-contract/policy/approvals-execution";
import { FIX_JOB } from "@intentic/sandbox-contract/state/fixes/job-on-ladder";
import { approvalsContract } from "@intentic/sandbox-contract/contracts/approvals.contract";
import { implement, ORPCError } from "@orpc/server";
import { requireMaintainer } from "../auth/owner-gates.js";
import type { Services } from "../composition.js";
import type { OrpcContext } from "../app-env.js";
import { pressedFix } from "../extensions/problems/problems.routes.js";
import { approveHookSet, dismissHookSet, hookRequests } from "../guard/hooks/hook-approvals.js";
import { opt } from "../opt.js";
import { noteUsage } from "../product-usage/usage-tally.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { approvalCosign, approvalPasskeyOptions } from "./approval-cosign.js";
import { forgetApprovals, recordApproval } from "./approval-decisions.js";
import { approvalFailure, approvalFixes } from "./approval-fixes.js";
import { approvalMakers } from "./approval-makers.js";
import { beingCarriedOut } from "./approval-runs.js";
import { approvalsExecutorFor } from "./approvals-executor.js";
import { postLimitsOf, tooLongToPost } from "./post-limits.js";

// An approved item with no date gets one hold into the future as a plain scheduledAt; that date is the whole countdown
// (render, sleep, cancel-on-revert).
// A date the owner or the agent already chose is left alone, whether future or already past; only the undated case is
// ambiguous.
export const withApprovalHold = <T extends ApprovalSummary>(approval: T, now: number): T =>
    approval.status === "approved" && approval.scheduledAt === undefined ? { ...approval, scheduledAt: now + APPROVAL_HOLD_MS } : approval;

// (2026-11-28) The item an upsert carries, and the passkey assertion that co-signs its yes, which is never written into it.
const splitUpsert = (input: ApprovalUpsert) => {
    if (input.kind !== "action") {
        return { item: input satisfies ApprovalSummary, passkey: undefined };
    }
    const { passkey, ...item } = input;
    return { item: item satisfies ApprovalSummary, passkey: passkey satisfies AuthenticationResponse | undefined };
};

// A removed item, in the daily usage counts: a reject when it was still waiting or approved and not yet run, and, either
// way, filed on the day it says it was made, since the queue no longer holds it for the summary to read.
const noteRemoved = (services: Services, item: ApprovalSummary): void => {
    if (item.status === "proposed" || item.status === "approved") {
        noteUsage(services, `approvals.rejected.${item.kind}`);
    }
    if (item.createdAt !== undefined) {
        noteUsage(services, `approvals.filed.${item.kind}`, item.createdAt);
    }
};

// The owner's side of the agent-written queue: `upsert` covers approve/edit/reschedule/retry in one shape, `remove` is
// reject.
// Every write re-arms the executor (detached) rather than reasoning about which write changed the soonest deadline; the
// re-read already does that.
// An approve is the one write that also records the owner's yes, off the workspace (approval-decisions.ts), and only a
// person's session gives it: the bearer check refuses the panel and control tokens, since a program in the sandbox
// approving its own proposal is the very thing the queue exists to stop. The yes is recorded before the file is written
// and dropped before any other write or a reject, so the executor never reads a file ahead of the yes it carries.
export const createApprovalsRoutes = (services: Services) => {
    const i = implement(approvalsContract).$context<OrpcContext>();
    const roots = { historyRoot: services.config.historyRoot, workspaceRoot: services.workspace.root };
    const putAgentOn = pressedFix(services);
    const rearm = (): void => {
        void approvalsExecutorFor(services)
            .arm()
            .catch((error: unknown) => services.logger.error({ err: error }, "re-arming the approvals executor failed"));
    };
    const onFile = async (id: string): Promise<ApprovalSummary | undefined> => (await services.approvals.list()).approvals.find((each) => each.id === id);
    // (2026-12-28) An item whose run goes on is neither dropped nor started again: the run would carry on with nothing left
    // to show for it, or a second one beside it. A page shows such an item as failed until the queue is next read, so it is
    // read now and the row says running again.
    const refuseWhileRunning = async (item: ApprovalSummary | undefined): Promise<void> => {
        if (item !== undefined && (await beingCarriedOut(services, item))) {
            rearm();
            throw new ORPCError("CONFLICT", { message: "This is still being carried out: the conversation doing it is at work, or waits for something and goes on by itself. To end it, stop that conversation first." });
        }
    };
    return {
        list: i.list.handler(async ({ context }) => {
            const queue = await services.approvals.list();
            return {
                ...queue,
                ...opt("postLimits", await postLimitsOf(services, queue.approvals)),
                // Said even when empty: its being there is how a board knows this daemon has the `fix` press.
                fixes: approvalFixes(services, queue.approvals),
                madeIn: await approvalMakers(services, queue.approvals, context.actor.reach),
            };
        }),
        upsert: i.upsert.handler(async ({ input, context }) => {
            const { item: asked, passkey } = splitUpsert(input);
            const item = withApprovalHold(asked, Date.now());
            noteAudit({ target: item.id, details: { status: item.status, ...opt("passkey", passkey === undefined ? undefined : true) } });
            await refuseWhileRunning(await onFile(item.id));
            if (item.status === "approved") {
                await requireMaintainer(
                    services,
                    context.headers,
                    "only the owner or a maintainer, signed in, can approve; a program's token cannot",
                );
                // (2026-12-28) A yes the site would only refuse is refused here, before it is recorded.
                const tooLong = await tooLongToPost(services, item);
                if (tooLong !== undefined) {
                    throw new ORPCError("PRECONDITION_FAILED", { message: tooLong });
                }
                // (2026-11-28) A passkey co-signs the yes when one came, and must when the item's filer required it.
                const caller = { email: context.identity?.email, origin: context.headers.get("origin") ?? undefined };
                await recordApproval(roots, item, context.identity?.email, Date.now(), await approvalCosign(services, item, passkey, caller));
                noteUsage(services, `approvals.approved.${item.kind}`);
            } else {
                await forgetApprovals(roots.historyRoot, [item.id]);
            }
            await services.approvals.upsert(item);
            rearm();
            return { ok: true } as const;
        }),
        // (2026-11-28) The passkey request for co-signing one item's yes, for the person asking: a maintainer's session.
        passkeyOptions: i.passkeyOptions.handler(async ({ input, context }) => {
            await requireMaintainer(services, context.headers, "only the owner or a maintainer, signed in, can approve; a program's token cannot");
            const item = await onFile(input.id);
            if (item === undefined) {
                throw new ORPCError("NOT_FOUND", { message: "no approval with that id" });
            }
            return approvalPasskeyOptions(services, item, { email: context.identity?.email, origin: context.headers.get("origin") ?? undefined });
        }),
        // An agent on the cause, as whoever pressed; the item keeps its state, and what is on it is read off the roster.
        fix: i.fix.handler(async ({ input: { id, mode, ...press }, context }) => {
            const item = await onFile(id);
            if (item === undefined) {
                throw new ORPCError("NOT_FOUND", { message: "no approval with that id" });
            }
            await refuseWhileRunning(item);
            if (item.kind !== "action" || !fixable(item)) {
                throw new ORPCError("PRECONDITION_FAILED", { message: "an agent is put on an action that failed after one carried it out; this is not one" });
            }
            const attempt = await putAgentOn(context, approvalFailure(item), FIX_JOB, press, mode);
            if (attempt.kind === "refused") {
                throw new ORPCError("BAD_GATEWAY", { message: attempt.reason });
            }
            publishRuntimeChange("approvals");
            return { conversationId: attempt.conversationId };
        }),
        remove: i.remove.handler(async ({ input }) => {
            // Read before it goes, for the daily usage counts (product-usage/): what kind it was, whether it was still
            // waiting (a reject) or done with (a clear-out), and the day it was filed, which counts it once it is gone.
            const removed = await onFile(input.id);
            await refuseWhileRunning(removed);
            await forgetApprovals(roots.historyRoot, [input.id]);
            if (!(await services.approvals.remove(input.id))) {
                throw new ORPCError("NOT_FOUND", { message: "no approval with that id" });
            }
            if (removed !== undefined) {
                noteRemoved(services, removed);
            }
            rearm();
            return { ok: true } as const;
        }),
        hookRequests: i.hookRequests.handler(() => hookRequests(services.config.historyRoot)),
        // The contract already withholds these from the panel and control tokens; the bearer check refuses every other
        // machine credential, so only a person's session gives this yes.
        approveHooks: i.approveHooks.handler(async ({ input, context }) => {
            await requireMaintainer(services, context.headers, "only the owner or a maintainer can let hooks run");
            if (!(await approveHookSet(services.config.historyRoot, input.digest))) {
                throw new ORPCError("NOT_FOUND", { message: "no turn has found a hook set with that fingerprint" });
            }
            noteUsage(services, "hookSets.approved");
            return { ok: true } as const;
        }),
        dismissHooks: i.dismissHooks.handler(async ({ input, context }) => {
            await requireMaintainer(services, context.headers, "only the owner or a maintainer can dismiss hooks");
            if (!(await dismissHookSet(services.config.historyRoot, input.digest))) {
                throw new ORPCError("NOT_FOUND", { message: "no turn has found a hook set with that fingerprint" });
            }
            noteUsage(services, "hookSets.dismissed");
            return { ok: true } as const;
        }),
    };
};
