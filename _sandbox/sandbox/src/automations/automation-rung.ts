import { type Automation, AUTOMATION_JOB_SETUP, automationJob, startsAgent } from "@intentic/sandbox-contract/schemas/automations";
import {
    isPresetSetup,
    MODEL_SETUPS_MAX,
    type ModelSetup,
    type PlacedJob,
    roleSetupId,
    samePins,
    type SetupSettings,
    setupForPins,
    storedSetup,
    withJobsPlaced,
} from "@intentic/sandbox-contract/models/model-setups";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";

/* (2026-12-20) WHERE AN AUTOMATION'S NEW AGENTS RUN: its job (automationJob) on a rung of the model ladder, kept with the
   Jobs page's placements (`roleSetups`) and resolved there like any job's, so its models are named once and shared with
   every job on the rung. Until then each automation carried its own list of models, edited in the Automations view
   alone; a list still sent (an older editor, `automations propose --model`) is moved onto a rung here, the one already
   holding exactly it or a new one named after the automation, and one stored before moved the same way as the daemon
   starts (automation-save.ts moveOwnListsOntoRungs). */

/** The rung an automation's job is on now, or undefined while it is on none (or starts no agent). */
export const automationSetup = (settings: SetupSettings, automation: Pick<Automation, "id" | "target">): string | undefined =>
    startsAgent(automation) ? roleSetupId(settings, automationJob(automation.id), AUTOMATION_JOB_SETUP) : undefined;

// A list's account (Automation `account`) was read only while every entry named its provider: kept on each entry that
// names none, where a rung keeps it now.
const withAccount = (pins: readonly ModelPin[], account: string | undefined): ModelPin[] =>
    account === undefined || pins.some((pin) => pin.provider !== pins[0]?.provider)
        ? [...pins]
        : pins.map((pin) => (pin.account === undefined ? { ...pin, account } : pin));

/** The settings fields a save writes, whole, since settings are written whole. */
export interface RungWrite {
    readonly modelSetups: ModelSetup[];
    readonly roleSetups: Record<string, string>;
}

export type RungMove =
    // `write` undefined: the settings stay as they are.
    | { readonly kind: "placed"; readonly automation: Automation; readonly setup: string | undefined; readonly write: RungWrite | undefined }
    // A new list could not move: the ladder holds as many rungs as it may. The save is refused with `reason`.
    | { readonly kind: "full"; readonly reason: string }
    // It names a rung that is not there.
    | { readonly kind: "unknown"; readonly reason: string };

/**
 * Where saving `sent` puts its job, and the automation as stored: without the rung it named (kept with the placements)
 * or the list it carried (moved onto a rung). One that names neither stays where it is, a new one (no `stored`) going
 * on Medium; one that starts no agent is stored as sent, less the rung. A list the ladder has no room for is refused,
 * unless it is the one `stored` already runs on: an edit of something else keeps it, and it runs on it until there is
 * room (`setup` undefined, its list kept). `known` is every job, which a sandbox that never placed its jobs writes down
 * on their suggestions beside this one, so placing it moves nothing else.
 */
export const rungMove = (
    settings: SetupSettings,
    known: readonly PlacedJob[],
    sent: Automation,
    stored: Pick<Automation, "models" | "account"> | undefined,
): RungMove => {
    if (!startsAgent(sent)) {
        const { setup: _named, ...kept } = sent;
        return { kind: "placed", automation: kept, setup: undefined, write: undefined };
    }
    const { setup: named, models, account, ...rest } = sent;
    const job = automationJob(sent.id);
    const now = roleSetupId(settings, job, AUTOMATION_JOB_SETUP);
    let modelSetups = settings.modelSetups;
    let target: string | undefined;
    if (named !== undefined) {
        if (!isPresetSetup(named) && storedSetup(settings, named) === undefined) {
            return { kind: "unknown", reason: `there is no rung of the model ladder called "${named}": name low, medium, high, or one made on Sandbox ▸ Agent ▸ Jobs` };
        }
        target = named;
    } else if (models !== undefined && models.length > 0) {
        const pins = withAccount(models, account);
        const onto = setupForPins(settings, pins, sent.id);
        if (onto === undefined && stored?.models !== undefined && samePins(pins, withAccount(stored.models, stored.account))) {
            const { setup: _none, ...kept } = sent;
            return { kind: "placed", automation: kept, setup: undefined, write: undefined };
        }
        if (onto === undefined) {
            return {
                kind: "full",
                reason: `the model ladder already has ${MODEL_SETUPS_MAX} rungs, so these models cannot get one of their own: name one of its rungs instead (low, medium, high, or one made on Sandbox ▸ Agent ▸ Jobs)`,
            };
        }
        modelSetups = onto.modelSetups;
        target = onto.id;
    } else {
        target = now ?? (stored === undefined ? AUTOMATION_JOB_SETUP : undefined);
    }
    const unchanged = target === now && modelSetups === settings.modelSetups;
    return {
        kind: "placed",
        automation: rest,
        setup: target,
        write: unchanged ? undefined : { modelSetups: [...modelSetups], roleSetups: withJobsPlaced(settings, known, [job], () => target) },
    };
};

/** The placements without a removed automation's job, or undefined when they never named it. */
export const withoutAutomationJob = (settings: SetupSettings, id: string): Record<string, string> | undefined => {
    const job = automationJob(id);
    if (settings.roleSetups?.[job] === undefined) {
        return undefined;
    }
    const { [job]: _gone, ...rest } = settings.roleSetups;
    return Object.fromEntries(Object.entries(rest).flatMap(([role, setup]) => (setup === undefined ? [] : [[role, setup]])));
};
