import { serialLock } from "@intentic/base/async";
import type { Filing } from "@intentic/sandbox-contract/schemas/filing";
import { LOCAL_DECISION_MODELS, localDecisionModel } from "@intentic/sandbox-contract/models/endpoints/local-decision-models";
import { roleLadder } from "@intentic/sandbox-contract/models/model-setups";
import { askRoleModel, roleModelIsSet, roleModels } from "../agent/models/role-model.js";
import type { Services } from "../composition.js";
import { isDecisionEntry, localModelSource, localModelWeightsPath } from "../endpoints/local-model.js";
import { weightsComing, weightsReady } from "../endpoints/local-model-weights.js";
import type { RoleAsk } from "../engines/role-answer.js";
import { opt } from "../opt.js";
import { withAgentExecution } from "../workload/agent-execution.js";
import type { FilingModels } from "./filing.js";
import { FILING_JOB, FILING_WORDS_JOB, withFilingPlaced } from "./filing-jobs.js";

// WHAT FILING ASKS OF THIS SANDBOX'S JOBS: `file-downloads` where a file goes, and on somebody's press `folder-lines` for words
// about folders. Each runs down the setup it was placed on. The first asks this sandbox's own decision model before the others,
// as every job that takes one does, and it is the one offered.

// How long a model that writes may take over a person's press.
const WRITE_MS = 90_000;

// SAFETY: the list is never empty, and its first is the one the sandbox suggests.
const OFFERED = LOCAL_DECISION_MODELS[0] as (typeof LOCAL_DECISION_MODELS)[number];

const installed = async (services: Services) =>
    (await services.capabilities.list()).flatMap((capability) => (capability.kind === "localmodel" && isDecisionEntry(capability.config) ? [capability] : []))[0];

type Installed = NonNullable<Awaited<ReturnType<typeof installed>>>;

const weightsOf = (services: Services, entry: Installed | undefined): string | undefined => {
    const source = entry === undefined ? undefined : localModelSource(entry.config);
    return source === undefined ? undefined : localModelWeightsPath(services.workspace.root, source);
};

const stateOf = async (services: Services): Promise<Filing["model"]> => {
    const entry = await installed(services);
    const { id, label, weightsBytes } = (entry === undefined ? undefined : localDecisionModel(entry.config.model)) ?? OFFERED;
    const weights = weightsOf(services, entry);
    const isHere = weights !== undefined && (await weightsReady(weights));
    return { id, label, bytes: weightsBytes, state: entry === undefined ? "missing" : isHere ? "ready" : "loading" };
};

export const filingModels = (whole: () => Services): FilingModels => {
    const ask = async <T>(role: typeof FILING_JOB | typeof FILING_WORDS_JOB, asked: RoleAsk<T>, signal: AbortSignal): Promise<T> => {
        const services = whole();
        const { value } = await withAgentExecution(services.agentExecution, { localCwd: services.workspace.root }, (execution) => askRoleModel(services, execution, role, asked, signal));
        return value;
    };
    // One question at a time where this sandbox's own model answers: its server takes one, and a second in its queue would
    // spend its own time waiting. A provider takes several.
    const inTurn = serialLock();
    return {
        state: () => stateOf(whole()),
        isComing: async () => {
            const weights = weightsOf(whole(), await installed(whole()));
            return weights !== undefined && weightsComing(weights);
        },
        wake: () => {
            // a model that does not start is one that does not answer, and the file is not held back past its patience.
            void installed(whole()).then((entry) => (entry === undefined ? false : whole().wakeLocalModel(entry.id))).catch(() => false);
        },
        runsOn: async (on) => {
            const services = whole();
            const settings = await services.sandboxSettings.get();
            const placed = { ...settings, ...opt("roleSetups", on ? undefined : withFilingPlaced(settings)) };
            const chain = await roleModels(services, FILING_JOB, roleLadder(placed, FILING_JOB)).catch(() => []);
            return chain.map(({ provider, model }) => ({ provider, model }));
        },
        decide: async (asked, signal) => {
            const decide = () => ask(FILING_JOB, asked, signal);
            return (await installed(whole())) === undefined ? decide() : inTurn(decide);
        },
        writes: () => roleModelIsSet(whole(), FILING_WORDS_JOB).catch(() => false),
        write: (asked) => ask(FILING_WORDS_JOB, asked, AbortSignal.timeout(WRITE_MS)),
    };
};
