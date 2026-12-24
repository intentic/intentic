import { extensionIdOf } from "@intentic/extension-manifest";
import {
    contributedModelRole,
    coreModelRole,
    coreModelRoleEntries,
    type ModelRole,
    type ModelRoleEntry,
    type PresetSetup,
    type WornRole,
} from "@intentic/sandbox-contract/models/model-roles";
import { roleSetupId, type SetupSettings, withPlacements } from "@intentic/sandbox-contract/models/model-setups";
import { oneLine } from "@intentic/base/one-line";
import { type Automation, AUTOMATION_JOB_SETUP, automationJob, startsAgent } from "@intentic/sandbox-contract/schemas/automations";
import { type Role, roleJob } from "@intentic/sandbox-contract/schemas/roles";
import { jobOnLadder } from "@intentic/sandbox-contract/state/fixes/job-on-ladder";
import { installedExtensions, type ExtensionHost, type InstalledExtension } from "../../capabilities/extension-inventory/installed-extensions.js";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";

// (2026-11-26) THE JOBS A MODEL SETUP CAN BE CHOSEN FOR: the sandbox's own (the contract's table), then the jobs each
// installed extension declares (`contributes.modelRoles`), read off the inventory as the watch kinds are. The settings page
// lists them (`GET /settings/model-roles`), and a run naming an extension's job resolves its suggested setup from here
// while the owner has placed none. One declaration per id: the sandbox's own wins, then the first installed, an enabled
// one over a switched-off one. An extension that is off keeps its jobs listed, switched off, so a page placing jobs
// keeps the owner's choice for them and a run core still starts by id (main's fix agent, `pipeline-repair`) still reads it.

/** Every job, the sandbox's own first, then each installed extension's in inventory order. */
export const modelRolesOf = (installed: readonly InstalledExtension[]): ModelRoleEntry[] => {
    const roles = new Map<string, ModelRoleEntry>(coreModelRoleEntries().map((role) => [role.id, role]));
    for (const extension of installed) {
        for (const declared of extension.manifest.contributes?.modelRoles ?? []) {
            const earlier = roles.get(declared.id);
            const replaces = earlier === undefined || (earlier.extension !== undefined && !earlier.enabled && extension.enabled);
            if (replaces) {
                roles.set(declared.id, contributedModelRole(declared, extensionIdOf(extension.manifest), extension.enabled));
            }
        }
    }
    return [...roles.values()];
};

export const declaredModelRoles = async (host: ExtensionHost): Promise<ModelRoleEntry[]> => modelRolesOf(await installedExtensions(host));

// (2026-12-20) AN AUTOMATION THAT STARTS A NEW AGENT IS A JOB too, listed after the sandbox's own and the extensions' and
// placed on a rung of the model ladder like them, so it runs on that rung's models in order, sharing its fallbacks with
// every job there. Until then each automation named its own list of models, which nobody saw beside the rest and which
// went stale one automation at a time.

// The Automations extension, which lists and edits them: the page marks a job by the extension it belongs to.
const AUTOMATIONS_EXTENSION = "intentic.automations";

// The first line of what it is told, when it carries no note of its own: what the chip's panel says it does.
const BLURB_MAX = 200;
const blurbOf = (automation: Pick<Automation, "note" | "prompt">): string => {
    const line = (automation.note ?? automation.prompt).split("\n").find((text) => text.trim() !== "") ?? automation.prompt;
    return oneLine(line, BLURB_MAX);
};

type JobOf = Pick<Automation, "id" | "note" | "prompt" | "target">;

/** The job one automation's new agents run as, as the Jobs page lists it; undefined for one that starts none. */
export const automationModelRole = (automation: JobOf): ModelRoleEntry | undefined =>
    startsAgent(automation)
        ? {
              id: automationJob(automation.id),
              label: automation.id,
              blurb: blurbOf(automation),
              kind: "run",
              icon: "clock",
              setup: AUTOMATION_JOB_SETUP,
              extension: AUTOMATIONS_EXTENSION,
              enabled: true,
          }
        : undefined;

/**
 * Every job, as served: the sandbox's own and its extensions' first, then one per automation that starts a new agent. An
 * id already taken keeps its holder, so an automation can never move a job it does not own.
 */
export const withAutomationJobs = (roles: readonly ModelRoleEntry[], automations: readonly JobOf[]): ModelRoleEntry[] => {
    const taken = new Set(roles.map((role) => role.id));
    const jobs = automations.flatMap((automation) => {
        const job = automationModelRole(automation);
        if (job === undefined || taken.has(job.id)) {
            return [];
        }
        taken.add(job.id);
        return [job];
    });
    return [...roles, ...jobs];
};

// What a job is read against: the installed extensions, and the automations.
export type JobsHost = ExtensionHost & Pick<Services, "automations">;

/** Every job the Jobs page places: the declared ones, then one per automation that starts a new agent. */
export const servedModelRoles = async (host: JobsHost): Promise<ModelRoleEntry[]> => {
    const declared = await declaredModelRoles(host);
    return withAutomationJobs(declared, await host.automations.list());
};

/** Whether the owner keeps a job on a rung of the model ladder, which is what lets the sandbox start it with nobody pressing. */
export const startsUnasked = async (host: JobsHost & Pick<Services, "sandboxSettings">, job: ModelRole): Promise<boolean> =>
    jobOnLadder(withPlacements(await host.sandboxSettings.get(), await servedModelRoles(host)), job);

/**
 * (2026-12-23) The roles as the Jobs page lists them, each with the setup its conversations open on now. Not among the
 * jobs above, and never in the list a placement writes down (`known`): a role is suggested no setup, so in a sandbox that
 * never placed its jobs it is on none. An id a job already holds keeps its holder, as an automation's does.
 */
export const wornRoles = (settings: SetupSettings, cards: readonly Role[], jobs: readonly Pick<ModelRoleEntry, "id">[]): WornRole[] => {
    const taken = new Set(jobs.map((job) => job.id));
    return cards.flatMap((card) => {
        const id = roleJob(card.id);
        return taken.has(id) ? [] : [{ id, role: card.id, label: card.label ?? card.id, ...opt("brief", card.brief), ...opt("on", roleSetupId(settings, id)) }];
    });
};

/**
 * The setup a job is suggested, by id: the sandbox's own job's from its table, an extension's from its declaration, or
 * undefined for a job nobody declares. An inventory that cannot be read suggests nothing rather than failing the run,
 * which then opens on its caller's model as a run on no setup does; `unread` hears why. An automation's job is never
 * asked here: its fire walks its rung itself (automations/fire/wake-model.ts).
 */
export const declaredSuggestion = async (host: ExtensionHost, role: ModelRole, unread: (error: Error) => void): Promise<PresetSetup | undefined> => {
    const own = coreModelRole(role);
    if (own !== undefined) {
        return own.setup;
    }
    const declared = await declaredModelRoles(host).catch((error: Error) => {
        unread(error);
        return [];
    });
    return declared.find((entry) => entry.id === role)?.setup;
};
