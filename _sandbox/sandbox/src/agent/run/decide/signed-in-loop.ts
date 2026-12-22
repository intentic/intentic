import { loopsSignInApart, type ProviderSignIns, signedInHarness } from "@intentic/sandbox-contract/models/agent-catalog";
import type { NativeProvider } from "@intentic/sandbox-contract/models/provider-specs";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { KeyedProviderSchema } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import type { Services } from "../../../composition.js";
import type { RoutedTurn } from "../../../seams/turn-starter.js";

/* THE LOOP A SIGN-IN SERVES (2026-12-22). Grok and Kimi Code hold a sign-in per loop: OpenCode's own xAI login, the
   vendor's CLI, the translator's subscription. A turn on Grok's default loop was refused "No Grok account connected"
   while Grok Build or the translator held one, so a chat, a subagent or a job that named no loop could not run on the
   sign-in the owner had just made. The contract's rule decides (agent-catalog.ts signedInHarness), and the editor asks the
   same one, so a chat is drawn on the loop its turn takes.

   Decided at the turn's door (conversation-run.ts, turn-doors.ts `stream`), before anything reads the loop: whether the
   turn enters a namespace, whether it takes steering, which session it continues, and what its conversation records. */

export type SignInDeps = Pick<Services, "providerAccounts"> & { readonly cliProxy: Pick<Services["cliProxy"], "accounts"> };

/** What a provider with a sign-in per loop holds: its own doors' accounts, and the translator's subscriptions for it. */
export const signInsOf = async (services: SignInDeps, provider: NativeProvider): Promise<ProviderSignIns> => {
    const keyed = KeyedProviderSchema.safeParse(provider);
    const [accounts, routed] = await Promise.all([services.providerAccounts(provider), services.cliProxy.accounts()]);
    return { accounts, subscriptions: keyed.success ? routed[keyed.data].length : 0 };
};

const signsInApart = (provider: AgentProvider): provider is NativeProvider => loopsSignInApart(provider);

/** The turn on a loop its provider is signed in for; the same turn where its own loop is, or none is. */
export const withSignedInLoop = async <T extends RoutedTurn>(services: SignInDeps & Pick<Services, "logger">, turn: T): Promise<T> => {
    if (!signsInApart(turn.agent)) {
        return turn;
    }
    try {
        const harness = signedInHarness(turn.agent, turn.harness, await signInsOf(services, turn.agent));
        return harness === turn.harness ? turn : { ...turn, harness };
    } catch (error) {
        // The loop it asked for says what is wrong with its own sign-in.
        services.logger.warn({ err: error, provider: turn.agent }, "sign-ins could not be read, the turn stays on the loop it named");
        return turn;
    }
};
