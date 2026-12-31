import { AsyncLocalStorage } from "node:async_hooks";
import type { AuditAction, AuditActor } from "@intentic/sandbox-contract/schemas/audit";
import { sandboxRouteFor } from "@intentic/sandbox-contract";
import type { ContractRoute } from "@intentic/sandbox-contract/protocol/routes";
import type { Context, Next } from "hono";
import { actorOfRequest, type AppEnv } from "../app-env.js";
import { opt } from "../opt.js";
import { actorOfCaller } from "./audit-actor.js";
import type { AuditService } from "./audit-service.js";

// Which requests the audit trail records, decided in one place by the contract route a request resolves to, so a route
// is audited by being named here rather than by remembering a call in its handler. A handler adds what only it knows
// (which settings changed, the member a grant named) with noteAudit(), and may skip a record (a session renewal).

// Changes, recorded always: who may reach the sandbox and as what, what may leave it, what decides for the agent, and
// what was exported or deleted.
export const AUDITED_CHANGES = new Map<string, AuditAction>([
    ["settings.set", "settings.change"],
    ["settings.patch", "settings.change"],
    ["settings.setAgentDomain", "settings.agent_domain.change"],
    ["settings.adoptRepoChecks", "settings.repo_checks.adopt"],
    ["privacy.setPolicy", "privacy.policy.change"],
    ["privacy.learn", "privacy.vault.learn"],
    ["privacy.forget", "privacy.vault.forget"],
    ["privacy.reveal", "privacy.reveal"],
    ["members.grant", "member.grant"],
    ["members.revoke", "member.remove"],
    ["members.leave", "member.leave"],
    // (2026-12-27) The routes below noted what they changed from the start and nothing recorded it: they were not here.
    ["accessProfiles.save", "access.save"],
    ["accessProfiles.hold", "access.hold"],
    ["accessProfiles.remove", "access.remove"],
    ["services.save", "bot.save"],
    ["services.remove", "bot.remove"],
    ["secrets.set", "secret.set"],
    ["secrets.generate", "secret.generate"],
    ["secrets.remove", "secret.remove"],
    ["secrets.reveal", "secret.reveal"],
    ["secrets.setGate", "secret.gate.set"],
    ["secrets.removeGate", "secret.gate.remove"],
    ["secrets.setHosts", "secret.hosts.set"],
    ["secrets.setPrograms", "secret.programs.set"],
    ["secrets.typeInto", "secret.type"],
    ["secrets.keyringPair", "secret.keyring.pair"],
    ["secrets.setPolicy", "secret.policy.set"],
    ["guardrails.setPosture", "guardrails.posture.set"],
    ["guardrails.setPaymentCap", "guardrails.payment_cap.set"],
    ["guardrails.setPaymentConversationCap", "guardrails.payment_conversation_cap.set"],
    ["guardrails.setUseCase", "guardrails.use_case.set"],
    ["guardrails.clearUseCase", "guardrails.use_case.clear"],
    ["guardrails.setItem", "guardrails.item.set"],
    ["guardrails.clearItem", "guardrails.item.clear"],
    ["backlogs.save", "backlog.save"],
    ["backlogs.pace", "backlog.pace"],
    ["backlogs.answer", "backlog.answer"],
    ["backlogs.remove", "backlog.remove"],
    ["findings.time", "findings.time"],
    ["findings.leave", "findings.leave"],
    ["findings.now", "findings.now"],
    ["blocks.add", "block.add"],
    ["blocks.keep", "block.keep"],
    ["blocks.lift", "block.lift"],
    ["phoneRules.save", "phone.rules.save"],
    ["phoneRules.time", "phone.time.ask"],
    ["phoneRules.answer", "phone.time.answer"],
    ["phoneRules.endTime", "phone.time.end"],
    ["phoneRules.close", "phone.apps.close"],
    ["phoneRules.open", "phone.apps.open"],
    ["phoneRules.recovery", "phone.recovery.read"],
    ["capabilities.add", "capability.add"],
    ["capabilities.remove", "capability.remove"],
    ["capabilities.setSecret", "capability.secret.set"],
    ["capabilities.otp", "capability.otp.read"],
    ["needs.answer", "approval.answer"],
    ["needs.provideSecret", "secret.provide"],
    ["needs.keepSecret", "secret.provide"],
    ["needs.revokeGrant", "grant.revoke"],
    ["safety.setPolicy", "safety.policy.change"],
    ["roles.save", "role.save"],
    ["roles.remove", "role.remove"],
    ["roles.savePrompt", "role.prompt.save"],
    ["roles.saveSkill", "role.skill.save"],
    ["roles.removeSkill", "role.skill.remove"],
    ["approvals.upsert", "approval.decide"],
    ["approvals.remove", "approval.remove"],
    ["approvals.approveHooks", "approval.hooks.approve"],
    ["approvals.dismissHooks", "approval.hooks.dismiss"],
    ["automations.approve", "automation.approve"],
    ["automations.reject", "automation.reject"],
    ["extensions.approve", "extension.approve"],
    ["environment.approve", "environment.approve"],
    ["environment.reject", "environment.reject"],
    ["agent.reply", "card.answer"],
    ["agents.discard", "conversation.discard"],
    ["agents.purge", "conversation.purge"],
    ["agents.breakPolicy", "conversation.break_policy"],
    ["history.restore", "workspace.restore"],
    // A sandbox carried to another of the owner's computers from the editor (sandboxes/editor-move.ts); the CLI's move
    // is recorded by its card.
    ["sandboxMoves.start", "sandbox.move"],
    ["secondHost.name", "sandbox.second"],
    // Handing this sandbox to another one, and taking another's in (copies/): who pressed it, whatever it came to.
    ["copies.offer", "sandbox.copy.offer"],
    ["copies.revoke", "sandbox.copy.revoke"],
    ["copies.start", "sandbox.copy"],
    ["copies.undo", "sandbox.copy.undo"],
    ["system.session", "auth.sign_in"],
    ["POST /system/passkeys/assert", "auth.sign_in"],
    ["POST /system/session/recover", "auth.sign_in_recovery"],
    // A one-time code the machine had made (auth/host/sign-in-code.ts), and its use on another device.
    ["POST /system/session/codes", "auth.sign_in_code"],
    ["POST /system/session/code", "auth.sign_in"],
    ["passkeys.register", "passkey.add"],
    ["passkeys.remove", "passkey.remove"],
    ["passkeys.setPolicy", "passkey.policy.set"],
    ["ports.setPreviewGuard", "preview.guard.set"],
    ["passkeys.mintRecovery", "passkey.recovery.regenerate"],
    ["controlTokens.mint", "token.mint"],
    ["controlTokens.revoke", "token.revoke"],
    ["signIn.revokeSessions", "auth.sessions.revoke"],
    ["POST /system/access/disable", "auth.access.disable"],
    ["bundles.start", "export.bundle.create"],
    ["bundles.remove", "export.bundle.delete"],
    ["bundles.ticket", "export.bundle.download"],
    ["workspace.downloadTicket", "export.workspace.download"],
    // A file on one of the owner's computers, previewed or saved from the editor (hosts/files/); the bytes behind the
    // ticket are never recorded here, since a player asks for dozens of windows of one take.
    ["computerFiles.ticket", "file.computer.open"],
    // "Send to…" (sends/): which files, and where they went.
    ["sends.start", "file.send"],
    ["definition.publishWorkspace", "definition.publish"],
    ["share.create", "share.create"],
    ["share.update", "share.update"],
    ["share.remove", "share.remove"],
    // Shared links (share-links/): the same subject, "Shared links", as the `share` calls older editors make of them.
    ["shareLinks.create", "share.link.create"],
    ["shareLinks.update", "share.link.update"],
    ["shareLinks.settings", "share.link.settings"],
    ["shareLinks.remove", "share.link.remove"],
    ["public.publish", "public.publish"],
    ["public.unpublish", "public.unpublish"],
    ["audit.export", "audit.export"],
    // The data protection page: the public-office preset changes settings and the privacy shield together, and a
    // document a data protection officer downloads is an export of how the sandbox is set up.
    ["compliance.applyPreset", "compliance.preset.apply"],
    ["compliance.document", "export.compliance.document"],
    // A member confirming the AI notice is the record an office shows for the AI Act's literacy duty (Art. 4).
    ["settings.confirmAiLiteracy", "ai_notice.confirm"],
]);

// Reads, recorded only while `settings.audit.recordReads` is on: each is a page someone opened.
export const AUDITED_READS = new Map<string, AuditAction>([
    ["agents.transcript", "conversation.read"],
    ["sessions.get", "conversation.read"],
    ["workspace.file", "file.read"],
    ["GET /workspace/raw", "file.read"],
    // Opening a shown page's video or audio; the ranged stream behind the ticket is never recorded, a player asks for
    // dozens of windows of one take.
    ["pages.mediaTicket", "page.media.read"],
    ["activity.list", "activity.read"],
    ["audit.list", "audit.read"],
    ["audit.verify", "audit.verify"],
    ["compliance.report", "compliance.read"],
    ["settings.aiLiteracyConfirmations", "ai_notice.confirmations.read"],
]);

type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };

// What a handler adds to its request's record.
export interface AuditNote {
    actor?: AuditActor;
    target?: string;
    details?: Record<string, Json>;
    // This request records nothing (a renewal rather than a sign-in).
    skip?: boolean;
}

const notes = new AsyncLocalStorage<AuditNote>();

// Adds to the record of the request being served; does nothing outside an audited request, so a handler calls it
// without knowing whether its route is audited.
export const noteAudit = (note: AuditNote): void => {
    const current = notes.getStore();
    if (current !== undefined) {
        Object.assign(current, note, opt("details", note.details && { ...current.details, ...note.details }));
    }
};

// The `{param}`s of a route template filled from the request path, joined: `/agents/{id}/discard` → the id.
const pathTarget = (template: string, path: string): string | undefined => {
    const wanted = template.split("/");
    const got = path.split("/");
    const values = wanted.flatMap((part, index) => (part.startsWith("{") ? [decodeURIComponent(got[index] ?? "")] : []));
    return values.length === 0 ? undefined : values.join("/");
};

const QUERY_TARGETS = ["path", "id", "conversationId", "subject", "key"];

const targetOf = (c: Context<AppEnv>, template: string): string | undefined =>
    pathTarget(template, c.req.path) ?? QUERY_TARGETS.map((key) => c.req.query(key)).find((value) => value !== undefined && value !== "");

const outcomeOf = (status: number): "ok" | "refused" | undefined => {
    if (status < 400) {
        return "ok";
    }
    return status === 401 || status === 403 ? "refused" : undefined;
};

// An agent's press on one of the editor's own actions (manage/manage-gate.ts), recorded whichever action it was: the gate
// notes which conversation, which action and who allowed it.
const pressedByAgent = (c: Context<AppEnv>, { meta }: Pick<ContractRoute, "meta">): boolean =>
    meta.agent !== undefined && meta.agent !== true && (c.req.header("x-intentic-agent") ?? "") !== "";

// The middleware: placed above authentication so a refused attempt is seen too, reading the caller once the request
// has been served. It never changes the answer and never waits on the write.
export const auditRequests =
    (audit: Pick<AuditService, "record" | "recordsReads">) =>
    async (c: Context<AppEnv>, next: Next): Promise<void> => {
        // A browser asks before it sends a call from another origin, and that question resolves to the route it asks about:
        // until 2026-12-28 each was recorded as the change itself, made by the sandbox, a moment before the person's own.
        const route = c.req.method === "OPTIONS" ? undefined : sandboxRouteFor(c.req.method, c.req.path);
        const action =
            route === undefined
                ? undefined
                : (AUDITED_CHANGES.get(route.name) ?? (pressedByAgent(c, route) ? "agent.press" : audit.recordsReads() ? AUDITED_READS.get(route.name) : undefined));
        if (route === undefined || action === undefined) {
            await next();
            return;
        }
        const note: AuditNote = {};
        await notes.run(note, next);
        const outcome = outcomeOf(c.res.status);
        const actor = actorOfRequest(c);
        // An unauthenticated refusal names nobody; recording it would only record that the internet exists.
        const anonymous = note.actor === undefined && actor.kind !== "person" && actor.kind !== "key";
        if (note.skip === true || outcome === undefined || (outcome === "refused" && anonymous)) {
            return;
        }
        audit.record({
            actor: note.actor ?? actorOfCaller(actor),
            action,
            ...opt("target", note.target ?? targetOf(c, route.path)),
            ...(outcome === "refused" ? { outcome } : {}),
            ...opt("details", note.details),
        });
    };
