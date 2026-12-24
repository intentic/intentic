import { errorMessage } from "@intentic/base/errors";
import type { EndpointConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import type { Services } from "../../composition.js";
import { endpointHeaders, versionedBase } from "../endpoint-config.js";
import { localTolerantFetch } from "../../system/tls/local-tls.js";
import { opt } from "../../opt.js";

// The ledger's rows that are no turn: one request the daemon sent a provider itself, for sound or a picture. Written so
// that the usage page answers for the whole bill; marked `request` (UsageTurnSchema `purpose`) so nothing that reads how
// turns went (role-model-health.ts, the experiments) reads one as a turn.

export interface RequestSpend {
    readonly provider: string;
    readonly model: string;
    // What it was for, in the words the usage page groups by: `speech`, `dictation`, or the job `image`.
    readonly job: string;
    readonly conversationId?: string | undefined;
    readonly durationMs: number;
    // Undefined where the provider did not say, which the page then says of the total too.
    readonly costUsd?: number | undefined;
}

export const recordRequest = async (services: Pick<Services, "usage" | "logger">, { costUsd, conversationId, ...spend }: RequestSpend): Promise<void> => {
    try {
        await services.usage.record({
            ...spend,
            ...opt("conversationId", conversationId),
            purpose: "request",
            harness: "native",
            runtime: "daemon",
            outcome: "ok",
            turns: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            costUsd: costUsd ?? 0,
            costKnown: costUsd !== undefined,
        });
    } catch (error) {
        services.logger.warn({ err: error }, "usage: ledger append failed");
    }
};

const GenerationSchema = z.object({ data: z.object({ total_cost: z.number() }) });

// OpenRouter prices a request a moment after it ends, so the first asks can miss.
const PRICE_WAITS_MS = [1_000, 3_000, 10_000] as const;

export interface PriceOptions {
    readonly fetchImpl?: typeof fetch;
    readonly waits?: readonly number[];
    readonly log?: (message: string) => void;
}

const priceOf = async (config: EndpointConfig, id: string, { fetchImpl = localTolerantFetch, waits = PRICE_WAITS_MS, log }: PriceOptions): Promise<number | undefined> => {
    let why = "it named no price";
    for (const wait of waits) {
        await sleep(wait);
        try {
            const response = await fetchImpl(`${versionedBase(config.baseUrl)}/generation?id=${encodeURIComponent(id)}`, {
                headers: endpointHeaders(config),
                signal: AbortSignal.timeout(10_000),
            });
            const priced = GenerationSchema.safeParse(response.ok ? await response.json() : undefined);
            if (priced.success) {
                return priced.data.data.total_cost;
            }
            why = `it answered ${response.status}`;
        } catch (error) {
            why = errorMessage(error);
        }
    }
    log?.(`what request ${id} cost could not be read: ${why}`);
    return undefined;
};

/** What a set of requests cost together, asked by their ids; undefined where any of them has no price to read. */
export const priceOfAll = async (config: EndpointConfig, ids: readonly string[], options: PriceOptions = {}): Promise<number | undefined> => {
    if (ids.length === 0) {
        return undefined;
    }
    const prices = await Promise.all(ids.map((id) => priceOf(config, id, options)));
    return prices.reduce<number | undefined>((total, price) => (total === undefined || price === undefined ? undefined : total + price), 0);
};
