import { errorMessage } from "@intentic/base/errors";
import {
    BEARER_ENDPOINT_SOURCE,
    ENDPOINT_SOURCE,
    type RunnerSignInAnswer,
    RunnerSignInCallSchema,
    runnerModelsPath,
} from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { MINTED_PROVIDERS, type MintedProvider } from "@intentic/sandbox-contract/models/provider-specs";
import { KeyedProviderSchema } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import type { EndpointConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Context } from "hono";
import { unnamedPlacement } from "../../agent/providers/accounts/placement.js";
import type { Services } from "../../composition.js";
import { anthropicSignIn, endpointAddress, endpointHeaders, messagesRoot } from "../../endpoints/endpoint-config.js";
import { ownModelEndpoint, ownModelEndpoints } from "../../endpoints/model-endpoints.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { opt } from "../../opt.js";
import { bearerPeer } from "../../peers/peer-store.js";
import { forwardModelRequest } from "../../sandboxes/credential-lending.js";
import { localTolerantFetch } from "../../system/tls/local-tls.js";
import { LENT_CALLS, type LentStores } from "./lent-stores.js";

// The parent's two sign-in doors (runner-protocol.ts), on a runner's own bearer: one call of a lent store, and one model
// request sent on under the credential this sandbox keeps.

// A minted account as it is lent: its key, never the token its sign-in left, which mints others.
const lentKeys = (services: Services, provider: MintedProvider): LentStores[MintedProvider] => ({
    list: () => services.minted[provider].store.list(),
    credentials: async () => (await services.minted[provider].store.credentials()).map(({ signInToken: _kept, ...account }) => account),
});

/** This sandbox's stores, as its runners may call them. */
const lentStoresOf = (services: Services): LentStores => ({
    // SAFETY: one entry per minted provider, which is what the record's type asks.
    ...(Object.fromEntries(MINTED_PROVIDERS.map((provider) => [provider, lentKeys(services, provider)])) as Record<MintedProvider, LentStores[MintedProvider]>),
    translator: services.cliProxy,
    gemini: services.geminiModels,
    cursor: services.cursorStore,
    devin: services.devinStore,
    grokBuild: { ...services.grokBuild.store, models: services.grokBuild.models.models, access: services.grokBuild.access },
    endpoints: {
        list: async () =>
            (await ownModelEndpoints(services)).map(({ id, config, vendor }) => ({ id, protocol: config.protocol, version: endpointAddress(config).version, ...opt("vendor", vendor) })),
    },
    endpointModels: {
        // By its own card, never the config a runner sends: that one names this sandbox's door as the address.
        models: async (id) => {
            const endpoint = await ownModelEndpoint(services, id);
            if (endpoint === undefined) {
                return { models: [], default: "" };
            }
            if (endpoint.managed) {
                await services.wakeLocalModel(id);
            }
            return await services.endpointModels.models(id, endpoint.config);
        },
    },
    placement: {
        unnamed: async (provider, accounts, model, conversationId) =>
            (
                await unnamedPlacement(
                    services,
                    provider,
                    accounts.map((id) => ({ id })),
                    model ?? undefined,
                    conversationId === null ? undefined : { conversationId },
                )
            )?.id,
    },
});

const createSignInsRoute =
    (services: Services) =>
    async (c: Context): Promise<Response> => {
        const runner = await bearerPeer(services.runners, c);
        if (typeof runner !== "string") {
            return runner;
        }
        const asked = RunnerSignInCallSchema.safeParse(await c.req.json().catch(() => undefined));
        if (!asked.success) {
            return c.json({ error: "invalid request" }, 400);
        }
        const { store, call, args } = asked.data;
        const listed = Object.hasOwn(LENT_CALLS, store) && Object.hasOwn(LENT_CALLS[store as keyof LentStores], call);
        if (!listed) {
            // 404 is a parent that lends nothing at all (parent-sign-ins.ts); this one lends, but not that.
            return c.json({ error: `this sandbox does not lend ${store}.${call}, update it` }, 422);
        }
        // SAFETY: LENT_CALLS lists exactly the async members of each store, so what is looked up here is one of them.
        const calls = lentStoresOf(services)[store as keyof LentStores] as unknown as Readonly<Record<string, (...args: unknown[]) => Promise<unknown>>>;
        try {
            return c.json(opt("value", await calls[call]?.(...args)) satisfies RunnerSignInAnswer);
        } catch (error) {
            services.logger.warn({ err: error, runner, store, call }, "runner: a sign-in call failed");
            return c.json({ error: errorMessage(error) }, 502);
        }
    };

interface ModelTarget {
    // What the runner's path is appended to.
    readonly base: string;
    readonly credential: Readonly<Record<string, string>>;
}

// An endpoint signed in to as Claude Code does it here: one bearer, and the owner's other headers.
const bearerSignIn = (config: EndpointConfig): Record<string, string> => {
    const { token, headers } = anthropicSignIn(config);
    return { ...headers, ...(token === "" ? {} : { authorization: `Bearer ${token}` }) };
};

// Where a source's requests go from here, under which credential; undefined for one this sandbox does not have.
const modelTarget = async (services: Services, source: string): Promise<ModelTarget | undefined> => {
    const { translator } = services.config;
    const [kind, ...named] = source.split(":");
    const name = named.join(":");
    if (kind === ENDPOINT_SOURCE || kind === BEARER_ENDPOINT_SOURCE) {
        const endpoint = await ownModelEndpoint(services, name);
        if (endpoint === undefined) {
            return undefined;
        }
        if (endpoint.managed) {
            await services.wakeLocalModel(name);
        }
        return kind === BEARER_ENDPOINT_SOURCE
            ? { base: messagesRoot(endpoint.config), credential: bearerSignIn(endpoint.config) }
            : { base: endpointAddress(endpoint.config).root, credential: endpointHeaders(endpoint.config) };
    }
    if (kind !== "translator" || translator.url === "") {
        return undefined;
    }
    const credential = { authorization: `Bearer ${translator.token}` };
    if (name === "") {
        return { base: translator.url.replace(/\/$/, ""), credential };
    }
    // Through this sandbox's own gateway, so each request is placed on one of its accounts and a refusal is filed under it,
    // as for a turn that runs here (translator-gateway.ts).
    const provider = KeyedProviderSchema.safeParse(name);
    return provider.success ? { base: await services.translatorGateway.baseUrlFor(provider.data), credential } : undefined;
};

const createModelsRoute =
    (services: Services) =>
    async (c: Context): Promise<Response> => {
        const runner = await bearerPeer(services.runners, c);
        if (typeof runner !== "string") {
            return runner;
        }
        const target = await modelTarget(services, c.req.param("source") ?? "");
        if (target === undefined) {
            return c.json({ error: "this sandbox has no such model source" }, 404);
        }
        const url = new URL(c.req.url);
        // After the source, which is one segment however it was escaped.
        const rest = url.pathname.slice(`${runnerModelsPath}/`.length).replace(/^[^/]*/u, "");
        return await forwardModelRequest(c.req.raw, `${target.base}${rest}${url.search}`, target.credential, localTolerantFetch);
    };

export const runnerSignInRawRoutes = defineRawRoutes((services: Services) => ({
    "POST /system/runners/sign-ins": createSignInsRoute(services),
    "ALL /system/runners/models/{source}/*": createModelsRoute(services),
    // The runner's own end of the models door (model-relay.ts); served by every daemon, and answering on a runner alone.
    "ALL /parent-models/{session}/*": (c) => services.parentModels.route(c),
    // The same for a program's next access token (program-access.ts).
    "POST /parent-access": (c) => services.parentAccess.route(c),
}));
