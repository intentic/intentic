import { complianceContract } from "@intentic/sandbox-contract/contracts/compliance.contract";
import { implement } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { noteAudit } from "../audit/audit-http.js";
import { actorOf } from "../auth/principal.js";
import type { Services } from "../composition.js";
import { documentFilename, renderDocument } from "./drafts.js";
import { markdownToDocx } from "./docx.js";
import { type FactsServices, gatherFacts } from "./facts.js";
import { applyPreset, presetPreview } from "./preset.js";
import { reportOf } from "./report.js";

// The data protection page's routes (sandbox-contract compliance.contract.ts): the live report, the documents filled in
// from it, and the public-office preset. Reads gather the facts fresh on every call: the page is opened rarely, and a
// stale answer is the one thing a data protection officer cannot use.

const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export const createComplianceRoutes = (
    services: FactsServices & Pick<Services, "logger" | "composeEnvironment" | "agentWorktrees" | "git">,
) => {
    const i = implement(complianceContract).$context<OrpcContext>();
    // The audit trail records both writes by name (audit/audit-http.ts), with what only the handler knows noted there (which
    // items were applied, which document went out); this keeps the line in the daemon's log too.
    const log = (context: OrpcContext, event: { readonly kind: "preset.applied" | "document.downloaded" } & Record<string, string | readonly string[]>): void =>
        services.logger.info({ compliance: event, actor: actorOf(context.identity, context.principal) }, `compliance: ${event.kind}`);
    return {
        report: i.report.handler(async () => reportOf(await gatherFacts(services))),
        document: i.document.handler(async ({ input, context }) => {
            const facts = await gatherFacts(services);
            const markdown = renderDocument(facts, reportOf(facts), input.kind, input.language);
            const name = documentFilename(input.kind, input.language);
            noteAudit({ target: input.kind, details: { language: input.language, format: input.format } });
            log(context, { kind: "document.downloaded", document: input.kind, language: input.language, format: input.format });
            if (input.format === "docx") {
                return { filename: `${name}.docx`, mediaType: DOCX_TYPE, encoding: "base64" as const, content: markdownToDocx(markdown).toString("base64") };
            }
            return { filename: `${name}.md`, mediaType: "text/markdown; charset=utf-8", encoding: "utf8" as const, content: markdown };
        }),
        preset: i.preset.handler(async () => {
            const facts = await gatherFacts(services);
            return {
                items: presetPreview({
                    settings: facts.settings,
                    privacy: facts.privacy,
                    guardrails: facts.guardrails,
                    nameModel: facts.readers.model,
                    actionKeys: facts.actionKeys,
                }),
            };
        }),
        applyPreset: i.applyPreset.handler(async ({ input, context }) => {
            const [settings, guardrails, status, outward] = await Promise.all([
                services.sandboxSettings.get(),
                services.guardrails.read(),
                services.privacyShield.status(),
                services.outwardActions(),
            ]);
            // The route floors at the owner, so whoever reaches here may change the shield and the guardrails.
            const state = {
                settings,
                privacy: status.policy,
                guardrails: guardrails.guardrails,
                nameModel: status.readers.model,
                actionKeys: outward.offered.map(({ key }) => key),
            };
            const outcome = applyPreset(state, input.items);
            if (outcome.changed.has("settings")) {
                // The applied items again over the settings as they stand when written, so a change saved meanwhile stays.
                await services.sandboxSettings.patch((current) => applyPreset({ ...state, settings: current }, outcome.applied).settings);
            }
            if (outcome.changed.has("guardrails")) {
                // The same over the guardrails.
                await services.guardrails.update((current) => applyPreset({ ...state, guardrails: current }, outcome.applied).guardrails);
            }
            if (outcome.changed.has("privacy")) {
                await services.privacyShield.setPolicy(outcome.privacy);
                // As the privacy route does: the policy decides whether the readers' pack rides the environment.
                try {
                    await services.composeEnvironment();
                } catch (error) {
                    services.logger.warn({ err: error }, "preset saved the privacy policy, but recomposing the environment failed");
                }
            }
            if (outcome.applied.length > 0) {
                noteAudit({ details: { items: outcome.applied } });
                log(context, { kind: "preset.applied", items: outcome.applied });
            }
            return { applied: outcome.applied, skipped: outcome.skipped };
        }),
    };
};
