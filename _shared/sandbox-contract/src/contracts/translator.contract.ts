import { procedure } from "../protocol/route-meta.js";
import { z } from "zod";
import { TranslatorAccountsSchema } from "../schemas/providers/plan-limits.js";
import { TranslatorCompleteSchema, TranslatorStartSchema, TranslatorStatusSchema, TranslatorVerificationSchema } from "../schemas/providers/provider-oauth.js";
import { KeyedProviderSchema } from "../schemas/providers/provider-subscriptions.js";
import { OkSchema } from "../schemas/shared.js";

// Routed-provider subscriptions (Sandbox ▸ Agent). The bundled translator (CLIProxyAPI) runs a non-Claude model
// UNDER the Claude Code harness on the user's SUBSCRIPTION, so each provider connects via an OAuth login rather
// than an API key. A provider can hold several accounts side by side (the translator balances across them);
// `accounts` lists what's connected per provider and `disconnect` clears ONE account by its auth-file `name`.
//
// Two login shapes ride one pair of routes. Codex, Grok and Kimi use device authorization: the translator polls
// to completion in the background, so the UI polls the attempt. Google redirects the browser to a loopback
// URL this sandbox can't receive: a device or browser of the owner's catches it where one can (`connect.catchers`),
// otherwise `complete` takes the landing URL pasted back; either way it reaches the translator the same way. `connect.flow` tells the
// card which mechanic it received without inferring it from whether an optional device code happened to exist.
export const translatorContract = {
    accounts: procedure
        .route({
            method: "GET",
            path: "/translator/accounts",
            summary: "Subscriptions connected through the translator",
            description:
                "What is signed in per provider. Each provider can hold several accounts at once, and the translator spreads work across them.",
        })
        .output(TranslatorAccountsSchema),
    connect: procedure
        .route({
            method: "POST",
            path: "/translator/{provider}/connect",
            summary: "Start connecting a subscription",
            description:
                "Begins the sign-in for one provider and says which of the two shapes it is: a code you type into a device page, which finishes by itself in the background, or a redirect whose landing address you hand back afterwards.",
        })
        .input(z.object({ provider: KeyedProviderSchema }))
        .output(TranslatorStartSchema),
    status: procedure
        .route({
            method: "GET",
            path: "/translator/{provider}/connect",
            summary: "Read a subscription connection attempt",
            description:
                "Reports whether this exact sign-in attempt is waiting, completed, or failed. Completion is tied to the attempt rather than a change in account count, because signing in to an existing account replaces its credential in place.",
        })
        .input(z.object({ provider: KeyedProviderSchema, state: z.string().min(1) }))
        .output(TranslatorStatusSchema),
    complete: procedure
        .route({
            method: "POST",
            path: "/translator/{provider}/complete",
            summary: "Finish a redirect sign-in",
            description:
                "For the providers that redirect somewhere this sandbox cannot receive: hand back the address you landed on and the connection completes.",
        })
        .input(TranslatorCompleteSchema)
        .output(OkSchema),
    disconnect: procedure
        .route({
            method: "POST",
            path: "/translator/{provider}/disconnect",
            summary: "Disconnect one subscription",
            description: "Clears a single account by name. Any others under the same provider stay connected.",
        })
        .input(z.object({ provider: KeyedProviderSchema, name: z.string().min(1) }))
        .output(OkSchema),
    // Google calls nobody back when an account's owner has verified it, so somebody has to ask. One account and one
    // question, so several can be verified side by side: measuring every account's limits again (usage.refreshPlanLimits)
    // was the only way to ask, and took as long as the slowest of them all.
    verification: procedure
        .route({
            method: "POST",
            path: "/translator/{provider}/verification",
            summary: "Ask whether an account's owner has verified it",
            description:
                "Asks the provider, now, whether it still wants this one account verified by its owner before it serves it. A cleared account takes turns again at once.",
        })
        .input(z.object({ provider: KeyedProviderSchema, name: z.string().min(1).describe("Which account, by the name its list gives it.") }))
        .output(TranslatorVerificationSchema),
};
