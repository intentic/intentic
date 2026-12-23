import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { KeyedProviderSchema } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import type { Services } from "../../composition.js";
import { windowPeriod, windowsOf } from "@intentic/sandbox-contract/models/plan-pools";
import type { UsageWindow } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { accountLimitReset } from "../../usage/account-usage.js";
import { fleetCapacityOf, type ServiceabilityDeps } from "../../usage/serviceability/serviceability.js";

// Tries the account's own snapshot first (native Claude, filed per account), then the per-model pool across a routed
// provider's accounts, since a routed turn is bound to none: the daemon's gateway places each of its requests on one
// that can serve (translator-gateway.ts). Never throws; `undefined` is a real answer: some providers (Cursor, Devin)
// publish no readable quota, and a reset is withheld while any account still has headroom.
// The reset of the pool a refusal named by its length ("your 5-hour usage limit"), off a reading of the account, or of
// any of a routed provider's accounts (the soonest, since the gateway places the next request on whichever reopens
// first). The pool may not read full yet, since a reading freezes before the pool empties; the vendor's sentence is what
// says it did.
const namedPoolReset = (windows: readonly UsageWindow[], period: number, nowSeconds: number): number | undefined =>
    windows
        .filter((window) => windowPeriod(window)?.seconds === period && window.resetsAt !== undefined && window.resetsAt > nowSeconds)
        .reduce<number | undefined>((soonest, window) => (soonest === undefined || (window.resetsAt ?? soonest) < soonest ? window.resetsAt : soonest), undefined);

const periodReset = async (params: { readonly services: ServiceabilityDeps; readonly provider: AgentProvider; readonly account: string | undefined; readonly period: number }) => {
    const { services, provider, account, period } = params;
    const nowSeconds = Date.now() / 1000;
    const routed = KeyedProviderSchema.safeParse(provider);
    if (routed.success) {
        // allow(silent-catch): this answers "when", never throws; an unreadable translator leaves the snapshot to answer.
        const accounts = (await services.cliProxy.accounts().catch(() => undefined))?.[routed.data] ?? [];
        return namedPoolReset(
            accounts.flatMap((row) => windowsOf(row.usage)),
            period,
            nowSeconds,
        );
    }
    if (account === undefined) {
        return undefined;
    }
    // allow(silent-catch): this answers "when", never throws; an unreadable usage file leaves the snapshot to answer.
    const usage = (await services.accountUsage.read().catch(() => undefined))?.[account];
    return namedPoolReset(windowsOf(usage), period, nowSeconds);
};

export const limitReopensAt = async (params: {
    // What the readings and the verdict are read from; the resume pass's reading of a held turn passes no more.
    readonly services: ServiceabilityDeps;
    readonly provider: AgentProvider;
    readonly model: string | undefined;
    readonly account: string | undefined;
    // The length of the pool the refusal's sentence named, in seconds; its reset is the answer where a reading has it.
    readonly period?: number | undefined;
}): Promise<number | undefined> => {
    const { services, provider, model, account } = params;
    if (params.period !== undefined) {
        const named = await periodReset({ services, provider, account, period: params.period });
        if (named !== undefined) {
            return named;
        }
    }
    const stored = await accountLimitReset(services.accountUsage, account, model === undefined || model === "" ? undefined : { id: model }).catch(
        () => undefined,
    );
    if (stored !== undefined) {
        return stored;
    }
    if (!KeyedProviderSchema.safeParse(provider).success || model === undefined || model === "") {
        return undefined;
    }
    // allow(silent-catch): this answers "when", never throws; an unreadable verdict leaves nothing to say.
    const capacity = await fleetCapacityOf(services, provider, { id: model }).catch(() => undefined);
    return capacity?.kind === "spent" ? capacity.reopensAt : undefined;
};

/* THE SANDBOX'S OWN STANDING WORD ON A SPENT POOL. A refusal can name no instant (Codex hands over a 429 it was waiting
   out inside the turn, saying only "rate limit") while the pool it hit was refused minutes earlier, in the provider's
   own words, until a stated time: two turns on one Codex account were held with no reset and nothing to book them by,
   two minutes after a sibling on the same model was told "try again at 1:53 PM" (2026-10-19). Where nothing else knows
   when the pool reopens, the refusals on file for this provider's model (and account, where they name one) say it, the
   latest while still ahead. Never throws; undefined where none stands. */
export const standingReopensAt = async (params: {
    readonly services: Pick<Services, "providerRefusals">;
    readonly provider: AgentProvider;
    readonly model: string | undefined;
    readonly account: string | undefined;
    readonly now?: number;
}): Promise<number | undefined> => {
    const { services, provider, account } = params;
    const model = params.model === undefined || params.model === "" ? undefined : params.model;
    const nowSeconds = (params.now ?? Date.now()) / 1000;
    // A routed turn's own refusal is filed under no account (classify-failure.ts refusingAccount), whatever label rides
    // as the turn's account. One naming an account is that account's pool: the gateway's (translator-gateway.ts), read
    // through the fleet's verdict (limitReopensAt), or a native account other than this turn's.
    const routed = KeyedProviderSchema.safeParse(provider).success;
    // allow(silent-catch): this answers "when", never throws; an unreadable file leaves nothing standing.
    const refusals = (await services.providerRefusals.onFile().catch(() => undefined))?.[provider] ?? [];
    const filed = refusals
        .filter(
            (refusal) =>
                refusal.kind === "limit" &&
                (refusal.account === undefined || (!routed && refusal.account === account)) &&
                (refusal.model === undefined || refusal.model === model),
        )
        .flatMap((refusal) => (refusal.resetsAt === undefined || refusal.resetsAt <= nowSeconds ? [] : [refusal.resetsAt]));
    return filed.length === 0 ? undefined : Math.max(...filed);
};

/** When a spent pool reopens by everything the sandbox holds: a reading (limitReopensAt), else its standing word. */
export const knownReopensAt = async (params: Parameters<typeof limitReopensAt>[0] & { readonly now?: number }): Promise<number | undefined> =>
    (await limitReopensAt(params)) ?? (await standingReopensAt(params));
