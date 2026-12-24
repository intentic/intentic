import { type AgentProvider, DEFAULT_PROVIDER, type ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { endpointProvider } from "@intentic/sandbox-contract/models/agent-catalog";
import type { ModelRole } from "@intentic/sandbox-contract/models/model-roles";
import { type ModelSource, openingRung, pinnedAccount, readyChain } from "@intentic/sandbox-contract/models/model-pins";
import { NATIVE_PROVIDERS } from "@intentic/sandbox-contract/models/provider-specs";
import { roleLadder } from "@intentic/sandbox-contract/models/model-setups";
import { roleCardLadder } from "@intentic/sandbox-contract/schemas/roles";
import type { Services } from "../../composition.js";
import { declaredSuggestion } from "../../capabilities/extension-inventory/declared-roles.js";
import { failingStreak } from "./role-model-health.js";
import { ladderPinsNow, pinsNow, textPins } from "./role-model.js";
import { rungCapacity, withNamedAccounts } from "./role-model-quota.js";

// Resolves which of a `run` role's pinned models this sandbox can actually start; read once before the session starts,
// since a refusal mid-turn cannot be replayed like the one-shot helper chain. Checks readiness, a named account still
// connected, and the recorded quota only, the same predicate that greys a pin in the settings row.

// No catalogs are read here: an entry on the latest of its line is resolved before this (pinsNow), and pins are then taken
// verbatim (the picker's custom-id escape hatch), so readiness is the only fact needed, and the accounts of a provider an
// entry names one on (withNamedAccounts).
const readinessSources = async (services: Services): Promise<ModelSource[]> => {
    const [ready, capabilities] = await Promise.all([services.providerReadiness(), services.capabilities.list()]);
    return [
        ...NATIVE_PROVIDERS.map((provider) => ({ provider, ready: ready[provider], models: [] })),
        // An endpoint counts ready simply by being installed; no separate connection to check.
        ...capabilities.flatMap((capability) =>
            capability.kind === "endpoint" ? [{ provider: endpointProvider(capability.id), ready: true, models: [] }] : [],
        ),
    ];
};

// Pin this role should open on, or undefined so the caller falls back to its own composer pick; carries the whole pin
// (effort, harness), not just provider/model. A job an extension declares (`pipeline-fix`) resolves by its id like the
// sandbox's own; while the owner has placed no job, its declaration says which setup it runs on (declared-roles.ts).
export const runRoleModel = async (services: Services, role: ModelRole): Promise<ModelPin | undefined> => {
    const settings = await services.sandboxSettings.get();
    const suggested =
        settings.roleSetups === undefined
            ? await declaredSuggestion(services, role, (error) =>
                  services.logger.warn({ err: error, role }, "run role: the installed extensions could not be read, so the job opens on its caller's model"),
              )
            : undefined;
    return pinnedRunModel(services, await ladderPinsNow(services, roleLadder(settings, role, suggested)));
};

// Walks any ordered ladder of pins, whoever wrote it (a setup, or a role or an automation still holding a list of its own); readiness, accounts and quota
// are sandbox facts, not the caller's. An empty ladder answers undefined and the caller decides what that means. The
// pin answered carries the account it names, for the turn to run on (turn-routing.ts).
export const pinnedRunModel = async (services: Services, written: readonly ModelPin[]): Promise<ModelPin | undefined> => {
    if (written.length === 0) {
        return undefined;
    }
    // A setup's ladder was resolved on the way here, and passes through.
    const pinned = await textPins(services, await pinsNow(services, written));
    return headOf(services, readyChain(await withNamedAccounts(services, await readinessSources(services), pinned), pinned));
};

// What a run with no usable pin opens on. Its settings row reads "chat default", and a provider nobody connected is
// no default: a fix pressed on a Z.ai-only sandbox once opened on Claude and failed at once. `preferred` is the chat
// default a pressing browser sent (the daemon holds no chat pick of its own), taken while it can serve; else the
// provider a turn naming none runs on (DEFAULT_PROVIDER) while it can, else the first this sandbox can serve, which on
// most is the only one; undefined when none can, for the caller to refuse in words.
export const unpinnedRunProvider = async (services: Services, preferred?: AgentProvider): Promise<AgentProvider | undefined> => {
    const ready = (await readinessSources(services)).filter((source) => source.ready).map((source) => source.provider);
    return [preferred, DEFAULT_PROVIDER].find((provider) => provider !== undefined && ready.includes(provider)) ?? ready[0];
};

// Said when a run role finds no model at all: no pin that can serve, and no provider connected to fall back to.
export const NO_PROVIDER_CONNECTED = `No AI provider is connected to this sandbox, so there is no model to run this on. Connect one in Setup, then try again.`;

// The pin a role's conversations open on: its job's setup (schemas/roles.ts roleCardLadder), consulted before the turn's
// own job since it is more specific; undefined when the card is gone, on no setup, or every provider there is unavailable.
export const roleRunModel = async (services: Services, actsAs: string | undefined): Promise<ModelPin | undefined> => {
    if (actsAs === undefined) {
        return undefined;
    }
    const card = await services.roles.get(actsAs);
    return card === undefined
        ? undefined
        : pinnedRunModel(services, await ladderPinsNow(services, roleCardLadder(card, await services.sandboxSettings.get())));
};

// The rung the run opens on (the contract's openingRung, which the editor names on the job's button too): the first
// neither the capacity on file calls spent nor the turn ledger shows dying in a row, else the head. A rung naming its
// account is judged on that account alone, both ways (rungCapacity, failingStreak).
const headOf = async (services: Services, chain: readonly ModelPin[]): Promise<ModelPin | undefined> => {
    const now = Date.now();
    const read = await Promise.all(
        chain.map(async (choice) => ({ capacity: await rungCapacity(services, choice, now), streak: await failingStreak(services.usage, choice) })),
    );
    const of = (choice: ModelPin): (typeof read)[number] | undefined => read[chain.indexOf(choice)];
    const head = openingRung(chain, (choice) => of(choice)?.capacity, (choice) => of(choice)?.streak !== undefined);
    for (const choice of chain.slice(0, head === undefined ? 0 : chain.indexOf(head))) {
        const streak = of(choice)?.streak;
        if (streak !== undefined) {
            services.logger.info(
                { provider: choice.provider, model: choice.model, account: pinnedAccount(choice), streak },
                "run role: rung stepped over for a failing streak",
            );
        }
    }
    return head;
};
