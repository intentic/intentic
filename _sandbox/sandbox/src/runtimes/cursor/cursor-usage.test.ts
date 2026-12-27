import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { unstubbed } from "@intentic/testing";
import { pino } from "pino";
import type { ProviderRefusalStore } from "../../usage/provider-refusals.js";
import type { CursorStore, StoredCursorAccount } from "./accounts/cursor-credentials.js";
import { type CursorPlacementDeps, cursorAccountForTurn } from "./cursor-usage.js";

/* Cursor publishes no allowance, so which account a turn lands on comes from what it has already refused, filed in the
   one refusal ledger. The rule itself is every provider's (agent/providers/accounts/placement.test.ts); this suite pins
   that a refusal stays about the one account and the one model it was given for, and that a named account is obeyed. */

const COMPOSER = `composer-2.5`;

// Accounts one and two, with `one` refused composer; `dead` is connected and expired.
const deps = (): CursorPlacementDeps => {
    const accounts: StoredCursorAccount[] = [
        { id: `one`, apiKey: `key-one`, connectedAt: 0 },
        { id: `two`, apiKey: `key-two`, connectedAt: 1 },
        { id: `dead`, apiKey: `key-dead`, connectedAt: 2, apiKeyExpiresAtMs: 1 },
    ];
    return unstubbed<CursorPlacementDeps>(`services`, {
        cursorStore: unstubbed<CursorStore>(`cursorStore`, { credentials: async () => accounts }),
        providerRefusals: unstubbed<ProviderRefusalStore>(`providerRefusals`, {
            onFile: async () => ({ cursor: [{ at: Date.now(), kind: `limit`, message: `429 You've hit your usage limit.`, account: `one`, model: COMPOSER }] }),
            flapping: async () => new Set<string>(),
        }),
        providerAccounts: async (provider) => (provider === `cursor` ? accounts.map(({ id }): OauthAccount => ({ id, label: id, connectedAt: 0 })) : []),
        logger: pino({ level: `silent` }),
        runnerParent: {},
    });
};

test.each([
    // The fix for the helper that kept landing on the spent account: the model decides which credential serves.
    [`an unnamed turn lands on the account that still has the model asked for`, undefined, COMPOSER, `two`],
    [`a model the spent account was never refused for still runs on it, first-connected as ever`, undefined, `claude-opus-5`, `one`],
    // That choice is the user's, spent allowance and all.
    [`a named account is honoured even when it is the one out of the model`, `one`, COMPOSER, `one`],
    [`a named account that has expired is nobody, not the next row along`, `dead`, COMPOSER, undefined],
])("%s", async (_what, requested, model, placed) => {
    expect((await cursorAccountForTurn(deps(), requested, model))?.id).toBe(placed);
});
