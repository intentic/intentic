import type { Filing } from "@intentic/sandbox-contract/schemas/filing";
import { LOCAL_DECISION_MODELS, localDecisionModel } from "@intentic/sandbox-contract/models/endpoints/local-decision-models";
import { askRoleModel, roleModelIsSet } from "../agent/models/role-model.js";
import type { Services } from "../composition.js";
import { isDecisionEntry, localModelSource, localModelWeightsPath } from "../endpoints/local-model.js";
import { weightsReady } from "../endpoints/local-model-weights.js";
import type { RoleAsk } from "../engines/role-answer.js";
import { withAgentExecution } from "../workload/agent-execution.js";
import type { FilingModels } from "./filing.js";

// THE TWO MODELS FILING ASKS: this sandbox's own decision model for where a file goes, and on somebody's press the one their
// jobs run on for words about folders.

// How long a model that writes may take over a person's press.
const WRITE_MS = 90_000;

// SAFETY: the list is never empty, and its first is the one the sandbox suggests.
const OFFERED = LOCAL_DECISION_MODELS[0] as (typeof LOCAL_DECISION_MODELS)[number];

const installed = async (services: Services) =>
    (await services.capabilities.list()).flatMap((capability) => (capability.kind === "localmodel" && isDecisionEntry(capability.config) ? [capability] : []))[0];

const stateOf = async (services: Services): Promise<Filing["model"]> => {
    const entry = await installed(services);
    const { id, label, weightsBytes } = (entry === undefined ? undefined : localDecisionModel(entry.config.model)) ?? OFFERED;
    const source = entry === undefined ? undefined : localModelSource(entry.config);
    const isHere = source !== undefined && (await weightsReady(localModelWeightsPath(services.workspace.root, source)));
    return { id, label, bytes: weightsBytes, state: entry === undefined ? "missing" : isHere ? "ready" : "loading" };
};

export const filingModels = (whole: () => Services): FilingModels => {
    const ask = async <T>(role: "file-downloads" | "folder-lines", asked: RoleAsk<T>, signal: AbortSignal): Promise<T> => {
        const services = whole();
        const { value } = await withAgentExecution(services.agentExecution, { localCwd: services.workspace.root }, (execution) => askRoleModel(services, execution, role, asked, signal));
        return value;
    };
    return {
        state: () => stateOf(whole()),
        wake: () => {
            // a model that does not start is one that does not answer, and the file is not held back past its patience.
            void installed(whole()).then((entry) => (entry === undefined ? false : whole().wakeLocalModel(entry.id))).catch(() => false);
        },
        decide: (asked, signal) => ask("file-downloads", asked, signal),
        writes: () => roleModelIsSet(whole(), "folder-lines").catch(() => false),
        write: (asked) => ask("folder-lines", asked, AbortSignal.timeout(WRITE_MS)),
    };
};
