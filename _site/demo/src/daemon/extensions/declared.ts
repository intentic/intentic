import { contributedModelRole, coreModelRoleEntries, type ModelRoleEntry, type WornRole } from "@intentic/sandbox-contract/models/model-roles";
import { roleSetupId } from "@intentic/sandbox-contract/models/model-setups";
import { AUTOMATION_JOB_SETUP, automationJob, startsAgent } from "@intentic/sandbox-contract/schemas/automations";
import type { OutwardAction } from "@intentic/sandbox-contract/schemas/data-protection";
import { roleJob } from "@intentic/sandbox-contract/schemas/roles";
import { automationsList } from "../../fixture/automations";
import { currentLadder } from "../account/preferences";
import { demoExtensions } from "./extensionList";
import { demoRoles } from "./roles";

// What the installed extensions declare that the sandbox's settings read back: the jobs a model setup is chosen for and
// the outward actions a rule can be written for. Read off the demo's inventory (extensionList.ts) the way the daemon reads
// its own, so a switch on Extensions changes what Agent and Guardrails offer here as it does there.

/**
 * `GET /settings/model-roles`: the sandbox's own jobs, then each installed extension's, then one per automation that
 * starts an agent, as the daemon's agent/models/declared-roles.ts lists them. One declaration per id: the sandbox's own
 * wins, then the first installed, an enabled one over a switched-off one.
 */
export const demoModelRoles = (): ModelRoleEntry[] => {
    const roles = new Map<string, ModelRoleEntry>(coreModelRoleEntries().map((role) => [role.id, role]));
    for (const extension of demoExtensions()) {
        for (const declared of extension.manifest.contributes?.modelRoles ?? []) {
            const earlier = roles.get(declared.id);
            if (earlier === undefined || (earlier.extension !== undefined && !earlier.enabled && extension.enabled)) {
                roles.set(declared.id, contributedModelRole(declared, extension.id, extension.enabled));
            }
        }
    }
    for (const automation of automationsList(Date.now()).filter(startsAgent)) {
        const id = automationJob(automation.id);
        if (!roles.has(id)) {
            const blurb = automation.note ?? automation.prompt.split(`\n`)[0] ?? ``;
            roles.set(id, { id, label: automation.id, blurb, kind: `run`, icon: `clock`, setup: AUTOMATION_JOB_SETUP, extension: `intentic.automations`, enabled: true });
        }
    }
    return [...roles.values()];
};

/** The roles beside them, each with the rung its chats open on, or none while it follows the chat's model. */
export const demoWornRoles = (): WornRole[] =>
    demoRoles.map(({ id, label, brief }) => {
        const job = roleJob(id);
        const on = roleSetupId(currentLadder(), job);
        return { id: job, role: id, label: label ?? id, ...(brief === undefined ? {} : { brief }), ...(on === undefined ? {} : { on }) };
    });

interface DeclaredAction {
    readonly action: string;
    readonly read?: boolean | undefined;
    readonly unruled?: `allow` | `hold` | undefined;
    readonly selfGated?: boolean | undefined;
}

// Whether an action waits for the owner while no rule names it: its `unruled`, or a legacy `selfGated` one's hold
// (@intentic/extension-manifest's commandActionGate, which this package does not depend on).
const holds = (entry: DeclaredAction): boolean => (entry.unruled ?? (entry.selfGated === true ? `hold` : `allow`)) === `hold`;

type DemoExtension = ReturnType<typeof demoExtensions>[number];
type Capability = NonNullable<NonNullable<DemoExtension[`manifest`][`contributes`]>[`capabilities`]>[number];

// The cli cards the enabled extensions contribute, each with the extension it came from; the first to contribute a
// card id is the one read, as for every other part of a card.
const cliCards = (): { readonly card: Capability; readonly extension: string }[] => {
    const cards = new Map<string, { readonly card: Capability; readonly extension: string }>();
    for (const extension of demoExtensions().filter((candidate) => candidate.enabled)) {
        for (const card of extension.manifest.contributes?.capabilities ?? []) {
            if (card.kind === `cli` && !cards.has(card.id)) {
                cards.set(card.id, { card, extension: extension.id });
            }
        }
    }
    return [...cards.values()];
};

// One card's actions that are more than a read, each under the card's id.
const offeredBy = (card: Capability, extension: string): OutwardAction[] => {
    const declared: readonly DeclaredAction[] = card.kind === `cli` ? [...(card.broker?.actions ?? []), ...(card.commandActions ?? [])] : [];
    return declared
        .filter((entry) => entry.read !== true)
        .map((entry) => {
            const key = `${card.id}.${entry.action}`;
            return holds(entry) ? { key, extension, unruled: `hold` as const } : { key, extension };
        });
};

/**
 * `GET /settings/outward-actions`: every action the enabled extensions' cli cards declare that is more than a read, once
 * each, as the daemon's capabilities/broker/outward-actions.ts offers them.
 */
export const demoOutwardActions = (): OutwardAction[] => {
    const offered = new Map<string, OutwardAction>();
    for (const action of cliCards().flatMap(({ card, extension }) => offeredBy(card, extension))) {
        if (!offered.has(action.key)) {
            offered.set(action.key, action);
        }
    }
    return [...offered.values()];
};
