import type { errorMessage } from "@intentic/base/errors";
import type { MintedProvider } from "@intentic/sandbox-contract/models/provider-specs";
import type { Services } from "../../composition.js";
import { forgetAccountState, signInIdentity } from "../../agent/providers/accounts/account-identity.js";
import type { AccountDoor } from "../../agent/providers/provider-module.js";
import { cancelMintedLogin, cancelMintedLoginsFor, completeMintedLogin, mintedLoginStatus, startMintedLogin } from "./minted-login.js";
import { opt } from "../../opt.js";
import { ensureMuseCli } from "../muse/muse-cli.js";

// Whatever an install threw, as errorMessage reads it.
type Thrown = Parameters<typeof errorMessage>[0];

// What a fresh account brings down with it: a Meta key is a Muse Code key, so Meta's own loop's program is fetched as the
// account lands rather than on its first turn. Best-effort: a turn installs it on demand anyway (muse-adapter.ts).
const fetchLoopProgram = (provider: MintedProvider, logger: Services["logger"]): void => {
    if (provider !== "meta") {
        return;
    }
    ensureMuseCli().catch((error: Thrown) => logger.warn({ err: error, provider }, "minted: the Muse Code CLI could not be installed"));
};

// How long a forced list waits for the re-measure it asked for: a person is watching it.
const FORCED_USAGE_WAIT_MS = 9_000;

// A minted provider's account door (agent/provider-module.ts): sign-in ends with the daemon minting the vendor's own
// key, by device poll (Meta) or address-bar redirect (Z.ai). A row carries the account's last reading (minted-usage.ts,
// and what a Muse Code turn said). The catalog is forgotten on every write, since it's cached per connected account's key
// for a minute: without it, a disconnected account would keep offering its old model list, and a turn could resolve
// against it, for the rest of the TTL.
export const mintedAccountDoor =
    (provider: MintedProvider) =>
    (
        services: Pick<Services, "accountUsage" | "minted" | "logger" | "headroom" | "providerRefusals" | "hostHub" | "webextHub">,
    ): AccountDoor => {
        const slice = services.minted[provider];
        // Re-reads accounts' allowance at once, for a person watching their rows: one just signed in, or every one.
        const measure = (account?: string): Promise<void> =>
            services.headroom.refresh({ scope: { providers: [provider], ...opt("account", account) }, maxAgeMs: 0, watched: true, withinMs: FORCED_USAGE_WAIT_MS });
        return {
            start: (variant) =>
                startMintedLogin({
                    provider,
                    ...(variant === undefined ? {} : { variant }),
                    driver: slice.login,
                    store: slice.store,
                    logger: services.logger,
                    onConnected: ({ id }, allowance) => {
                        slice.catalog.forget();
                        fetchLoopProgram(provider, services.logger);
                        if (allowance === undefined) {
                            void measure(id);
                        } else if (allowance.length > 0) {
                            services.headroom
                                .record(provider, id, { groups: [...allowance], measuredAt: Date.now() })
                                .catch((error: Thrown) => services.logger.warn({ err: error, provider }, "minted: the sign-in's usage could not be filed"));
                        }
                    },
                    bridge: services,
                }),
            // Only the redirect shape brings anything back; the mint that follows lands as a row in the list on its
            // own.
            complete: async ({ handshake, redirectUrl }) => {
                if (redirectUrl === undefined || redirectUrl.trim() === "") {
                    throw new Error("Paste the whole address the sign-in landed on.");
                }
                completeMintedLogin({ provider, handshake, redirectUrl });
                return undefined;
            },
            status: (handshake) => mintedLoginStatus(provider, handshake),
            cancel: (handshake) => cancelMintedLogin(provider, handshake),
            // Unforced, what is on file: serviceability lists on every judgement, and each settled turn re-reads its account.
            list: async (force) => {
                if (force) {
                    await measure();
                }
                const [rows, usage] = await Promise.all([slice.store.list(), services.accountUsage.read()]);
                return rows.map((row) => ({ ...row, ...opt("usage", usage[row.id]) }));
            },
            rename: (id, label) => slice.store.rename(id, label),
            identityOf: signInIdentity,
            // A sign-in still in flight dies with the disconnect, or its poll would land a fresh credential into a
            // store the user just cleared minutes later (same reasoning as the translator's codex disconnect).
            forget: async (id) => {
                cancelMintedLoginsFor(provider);
                await Promise.all([slice.store.disconnect(id), forgetAccountState(services, provider, id)]);
                slice.catalog.forget();
            },
        };
    };
