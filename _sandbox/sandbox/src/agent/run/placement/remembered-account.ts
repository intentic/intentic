import { AgentHarnessSchema, type AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { AccountReach } from "../../../secrets/credential-reach.js";
import { offSpentAccount } from "../../providers/accounts/account-placement.js";
import { type AccountRoute, type BlockedAccountDeps, offBlockedAccount } from "../../providers/accounts/blocked-account.js";
import { type PlaceDeps, placementFor, type PlacementDeps } from "../../providers/accounts/placement.js";
import type { CapacityPorts } from "../../../usage/serviceability/capacity-feed.js";
import { routeWithinReach } from "../decide/account-reach.js";

// Where a turn goes that remembers its conversation's account and names none: asked by the turn itself as it is planned
// (turn-facts.ts accountRouteOf), and by a window drawing where it would go before it is sent (usage.placement).

type Remembering = Parameters<typeof offBlockedAccount>[1];

/**
 * Off an account that cannot serve the turn, pinned or not: one its organisation switched off (blocked-account.ts), then
 * one the records call spent (account-placement.ts offSpentAccount). Kept where it can serve.
 */
export const offUnservable = async (deps: BlockedAccountDeps, turn: Remembering): Promise<AccountRoute> => {
    const blocked = await offBlockedAccount(deps, turn);
    return blocked.kind === "keep" ? offSpentAccount(deps, turn) : blocked;
};

// A window asks far more often than a turn runs, and a seat's re-test spends a token and the rationed wait before the
// next one, which is the turn's to spend (claude-seat-check.ts): the question is answered on the mark as it stands.
const UNPROBED: BlockedAccountDeps["claudeSeatCheck"] = { recheck: () => Promise.resolve(false) };

/**
 * The account a turn remembering `account` would run on now, by the turn's own rules and nothing written or probed: that
 * account, unless the turn would be moved off it before it is sent, then the one it would move to, among those the asker
 * may run on (account-reach.ts, as the turn is held to them). With nowhere to go, or verdicts that cannot be read, it is
 * the account itself, whose own refusal then says why. A cold cache's re-placement (account-placement.ts placeCold) is
 * left out: it depends on the conversation, and this answer is the same for every conversation on the account.
 */
export const rememberedPlacement = async (
    services: PlaceDeps,
    provider: AgentProvider,
    model: string | undefined,
    { account, loop, reach }: { readonly account: string; readonly loop?: string | undefined; readonly reach: AccountReach },
): Promise<string> => {
    const harness = AgentHarnessSchema.catch("native").parse(loop ?? "native");
    try {
        const route = await offUnservable({ ...services, claudeSeatCheck: UNPROBED }, { provider, harness, named: undefined, remembered: account, model });
        if (route.kind !== "move") {
            return account;
        }
        const reached = await routeWithinReach(services, reach, { provider, named: undefined, remembered: account, model, free: false }, route);
        return reached.kind === "move" ? reached.to : account;
    } catch (error) {
        services.logger?.warn({ err: error, provider, account }, "placement: the account's state could not be read, so the turn is said to stay on it");
        return account;
    }
};

/** Where a turn would run, as `usage.placement` asks: from the account it remembers where it names one, else placed afresh (placement.ts placementFor). */
export const placementAsked =
    (services: PlacementDeps): NonNullable<CapacityPorts["placementOf"]> =>
    (provider, model, narrow) =>
        narrow?.remembered === undefined
            ? placementFor(services, provider, model, narrow)
            : rememberedPlacement(services, provider, model, { loop: narrow.loop, ...narrow.remembered });
