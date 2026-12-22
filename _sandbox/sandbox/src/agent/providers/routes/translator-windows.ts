import { cachedAsync } from "@intentic/base/held";
import type { JsonValue } from "@intentic/base/json";
import type { KeyedProvider } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import { z } from "zod";
import { apiCall } from "../../../usage/translator-api-call.js";
import type { TranslatorAuthFile } from "../../../usage/translator-usage.js";
import { providerFiles } from "../translator-auth-files.js";
import { tableRows, type TranslatorReach } from "../translator-table.js";

/* HOW MUCH A SUBSCRIPTION'S MODEL TAKES IN ONE REQUEST. Neither Claude Code nor Codex knows these models: the first
   takes each for a 1M one (CLI 2.1.353), the second for a 272k one, and each compacts by that. The translator's own
   table says otherwise per model (Grok 4.7 takes 500k), so it is asked.

   KIMI'S FIGURE GOES BY PLAN, which the table does not know: K3.1 Pro takes 1M on Pro and 256k on Plus, listed as 1M
   (kimi.com/code/docs/en/third-party-tools/claude-code, read 2026-12-22). Kimi's own model list answers for one account,
   as its CLI reads it, so each connected account is asked. A request may land on any of them (translator-gateway.ts), so
   the smallest answer holds. */

// A window moves with a plan or a vendor's release, not within a conversation.
const MAX_AGE_MS = 10 * 60_000;

// What every Kimi plan gives its largest models: as much as is taken on the table's word alone.
const KIMI_ANY_PLAN = 262_144;

/** Tokens in one request, by model id. */
export type Windows = ReadonlyMap<string, number>;

const RowsSchema = z.array(z.object({ id: z.string().min(1), context_length: z.number().int().positive() }).nullable().catch(null));

/** The windows in a list of models that each carry `context_length`, as the translator and Kimi both write one; a row without is left out. */
export const windowsIn = (models: unknown): Windows => {
    const rows = RowsSchema.safeParse(models);
    return new Map((rows.success ? rows.data : []).flatMap((row) => (row === null ? [] : [[row.id, row.context_length] as const])));
};

/** Kimi's model list, `GET /coding/v1/models`. */
const KIMI_MODELS_URL = "https://api.kimi.com/coding/v1/models";
export const kimiWindowsIn = (payload: JsonValue): Windows => windowsIn(z.object({ data: z.unknown() }).safeParse(payload).data?.data);

// The translator lists Kimi's models under `kimi-` and takes it off before it asks Kimi (`kimi-k3.1-pro`, `k3.1-pro`).
const kimiId = (model: string): string => model.replace(/^kimi-/u, "");

const kimiWindow = (table: number | undefined, accounts: readonly (Windows | undefined)[], model: string): number => {
    // As far as the table is taken where no account vouches for it.
    const vouched = Math.min(table ?? KIMI_ANY_PLAN, KIMI_ANY_PLAN);
    const listed = accounts.flatMap((windows) => {
        if (windows === undefined) {
            return [vouched];
        }
        const own = windows.get(kimiId(model)) ?? windows.get(model);
        return own === undefined ? [] : [own];
    });
    return listed.length === 0 ? vouched : Math.min(...listed);
};

export interface TranslatorWindows {
    /** The window every account of this provider gives the model; undefined where nobody publishes one. Never rejects. */
    readonly of: (provider: KeyedProvider, model: string) => Promise<number | undefined>;
}

export const createTranslatorWindows = (params: {
    // The translator's own table for a provider; empty when it cannot say.
    readonly table: (provider: KeyedProvider) => Promise<Windows>;
    // Each connected Kimi account by name, and how to read its list; empty when it cannot say.
    readonly kimiAccounts: () => Promise<readonly { readonly name: string; readonly read: () => Promise<Windows> }[]>;
    readonly now?: () => number;
}): TranslatorWindows => {
    const kept = cachedAsync<string, Windows>({
        ttlMs: MAX_AGE_MS,
        // An empty answer is a failed read: it is asked again, and what was last said stands meanwhile.
        keep: (windows) => windows.size > 0,
        ...(params.now === undefined ? {} : { now: params.now }),
    });
    const last = new Map<string, Windows>();
    const read = async (key: string, load: () => Promise<Windows>): Promise<Windows | undefined> => {
        // allow(silent-catch): a list that cannot be read is no list, which leaves the last one standing.
        const windows = await kept.get(key, load).catch((): Windows => new Map());
        if (windows.size > 0) {
            last.set(key, windows);
        }
        return last.get(key);
    };
    return {
        of: async (provider, model) => {
            const table = (await read(`table:${provider}`, () => params.table(provider)))?.get(model);
            if (provider !== "kimi") {
                return table;
            }
            // allow(silent-catch): accounts that cannot be listed vouch for nothing, which holds the model to every plan's window.
            const accounts = await params.kimiAccounts().catch(() => []);
            return kimiWindow(table, await Promise.all(accounts.map((account) => read(`account:${account.name}`, account.read))), model);
        },
    };
};

// How long a turn's start waits for one list; past it the turn runs on what was last said.
const TIMEOUT_MS = 4_000;

// One Kimi account's own model list, asked with its token, which stays in the translator.
const kimiAccountWindows = async (reach: TranslatorReach, authIndex: string): Promise<Windows> => {
    const answer = await apiCall({
        ...reach,
        authIndex,
        url: KIMI_MODELS_URL,
        endpoint: "kimi:models",
        method: "GET",
        header: { Authorization: "Bearer $TOKEN$", Accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return "payload" in answer ? kimiWindowsIn(answer.payload) : new Map();
};

/** The windows as the running translator and its connected Kimi accounts say them. */
export const translatorWindows = (reach: TranslatorReach & { readonly listFiles: () => Promise<readonly TranslatorAuthFile[]> }): TranslatorWindows =>
    createTranslatorWindows({
        table: async (provider) => windowsIn(await tableRows(reach, provider, AbortSignal.timeout(TIMEOUT_MS))),
        kimiAccounts: async () =>
            providerFiles(await reach.listFiles(), "kimi")
                .filter((file) => file.disabled !== true)
                .map(({ name, auth_index: authIndex }) => ({
                    name,
                    // The disk's listing carries no handle to ask with: the account is there, and unread.
                    read: async () => (authIndex === undefined ? new Map() : kimiAccountWindows(reach, authIndex)),
                })),
    });
