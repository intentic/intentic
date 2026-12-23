import type { AgentTurn, ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { AUTOMATION_JOB_SETUP, automationJob } from "@intentic/sandbox-contract/schemas/automations";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { roleLadder } from "@intentic/sandbox-contract/models/model-setups";
import { ladderPinsNow, pinsNow, textPins } from "../../agent/models/role-model.js";
import { pinnedRunModel } from "../../agent/models/run-role-model.js";
import type { Services } from "../../composition.js";
import type { AutomationRecord } from "../automations-store.js";
import type { TurnStream } from "./fire-options.js";

// WHICH MODEL A WAKE THAT STARTS A NEW AGENT RUNS ON (run-fire.ts), chosen before anything is spent or written down.

// Resolved model pin as turn fields (model, effort, thinking, fast, harness); an unpinned knob stays absent. Named
// return type, not Partial<AgentTurn>, so spreading it can't re-answer conversationId.
export const pinFields = (
    pin: ModelPin,
): Pick<Required<AgentTurn>, "agent" | "model"> & Partial<Pick<AgentTurn, "effort" | "thinking" | "fast" | "harness">> => ({
    agent: pin.provider,
    model: pin.model,
    ...(pin.effort !== undefined ? { effort: pin.effort } : {}),
    ...(pin.thinking !== undefined ? { thinking: pin.thinking } : {}),
    ...(pin.fast !== undefined ? { fast: pin.fast } : {}),
    ...(pin.harness !== undefined ? { harness: pin.harness } : {}),
});

// Whether a rung's runtime keeps a turn to its tool list (AgentCapabilities.toolAllowlist); a rung naming no loop runs on
// its provider's own.
const keepsToolList = (rung: ModelPin): boolean => capabilitiesOf(rung.provider, rung.harness ?? "native").toolAllowlist;

// The models a wake may run on, best first: its job's rung on the model ladder (automation-rung.ts), as that rung stands
// now, a preset worked out from what is connected. A record still holding a list of its own, which could not move onto a
// rung when the ladder was full, runs on that list as before. Less a decision model, which a rung may hold for other jobs.
const wakeLadder = async (services: Services, automation: AutomationRecord): Promise<readonly ModelPin[]> =>
    textPins(
        services,
        automation.models !== undefined
            ? await pinsNow(services, automation.models)
            : await ladderPinsNow(services, roleLadder(await services.sandboxSettings.get(), automationJob(automation.id), AUTOMATION_JOB_SETUP)),
    );

/** What a wake opens a conversation on that is not its own to run (watch/assistant-target.ts); undefined when nothing can serve. */
export const wakePin = async (services: Services, automation: AutomationRecord): Promise<ModelPin | undefined> => {
    const ladder = await wakeLadder(services, automation);
    const [only, ...rest] = ladder;
    return rest.length === 0 ? only : ((await pinnedRunModel(services, ladder)) ?? only);
};

// What a wake runs on: the rung it opens on, and the rungs behind it a spent allowance moves it onto (wake-fallback.ts).
export interface WakeModel {
    readonly pin: ModelPin;
    readonly ladder: readonly ModelPin[];
}

// Walks the automation's ladder for the first rung this sandbox can run; undefined means no wake, already recorded. A
// ladder with nothing to run on is an `error` run, counted toward the failure streak.
export const wakeModel = async (
    services: Services,
    automation: AutomationRecord,
    stream: TurnStream | undefined,
    allowedTools: readonly string[] | undefined,
): Promise<WakeModel | undefined> => {
    const configured = await wakeLadder(services, automation);
    const own = automation.models !== undefined;
    // A fire held to a tool list runs only on a rung whose runtime checks every call against it; any other rung would
    // run with its whole toolbox, so it is passed over here rather than refused at the door after a model was spent on
    // choosing it.
    const ladder = allowedTools === undefined ? configured : configured.filter(keepsToolList);
    const refuse = async (reason: string): Promise<undefined> => {
        await services.automations.recordRun(automation.id, { at: Date.now(), outcome: "error", detail: reason });
        stream?.failed(reason);
        return undefined;
    };
    if (allowedTools !== undefined && configured.length > 0 && ladder.length === 0) {
        return refuse(
            own
                ? "This automation may use only the tools on its list, and none of its models runs on a loop that can hold a turn to one: pin a model that runs on the Claude Code loop, or take the tool list off."
                : "This automation may use only the tools on its list, and no model on its rung runs on a loop that can hold a turn to one: put it on a rung with a model on the Claude Code loop, or take the tool list off.",
        );
    }
    // Its job on no rung, or on one with no models: nothing is chosen for it, since work nobody watches spends a real allowance.
    if (ladder.length === 0) {
        return refuse(
            "This automation starts a new agent, but its job is on no rung of the model ladder, or on one with no models: put it on one in Sandbox ▸ Agent ▸ Jobs, or point it at a conversation or a notification.",
        );
    }
    // A single-rung ladder fires as configured regardless: no next entry, and automations have no floor to fall to.
    const [only, ...rest] = ladder;
    if (only !== undefined && rest.length === 0) {
        return { pin: only, ladder };
    }
    const pin = await pinnedRunModel(services, ladder);
    if (pin !== undefined) {
        return { pin, ladder };
    }
    return refuse(
        own
            ? "This automation's models are all on providers this sandbox cannot reach right now: connect one of them, or pin a model it can run."
            : "Every model on this automation's rung is on a provider this sandbox cannot reach right now: connect one of them, or move it to another rung in Sandbox ▸ Agent ▸ Jobs.",
    );
};
