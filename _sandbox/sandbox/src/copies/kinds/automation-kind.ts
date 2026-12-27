import { errorMessage } from "@intentic/base/errors";
import { oneLine } from "@intentic/base/one-line";
import { withJobsPlaced } from "@intentic/sandbox-contract/models/model-setups";
import { type Automation, AUTOMATION_JOB_SETUP, automationJob, AutomationSchema, startsAgent } from "@intentic/sandbox-contract/schemas/automations";
import type { CopyNext } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { z } from "zod";
import { automationSetup } from "../../automations/automation-rung.js";
import { doorOf, forgetAutomationJob, refuseInvalidAutomation, removeAutomation, saveAutomation } from "../../automations/automation-save.js";
import { manifestEntry } from "../../automations/automations-store.js";
import { servedModelRoles } from "../../capabilities/extension-inventory/declared-roles.js";
import type { Services } from "../../composition.js";
import { canon } from "../../definition/definition.js";
import { keyedDoorProviders } from "../../extensions/backend/public-door-keys.js";
import { opt } from "../../opt.js";
import type { CopyKind, ListedItem } from "../kind.js";
import { type JobModels, JobModelsSchema, jobModelsKey, jobModelsOf, withoutAccounts } from "./job-models.js";
import { keptAs } from "./kept.js";

// WHAT RUNS BY ITSELF. It arrives switched off, whatever it was there: two sandboxes must not both send the morning mail.
// Left out: its runs and what its check last saw; who made it; the address and key it is called by, since whoever calls
// them reaches the other sandbox (this one makes its own); the messages it is holding for a yes.

const nameOf = (id: string): string => AutomationSchema.shape.id.parse(id.slice("automation:".length));

const DocumentSchema = z.object({ automation: AutomationSchema, models: JobModelsSchema.optional(), wasOn: z.boolean(), withoutKey: z.boolean() });
const BeforeSchema = z.object({ automation: AutomationSchema.optional(), setup: z.string().optional() });

const keyIn = (automation: Automation): string | undefined => automation.webchat?.turnstileSecret || undefined;

const withKey = (automation: Automation, key: string | undefined): Automation => {
    if (automation.webchat === undefined) {
        return automation;
    }
    const { turnstileSecret: _key, ...webchat } = automation.webchat;
    return { ...automation, webchat: { ...webchat, ...opt("turnstileSecret", key) } };
};

// What the owner wrote. Switched on or off, who made it and what the sandbox did to it are each sandbox's own; the models it
// runs on travel beside it.
const travelling = (record: Automation): Automation => {
    const { createdBy: _by, quarantined: _mark, setup: _setup, models: _models, account: _account, ...automation } = manifestEntry(record);
    return { ...automation, enabled: false };
};

const modelsOf = (automation: Automation, settings: SandboxSettings): JobModels | undefined => {
    if (!startsAgent(automation)) {
        return undefined;
    }
    return automation.models !== undefined
        ? { pins: withoutAccounts(automation.models), name: automation.id }
        : jobModelsOf(settings, automationJob(automation.id), AUTOMATION_JOB_SETUP);
};

export const automationKind = (services: Services): CopyKind => {
    const kept = keptAs(services, BeforeSchema);

    // What it names that is not here, in the words a save would refuse it with; it is saved all the same, switched off.
    const missing = async (automation: Automation): Promise<string | undefined> => {
        const refused = await refuseInvalidAutomation(services, automation).then(
            () => undefined,
            (failure: unknown) => errorMessage(failure),
        );
        if (refused !== undefined) {
            return refused;
        }
        const signed = automation.trigger.kind === "event" ? automation.trigger.signature?.secret : undefined;
        return signed !== undefined && (await services.sandboxSecrets.get(signed)) === undefined
            ? `the secret ${signed}, which its senders sign with, is not here`
            : undefined;
    };

    const save = async (automation: Automation, models: JobModels | undefined): Promise<boolean> => {
        const onto = models === undefined ? {} : "setup" in models ? { setup: models.setup } : { models: models.pins };
        let placed = true;
        try {
            await saveAutomation(services, { ...automation, ...onto }, undefined);
        } catch (failure) {
            // Only a list of models can have nowhere to go; anything else fails again here.
            if (!("models" in onto)) {
                throw failure;
            }
            await saveAutomation(services, automation, undefined);
            placed = false;
        }
        if (models === undefined && startsAgent(automation)) {
            const known = await servedModelRoles(services);
            await services.sandboxSettings.patch((settings) => ({
                roleSetups: withJobsPlaced(settings, known, [automationJob(automation.id)], () => undefined),
            }));
        }
        return placed;
    };

    const leftToDo = async (
        automation: Automation,
        about: { readonly wasOn: boolean; readonly noKey: boolean; readonly noModels: boolean; readonly fault: string | undefined },
    ): Promise<CopyNext | undefined> => {
        const newAddress = doorOf(automation, await keyedDoorProviders(services)) !== undefined;
        const notes = [
            about.fault === undefined ? undefined : `It needs a change first: ${about.fault}.`,
            about.noKey ? "Its Turnstile secret key did not come: enter it again." : undefined,
            about.noModels ? "There is no room for another model setup here: choose the models it runs on." : undefined,
            newAddress ? "It is called at a new address here: give that to whoever calls it." : undefined,
        ].filter((note) => note !== undefined);
        return about.wasOn || notes.length > 0 ? { kind: "turn-on", ...opt("note", notes.join(" ").slice(0, 300) || undefined) } : undefined;
    };

    return {
        kind: "automation",
        withoutCredentials: true,
        oneAtATime: true,
        list: async ({ fingerprint }) => {
            const [automations, settings] = await Promise.all([services.automations.list(), services.sandboxSettings.get()]);
            return automations.map((automation): ListedItem => ({
                id: `automation:${automation.id}`,
                label: automation.id,
                detail: oneLine(automation.note ?? automation.prompt, 200),
                credentials: keyIn(automation) !== undefined,
                fingerprint: fingerprint(canon(travelling(automation)), canon(jobModelsKey(modelsOf(automation, settings)))),
            }));
        },
        pack: async (id, { credentials }) => {
            const [record, settings] = await Promise.all([services.automations.get(nameOf(id)), services.sandboxSettings.get()]);
            if (record === undefined) {
                throw new Error("This automation is no longer there.");
            }
            const automation = travelling(record);
            const withoutKey = !credentials && keyIn(automation) !== undefined;
            return {
                document: {
                    automation: withoutKey ? withKey(automation, undefined) : automation,
                    ...opt("models", modelsOf(record, settings)),
                    wasOn: record.enabled,
                    withoutKey,
                },
                trees: [],
            };
        },
        place: async (placing) => {
            const { automation, models, wasOn, withoutKey } = DocumentSchema.parse(placing.document);
            const { was, undo } = await kept.before(placing, async () => {
                const [stored, settings] = await Promise.all([services.automations.get(automation.id), services.sandboxSettings.get()]);
                return stored === undefined ? {} : { automation: manifestEntry(stored), ...opt("setup", automationSetup(settings, stored)) };
            });
            // The key that was here goes on for the same widget, and only for it.
            const ours =
                was.automation?.webchat?.turnstileSiteKey === automation.webchat?.turnstileSiteKey && was.automation !== undefined
                    ? keyIn(was.automation)
                    : undefined;
            const arriving = { ...(withoutKey ? withKey(automation, ours) : automation), enabled: false };
            const fault = await missing(arriving);
            const placed = await save(arriving, models);
            return { undo, ...opt("next", await leftToDo(arriving, { wasOn, noKey: withoutKey && ours === undefined, noModels: !placed, fault })) };
        },
        undo: async (id, undo) => {
            const { automation, setup } = await kept.open(id, undo);
            if (automation === undefined) {
                await removeAutomation(services, nameOf(id));
                return;
            }
            await saveAutomation(
                services,
                { ...automation, ...opt("setup", automation.models === undefined ? setup : undefined) },
                automation.createdBy,
            );
            if (setup === undefined) {
                await forgetAutomationJob(services, automation.id);
            }
        },
    };
};
