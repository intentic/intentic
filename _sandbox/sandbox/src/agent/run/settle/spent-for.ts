import { coreModelRole } from "@intentic/sandbox-contract/models/model-roles";
import { AUTOMATION_JOB_PREFIX } from "@intentic/sandbox-contract/schemas/automations";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { ExtensionHost } from "../../../capabilities/extension-inventory/installed-extensions.js";
import type { Services } from "../../../composition.js";
import { extensionThatStarted } from "../../../extensions/runtime/extension-conversations.js";
import { declaredModelRoles } from "../../../capabilities/extension-inventory/declared-roles.js";

// WHAT A TURN'S SPEND WAS FOR (2026-12-14), stamped on its ledger row (usage.ts `job`, `extension`) so the owner can see
// what each job and each extension spent. The job is the one routing reads (turn-routing.ts). The extension is the one
// that opened its conversation at POST /agent (extension-conversations.ts), else, for a run whose job an extension
// declares (`contributes.modelRoles`), that extension: main's fix agent runs the pipelines extension's `pipeline-repair`
// without the extension having opened anything. The sandbox's own jobs are nobody's, an automation's among them
// (`automation-<id>`, which no extension declares). A record that cannot be read names none: it costs the row its
// attribution, never the turn its settle.

export type SpentForDeps = ExtensionHost & Pick<Services, "logger">;

/** The job a turn ran, any job's id (`job`) winning over the closed list (`runRole`); undefined for a person's turn. */
export const jobOf = (turn: Pick<AgentTurn, "job" | "runRole">): string | undefined => turn.job ?? turn.runRole;

/** The extension (publisher.name) the turn was spent for, or undefined for the sandbox's own work. */
export const extensionSpentFor = async (services: SpentForDeps, turn: Pick<AgentTurn, "conversationId" | "job" | "runRole">): Promise<string | undefined> => {
    const { conversationId } = turn;
    const job = jobOf(turn);
    try {
        const opened = conversationId === undefined ? undefined : await extensionThatStarted(services.config.historyRoot, conversationId);
        if (opened !== undefined || job === undefined || coreModelRole(job) !== undefined || job.startsWith(AUTOMATION_JOB_PREFIX)) {
            return opened;
        }
        return (await declaredModelRoles(services)).find((role) => role.id === job)?.extension;
    } catch (error) {
        services.logger.warn({ err: error, conversationId, job }, "usage: the extension a turn was spent for could not be read");
        return undefined;
    }
};
