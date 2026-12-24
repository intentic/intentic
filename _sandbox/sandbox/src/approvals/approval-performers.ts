import { errnoCode, errorMessage } from "@intentic/base/errors";
import type { ApprovedAction, ApprovedActionOutcome, ApprovedPost } from "@intentic/extension-api/runtime";
import { extensionIdOf } from "@intentic/extension-manifest";
import type { ActionApprovalSummary, PostApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { cachedEnabledExtensions } from "../capabilities/contributions.js";
import type { Services } from "../composition.js";
import { approvalRequestBody, ApprovedActionOutcomeSchema } from "../extensions/backend/backend-approvals.js";
import { BACKEND_HOST_HEADER } from "../extensions/backend/backend-host-config.js";
import { backendDown, heldTarget } from "../extensions/backend/extension-mcp.js";
import type { ExtensionHost } from "../capabilities/extension-inventory/installed-extensions.js";
import { admissionOf } from "../guardrails/guardrail-floors.js";
import { opt } from "../opt.js";
import type { SpentApproval } from "./approval-decisions.js";

// An approved action that names a `performer`, or (2026-11-26) a post on a platform an extension's card publishes on,
// handed to that extension's backend instead of an agent turn. Called by the executor alone, after the person's yes was
// matched against the item and spent (approval-decisions.ts), so the backend host's door (`POST /approvals/<id>`,
// extensions/backend/backend-host.ts) is reached only with an authorised item. The door is behind the host token, which
// no /x route, panel or agent token carries; the extension holds its credentials itself, read from the daemon, and
// recomputes the digest over what it is about to send.
//
// What comes back keeps three outcomes apart: done; refused, when nothing reached the outside world and a new yes may
// run it again; uncertain, when the request may have reached it, which the queue never retries by itself.

export type PerformerDeps = Pick<Services, "extensionBackend" | "guardrails" | "outwardActions"> & ExtensionHost;

export type PerformedAction = ActionApprovalSummary & { readonly performer: NonNullable<ActionApprovalSummary["performer"]> };

// A post a backend publishes: one with a target its card's pattern addressed.
export type PublishedPost = PostApprovalSummary & { readonly target: string };

// How long the door may take: an office upload over a slow link is ordinary, and a call past this is an unknown outcome.
const DOOR_DEADLINE_MS = 10 * 60_000;

const refused = (error: string): ApprovedActionOutcome => ({ outcome: "refused", error });
const uncertain = (error: string): ApprovedActionOutcome => ({ outcome: "uncertain", error });

// The extension the item names, by publisher.name or by the id it is installed under, while it is enabled and has a
// backend to carry anything out.
const performerOf = async (deps: PerformerDeps, name: string): Promise<{ readonly id: string } | undefined> => {
    const found = (await cachedEnabledExtensions(deps)).find((extension) => extensionIdOf(extension.manifest) === name || extension.id === name);
    return found?.manifest.server === undefined ? undefined : { id: found.id };
};

// The outcome the door answered, or the one its silence means.
const outcomeOf = async (answered: Response): Promise<ApprovedActionOutcome> => {
    const text = await answered.text();
    if (answered.ok) {
        let raw: unknown;
        try {
            raw = JSON.parse(text);
        } catch {
            // allow(silent-catch): an answer that is not JSON is no outcome, which the schema refuses just below
            raw = undefined;
        }
        const parsed = ApprovedActionOutcomeSchema.safeParse(raw);
        return parsed.success ? parsed.data : uncertain(`the extension answered something that is not an outcome (${text.slice(0, 200)})`);
    }
    // 400, 401, 404 and 503 are answered before the extension's code runs: nothing was attempted.
    if ([400, 401, 404, 503].includes(answered.status)) {
        return refused(`the extension's backend did not take it (HTTP ${answered.status}: ${text.slice(0, 300)})`);
    }
    return uncertain(`the extension's backend failed while carrying it out (HTTP ${answered.status}: ${text.slice(0, 300)})`);
};

// What the owner's guardrails answer now for each outward action the extension declares, in the words its backend has
// always been handed (`ApprovedPost.actionRules`): one set to never after the yes still refuses.
const actionRulesFor = async (deps: PerformerDeps, extensionId: string): Promise<Readonly<Record<string, string>>> => {
    const { offered } = await deps.outwardActions();
    const own = offered.filter((action) => action.extension === extensionId);
    return Object.fromEntries(
        await Promise.all(own.map(async ({ key }) => [key, admissionOf((await deps.guardrails.resolve("outward.actions", { item: key })).rule)] as const)),
    );
};

// One authorised item to the backend host's door for the extension installed under `extensionId`, whose backend
// answers it; `body` names what it is (`approvalRequestBody`), the action rules read here.
const askBackend = async (
    deps: PerformerDeps,
    extensionId: string,
    body: (actionRules: Readonly<Record<string, string>>) => string,
): Promise<ApprovedActionOutcome> => {
    const signal = AbortSignal.timeout(DOOR_DEADLINE_MS);
    const backend = await heldTarget(deps.extensionBackend, signal);
    if (backend === undefined) {
        return refused(backendDown(deps.extensionBackend));
    }
    const actionRules = await actionRulesFor(deps, extensionId);
    try {
        const answered = await fetch(`http://127.0.0.1:${backend.port}/approvals/${encodeURIComponent(extensionId)}`, {
            method: "POST",
            headers: { "content-type": "application/json", [BACKEND_HOST_HEADER]: backend.hostToken },
            body: body(actionRules),
            signal,
        });
        return await outcomeOf(answered);
    } catch (error) {
        // Refused only when the host was not listening, so not a byte left; past that, the action may be under way.
        return errnoCode(error instanceof Error ? error.cause : undefined) === "ECONNREFUSED"
            ? refused(`the extension's backend was not listening (${errorMessage(error)})`)
            : uncertain(`the extension's backend did not answer (${errorMessage(error)})`);
    }
};

export const performApprovedAction = async (deps: PerformerDeps, item: PerformedAction, yes: SpentApproval): Promise<ApprovedActionOutcome> => {
    const performer = await performerOf(deps, item.performer.extension);
    if (performer === undefined) {
        return refused(`no enabled extension "${item.performer.extension}" with a backend carries this out`);
    }
    const { action: act } = item.performer;
    if (act !== undefined && (await deps.guardrails.resolve("outward.actions", { item: act })).rule === "never") {
        return refused(`the owner's guardrails refuse ${act} now`);
    }
    return askBackend(deps, performer.id, (actionRules) => {
        const action: ApprovedAction = {
            id: item.id,
            digest: item.performer.digest,
            summary: item.summary,
            details: item.details ?? "",
            approver: yes.approver,
            approvedAt: yes.approvedAt,
            actionRules,
            // (2026-11-28) The person's passkey over exactly this, when they approved it with one.
            ...opt("cosign", yes.cosign),
        };
        return approvalRequestBody({ action });
    });
};

// (2026-11-26) A post whose platform a card of `extensionId` publishes on (post-channels.ts publisherOf), handed to its
// backend's `api.approvals.publish` the same way: only from the executor, after the yes was matched and spent.
export const publishApprovedPost = (deps: PerformerDeps, extensionId: string, item: PublishedPost, yes: SpentApproval): Promise<ApprovedActionOutcome> =>
    askBackend(deps, extensionId, (actionRules) => {
        const post: ApprovedPost = {
            id: item.id,
            platform: item.platform.toLowerCase(),
            content: item.content,
            target: item.target,
            approver: yes.approver,
            approvedAt: yes.approvedAt,
            actionRules,
            ...opt("title", item.title),
        };
        return approvalRequestBody({ post });
    });
