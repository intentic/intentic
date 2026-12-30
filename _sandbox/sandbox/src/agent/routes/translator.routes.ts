import { errorMessage } from "@intentic/base/errors";
import { providerTraits } from "@intentic/sandbox-contract/models/providers/provider-traits";
import { type KeyedProvider, KeyedProviderSchema } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { translatorContract } from "@intentic/sandbox-contract/contracts/translator.contract";
import type { TranslatorStatus } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { implement, ORPCError } from "@orpc/server";
import type { Services } from "../../composition.js";
import type { OrpcContext } from "../../app-env.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { nudgeCapacity } from "../../usage/serviceability/capacity-watch.js";
import { type ArmedCatch, armLoopbackCatch, loopbackRedirectOf, loopbackWatchers } from "../providers/accounts/loopback-bridge.js";
import { usageKey } from "../providers/translator.js";
import { logPins } from "../providers/translator-prefixes.js";

export type TranslatorRoutesDeps = Pick<Services, "cliProxy" | "headroom" | "logger" | "hostHub" | "providerRefusals" | "webextHub">;

// How long a redirect sign-in's landing is watched for; the translator's own attempt lives about as long.
const REDIRECT_WATCH_MS = 15 * 60_000;

// A device sign-in that may end on a loopback redirect instead, where a paired computer can catch it (ChatGPT's).
const loopbackSignIn = (provider: string): boolean => providerTraits(provider)?.translatorSignIn === "device-or-loopback";

// oRPC replaces a non-ORPCError throw's message with a generic 'Internal server error'; these handlers rethrow the
// translator's own message instead. 502 marks a failure from the bundled proxy itself, not the daemon.
const upstream = async <T>(action: Promise<T>): Promise<T> => {
    try {
        return await action;
    } catch (error) {
        // Already an ORPCError: the status was chosen on purpose; do not relabel it as a gateway fault.
        if (error instanceof ORPCError) {
            throw error;
        }
        throw new ORPCError("BAD_GATEWAY", { message: errorMessage(error) });
    }
};

// The list is read right after a sign-in and on every visit to a headroom surface, which makes it the one place a
// credential is certain to pass through before it catches a turn: one that can serve no turn is benched there, and one
// signed in since is given its prefix (translator-prefixes.ts), so the gateway can place requests on it. Not awaited.
const tendCredentials = (services: TranslatorRoutesDeps): void => {
    void services.cliProxy
        .benchUnusable()
        .then((benched) =>
            benched.length === 0 ? undefined : services.logger.warn({ accounts: benched }, "translator: benched credentials that can serve no turn"),
        )
        .catch((error: unknown) => services.logger.warn({ err: error }, "translator: could not bench unusable credentials"));
    void services.cliProxy
        .pinAccounts()
        .then((report) => logPins(services.logger, report))
        .catch((error: Error) => services.logger.warn({ err: error }, "translator: could not pin credentials"));
};

// Forgets what the sandbox held about the dropped account, as a native door does (forgetAccountState): its headroom
// snapshot and every refusal on file naming it, both keyed by its auth-file name. A refusal kept past a disconnect covered
// the same credential again when it was reconnected, so Codex stayed held to an instant a reconnect was meant to clear
// (2026-11-14).
const forgetDropped = async (services: TranslatorRoutesDeps, { provider, name }: { readonly provider: KeyedProvider; readonly name: string }): Promise<void> => {
    await Promise.all([
        services.headroom.clear(provider, usageKey(provider, name)),
        services.providerRefusals.drop(provider, (refusal) => refusal.account === name),
    ]);
};

// Google's OAuth redirect sends the browser to a loopback address nothing in this container binds. Where a device or
// browser of the owner's can watch that address on their own machine (loopback-bridge.ts), the landing is caught there
// and handed to `complete` exactly as a paste would be; anywhere else it dead-ends and complete takes it pasted back.
// disconnect clears one account by auth-file name; a provider may hold several.
export const createTranslatorRoutes = (services: TranslatorRoutesDeps) => {
    const i = implement(translatorContract).$context<OrpcContext>();
    // Each redirect attempt's watch, by its state, until a paste or a caught landing finishes it; and how a caught
    // landing failed, since the translator's own status says ok for a credential `complete` went on to refuse.
    const watches = new Map<string, { readonly provider: KeyedProvider; readonly caught: ArmedCatch }>();
    const caughtFailures = new Map<string, string>();
    // The attempts `cliProxy.complete` is still judging, by state.
    const judging = new Set<string>();
    const unwatch = (state: string): void => {
        watches.get(state)?.caught.disarm();
        watches.delete(state);
    };
    const redeem = async (input: { readonly provider: KeyedProvider; readonly redirectUrl: string; readonly state: string }): Promise<void> => {
        judging.add(input.state);
        try {
            await services.cliProxy.complete(input);
        } finally {
            judging.delete(input.state);
        }
    };
    return {
        accounts: i.accounts.handler(async () => {
            const accounts = await upstream(services.cliProxy.accounts());
            // Not awaited: also gates routed-turn credentials and broadcasts the refresh to every open /events window.
            void services.headroom.refresh({ scope: { providers: KeyedProviderSchema.options } });
            tendCredentials(services);
            // Each credential carries the facts the one serviceability rule judges, its bench included, never a verdict.
            return accounts;
        }),
        connect: i.connect.handler(async ({ input }) => {
            // Retire the previous watcher before starting again, including when the new start fails or times out.
            for (const [state, watch] of watches) {
                if (watch.provider === input.provider) {
                    unwatch(state);
                }
            }
            // A connected device's capability says nothing about this attempt's callback port being available.
            const redirect = loopbackSignIn(input.provider) && loopbackWatchers(services).length > 0;
            const login = await upstream(services.cliProxy.connect(input.provider, redirect ? { redirect: true } : undefined));
            const loopback = login.flow === "redirect" ? loopbackRedirectOf(login.url) : undefined;
            if (loopback === undefined) {
                return login;
            }
            const caught = armLoopbackCatch(
                services,
                {
                    id: login.state,
                    ...loopback,
                    state: login.state,
                    expiresAt: Date.now() + REDIRECT_WATCH_MS,
                    title: providerLabel(input.provider),
                },
                async (url) => {
                    try {
                        await redeem({ provider: input.provider, redirectUrl: url, state: login.state });
                    } catch (error) {
                        caughtFailures.set(login.state, errorMessage(error));
                        throw error;
                    }
                },
            );
            if (caught.catchers.length > 0) {
                watches.set(login.state, { provider: input.provider, caught });
            }
            const catchers = await caught.ready;
            if (catchers.length === 0) {
                unwatch(login.state);
                if (loopbackSignIn(input.provider)) {
                    return { ...(await upstream(services.cliProxy.connect(input.provider))), catchers: [] };
                }
            }
            return { ...login, catchers: [...catchers] };
        }),
        status: i.status.handler(async ({ input }): Promise<TranslatorStatus> => {
            // A watch this attempt started with, re-read each time: whether it caught the landing, or who is left watching.
            const standing = watches.get(input.state)?.caught.standing();
            // Not asked of the translator yet: it says ok for a credential `complete` may still refuse.
            if (judging.has(input.state)) {
                return { status: "wait", ...standing };
            }
            const failed = caughtFailures.get(input.state);
            const status =
                failed === undefined
                    ? await upstream(services.cliProxy.status(input.provider, input.state))
                    : { status: "error" as const, error: failed };
            if (status.status !== "wait") {
                unwatch(input.state);
                // A subscription is here, or gone (`disconnect`): what "Needs you" says of having nothing to run a turn on.
                publishRuntimeChange("needs-you");
                return status;
            }
            return { ...status, ...standing };
        }),
        complete: i.complete.handler(async ({ input }) => {
            unwatch(input.state);
            caughtFailures.delete(input.state);
            await upstream(redeem(input));
            publishRuntimeChange("needs-you");
            return { ok: true } as const;
        }),
        disconnect: i.disconnect.handler(async ({ input }) => {
            await upstream(services.cliProxy.disconnect(input.provider, input.name));
            await forgetDropped(services, input);
            publishRuntimeChange("needs-you");
            return { ok: true } as const;
        }),
        verification: i.verification.handler(async ({ input }) => {
            const verification = await upstream(services.cliProxy.checkVerification(input.provider, input.name));
            if (verification === undefined) {
                throw new ORPCError("NOT_FOUND", { message: `No ${providerLabel(input.provider)} account ${input.name} is connected.` });
            }
            if (verification !== "unanswered") {
                // Cleared, or its page renewed: every window's picture of the account is judged again.
                nudgeCapacity(input.provider);
            }
            return { verification };
        }),
    };
};
