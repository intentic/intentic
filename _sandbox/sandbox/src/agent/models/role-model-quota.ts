import type { FleetCapacity } from "@intentic/sandbox-contract/models/plan-pools";
import { type ModelChoice, type ModelSource, pinnedAccount, rungAccounts, rungModel } from "@intentic/sandbox-contract/models/model-pins";
import { renewsInWords } from "@intentic/sandbox-contract/models/model-offer";
import type { Services } from "../../composition.js";
import { accountFactsOf, fleetCapacityOf } from "../../usage/serviceability/serviceability.js";

// Reads a rung's capacity on file instead of discovering it by asking and being refused: a rung no connected account can
// serve is stepped over, judged by the one rule the spawn listing, the account rows and the picker read (fleetCapacityOf),
// so a gate never refuses what the listing offers, nor lets through what it calls spent. Only ever says spent —
// undefined means nothing on file blocks the call. A rung naming its account (a setup entry's `account`) is judged on
// that account alone: spent or blocked, it is stepped over whatever room the provider's other accounts have.

export interface SpentRung {
    // Sentence shown to the user in the landing report: names the allowance and when it reopens.
    readonly reason: string;
    readonly reopensAt?: number;
}

const spentSentence = (subject: string, pool: string | undefined, reopensAt: number | undefined, now: number): string => {
    const allowance = pool === undefined ? `allowance` : `${pool} allowance`;
    const renews = reopensAt === undefined ? `` : `, renews ${renewsInWords(reopensAt, now)}`;
    return `${subject} out of ${allowance}${renews}.`;
};

/** A rung's capacity on file, or undefined where the read failed: a failed lookup never fails the helper, it asks. */
export const rungCapacity = async (services: Services, choice: ModelChoice, now: number = Date.now()): Promise<FleetCapacity | undefined> =>
    // allow(silent-catch): a failed quota lookup should not fail the helper; it falls through to asking normally.
    fleetCapacityOf(services, choice.provider, rungModel(choice), now, rungAccounts(choice)).catch(() => undefined);

// Who a spent rung's sentence names: the account it names by its own name, else the provider's connected accounts.
const spentSubject = async (services: Services, choice: ModelChoice, accounts: number): Promise<string> => {
    const vendor = choice.provider === `claude` ? ` Claude` : ``;
    const named = pinnedAccount(choice);
    if (named !== undefined) {
        // allow(silent-catch): the name is only words in the sentence; the verdict was already read.
        const facts = await accountFactsOf(services, choice.provider).catch(() => []);
        return `The${vendor} account ${facts.find((entry) => entry.account === named)?.label ?? named} is`;
    }
    return accounts === 1 ? `The connected${vendor} account is` : `All ${accounts} connected${vendor} accounts are`;
};

// Whether a rung is known-spent; undefined means ask it.
export const spentRung = async (services: Services, choice: ModelChoice, now: number = Date.now()): Promise<SpentRung | undefined> => {
    const capacity = await rungCapacity(services, choice, now);
    if (capacity?.kind !== "spent") {
        return undefined;
    }
    return {
        reason: spentSentence(await spentSubject(services, choice, capacity.accounts), capacity.pool, capacity.reopensAt, now),
        ...(capacity.reopensAt === undefined ? {} : { reopensAt: capacity.reopensAt }),
    };
};

/**
 * The sources a ladder is walked over, with each provider's connected accounts read in wherever one of its entries names
 * an account, so readyChain steps over an entry whose account is gone. Read only for those providers, and only once
 * ready: every other list pays nothing. An unreadable list leaves that provider's accounts unjudged (the turn then says
 * what its account does), never the walk refused.
 */
export const withNamedAccounts = async (
    services: Services,
    sources: readonly ModelSource[],
    pins: readonly ModelChoice[],
): Promise<readonly ModelSource[]> => {
    const named = new Set(pins.filter((pin) => pinnedAccount(pin) !== undefined).map((pin) => pin.provider));
    if (named.size === 0) {
        return sources;
    }
    return Promise.all(
        sources.map(async (source) => {
            if (!source.ready || !named.has(source.provider)) {
                return source;
            }
            const facts = await accountFactsOf(services, source.provider).catch((error: Error) => {
                services.logger.warn({ err: error, provider: source.provider }, "role model: the accounts could not be read, so a named account is not checked");
                return undefined;
            });
            return facts === undefined ? source : { ...source, accounts: facts.map((entry) => entry.account) };
        }),
    );
};
