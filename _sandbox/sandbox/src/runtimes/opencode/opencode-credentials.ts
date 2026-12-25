import { readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type { OpenCodeClient } from "@opencode/client";
import { discoveredCatalog } from "../../agent/models/model-catalog.js";
import { idCatalog } from "../../agent/models/model-discovery.js";
import { cacheFile } from "../../store/open-document.js";
import { directCall } from "../../usage/calls/direct-call.js";
import type { AnswerWatch } from "../../usage/drift/answer-vocabulary.js";
import { grokHeaders, readGrokUsage } from "../../usage/grok/grok-usage.js";
import type { HeadroomReading } from "../../usage/headroom.js";
import { discoverXaiModels, isChatModel, SEED_XAI_MODELS, xaiEffortsOf } from "./xai-models.js";
import { parseJsonOr } from "@intentic/base/json";
import { undefinedIfMissing } from "@intentic/base/errors";

// What OpenCode holds for a provider's sign-in, read where OpenCode keeps it, without asking its server: whether Grok is
// connected is asked by health checks and the provider list all day, and a question must not boot a 300 MB runtime, nor
// keep one from its idle stop.
//
// OpenCode 2 keeps credentials in its SQLite database (`credential`, one row per account, the value a JSON document).
// OpenCode 1 kept them in auth.json, keyed by provider. The first OpenCode 2 boot on an OpenCode 1 data directory moves
// auth.json's entries into the table (migration 20260805200742_import_legacy_credentials) and leaves the file; from then
// on the table is the record. Until that boot, auth.json still is.

// The fields of a stored credential this daemon reads: the same in auth.json's entries and the table's values.
export interface StoredCredential {
    readonly type?: string;
    readonly access?: string;
    // ms epoch
    readonly expires?: number;
}

const asCredential = (value: unknown): StoredCredential | undefined =>
    typeof value === "object" && value !== null ? (value as StoredCredential) : undefined;

// What OpenCode's credential table returned off-thread: every integration's rows in one open, no credential table yet
// (legacy auth.json applies), unreadable/damaged DB (not cached), or SQLITE_BUSY/LOCKED (rethrown with errcode).
type TableRead =
    | { readonly kind: "rows"; readonly byIntegration: ReadonlyMap<string, readonly StoredCredential[]> }
    | { readonly kind: "no-table" }
    | { readonly kind: "unreadable" };

type WorkerReply =
    | { readonly kind: "rows"; readonly rows: readonly { readonly integration_id: string; readonly value: string }[] }
    | { readonly kind: "no-table" }
    | { readonly kind: "unreadable" }
    | { readonly kind: "busy"; readonly errcode: number; readonly message: string };

// Runs OpenCode's read-only SQLite open/prepare/query on a worker thread so opening its multi-GB store (which can take
// ~1-3 s under I/O pressure when recovering a large WAL) never stalls the daemon's main event loop. Reads every
// integration's credentials in one query instead of reopening the database per provider. It answers only once the
// database is closed: the answer ends the thread, and one ended while it closes leaves its lock on OpenCode's store.
const WORKER_SCRIPT = `
const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
let db;
let reply;
try {
    db = new DatabaseSync(workerData.database, { readOnly: true });
    db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'credential'").get();
    if (table === undefined) {
        reply = { kind: "no-table" };
    } else {
        const rows = db.prepare("SELECT integration_id, value FROM credential ORDER BY active DESC, time_updated DESC").all();
        reply = { kind: "rows", rows };
    }
} catch (error) {
    const code = typeof error?.errcode === "number" ? error.errcode : undefined;
    if (code !== undefined && (code % 256 === 5 || code % 256 === 6)) {
        reply = { kind: "busy", errcode: code, message: String(error?.message ?? error) };
    } else {
        reply = { kind: "unreadable" };
    }
} finally {
    try { db?.close(); } catch {}
}
parentPort.postMessage(reply);
`;

const readCredentialsOffThread = (database: string): Promise<TableRead> =>
    new Promise((resolve, reject) => {
        const worker = new Worker(WORKER_SCRIPT, { eval: true, workerData: { database } });
        let settled = false;
        const finish = (fn: () => void): void => {
            if (!settled) {
                settled = true;
                fn();
                void worker.terminate();
            }
        };
        worker.once("message", (reply: WorkerReply) =>
            finish(() => {
                if (reply.kind === "busy") {
                    reject(Object.assign(new Error(reply.message), { errcode: reply.errcode }));
                    return;
                }
                if (reply.kind !== "rows") {
                    resolve(reply);
                    return;
                }
                const byIntegration = new Map<string, StoredCredential[]>();
                for (const row of reply.rows) {
                    const parsed = asCredential(parseJsonOr(row.value, undefined));
                    if (parsed === undefined) {
                        continue;
                    }
                    const list = byIntegration.get(row.integration_id);
                    if (list === undefined) {
                        byIntegration.set(row.integration_id, [parsed]);
                    } else {
                        list.push(parsed);
                    }
                }
                resolve({ kind: "rows", byIntegration });
            }),
        );
        worker.once("error", () => finish(() => resolve({ kind: "unreadable" })));
        worker.once("exit", () => finish(() => resolve({ kind: "unreadable" })));
    });

/* THE LAST ANSWER, KEPT WHILE THE DATABASE IS UNCHANGED (2026-11-06). Every ask opened OpenCode's database, and that
   database is OpenCode's whole store: sessions, messages, snapshots, 5.7 GB on the sandbox measured, its schema read
   afresh on each open. Boot profiles caught the open holding the main thread 0.7-2.9 s under I/O pressure (grok-provider's
   packs, through the overlay composer, and the health checks). So every integration's rows are read together off the
   main thread in one open, coalesced across concurrent callers, and kept with what stat said of the database and its
   write-ahead log before it was read: inode, size, and modification and change times. Any write OpenCode makes moves
   one of them, a row appended to the log or a checkpoint into the file, so the next ask reads afresh; and an answer is
   never kept past KEPT_MS, which bounds the one blind spot, two writes in one clock tick leaving a log of the same size.
   Only a read that succeeded is kept: a locked or failing one is asked again next time, as before. */
const KEPT_MS = 5 * 60_000;

// What stat says of one file, as one comparable string; undefined for a file not there.
const stampOf = async (path: string): Promise<string | undefined> => {
    const info = await stat(path, { bigint: true }).catch(undefinedIfMissing);
    return info === undefined ? undefined : `${String(info.ino)}:${String(info.size)}:${String(info.mtimeNs)}:${String(info.ctimeNs)}`;
};

interface KeptTable {
    readonly stamp: string;
    readonly at: number;
    readonly table: Exclude<TableRead, { readonly kind: "unreadable" }>;
}

export const openCodeCredentials = (opencodeDir: string) => {
    const authPath = join(opencodeDir, "auth.json");
    const databasePath = join(opencodeDir, "opencode.db");
    // The whole credential table as last read from the database, and any read currently in flight for the same stamp.
    let kept: KeptTable | undefined;
    let inFlight: { readonly stamp: string; readonly read: Promise<TableRead> } | undefined;
    const readTable = async (): Promise<TableRead | undefined> => {
        const database = await stampOf(databasePath);
        if (database === undefined) {
            return undefined;
        }
        const stamp = `${database}|${(await stampOf(`${databasePath}-wal`)) ?? "no log"}`;
        if (kept !== undefined && kept.stamp === stamp && Date.now() - kept.at < KEPT_MS) {
            return kept.table;
        }
        if (inFlight?.stamp === stamp) {
            return await inFlight.read;
        }
        const at = Date.now();
        const read = readCredentialsOffThread(databasePath);
        const active = { stamp, read };
        inFlight = active;
        try {
            const table = await read;
            if (table.kind !== "unreadable") {
                kept = { stamp, at, table };
            }
            return table;
        } finally {
            if (inFlight === active) {
                inFlight = undefined;
            }
        }
    };
    // The rows for one integration as the database holds them now; undefined when it holds no table or is not there.
    const databaseRows = async (integrationID: string): Promise<readonly StoredCredential[] | undefined> => {
        const table = await readTable();
        if (table === undefined || table.kind === "no-table") {
            return undefined;
        }
        return table.kind === "unreadable" ? [] : (table.byIntegration.get(integrationID) ?? []);
    };
    const legacy = async (providerID: string): Promise<StoredCredential | undefined> => {
        try {
            return asCredential((JSON.parse(await readFile(authPath, "utf8")) as Record<string, unknown>)[providerID]);
        } catch {
            // allow(silent-catch): an absent or unreadable auth store holds no connected provider
            return undefined;
        }
    };
    const stored = async (providerID: string): Promise<StoredCredential | undefined> => {
        const rows = await databaseRows(providerID);
        return rows === undefined ? legacy(providerID) : rows[0];
    };
    return {
        stored,
        // Whether a provider holds an OAuth sign-in; an API key does not make Grok a subscription.
        connected: async (providerID: string): Promise<boolean> => {
            const credential = await stored(providerID);
            return credential?.type === "oauth" && typeof credential.access === "string";
        },
        // The legacy file only: the table's rows are removed through the server, which also forgets its own copy.
        forgetLegacy: () => rm(authPath, { force: true }),
    };
};

/** Removes every credential the running server holds for one provider. */
export const removeCredentials = async (client: OpenCodeClient, providerID: string): Promise<void> => {
    const listed = await client.credential.list();
    await Promise.all(listed.filter((entry) => entry.integrationID === providerID).map((entry) => client.credential.remove({ credentialID: entry.id })));
};

// The sign-in's access token while it is good. OpenCode alone refreshes it, on a turn: an expired one is not used here.
const usableToken = (entry: StoredCredential | undefined): string | undefined => {
    if (entry?.type !== "oauth" || typeof entry.access !== "string") {
        return undefined;
    }
    return entry.expires === undefined || Date.now() < entry.expires ? entry.access : undefined;
};

const USAGE_TIMEOUT_MS = 10_000;

/** What the xAI sign-in OpenCode holds has left, read from xAI with the token OpenCode keeps; a reading that says why where there is none. */
export const readXaiUsage = async (
    credential: () => Promise<StoredCredential | undefined>,
    fetchImpl: typeof fetch,
    watch: AnswerWatch,
): Promise<HeadroomReading> => {
    const token = usableToken(await credential());
    if (token === undefined) {
        return { groups: [], failure: "the sign-in's token has expired; the next Grok turn renews it" };
    }
    const signal = AbortSignal.timeout(USAGE_TIMEOUT_MS);
    const read = await readGrokUsage(async ({ url, endpoint, watched }) => {
        const answer = await directCall(url, { headers: grokHeaders(token) }, fetchImpl, signal);
        if (watched && "payload" in answer) {
            watch.observe(endpoint, answer.payload);
        }
        return answer;
    }, Date.now());
    return "failure" in read ? { groups: [], failure: read.failure } : { groups: read.usage.groups, paidCredits: read.usage.paidCredits };
};

// xAI's model catalog: live discovery with the unexpired OAuth token, else the last persisted list, else the seed. Boot
// reads only persisted ids, without a round trip to api.x.ai.
export const createXaiCatalog = (
    opencodeDir: string,
    credential: () => Promise<StoredCredential | undefined>,
    fetchImpl: typeof fetch,
) => {
    const modelsPath = join(opencodeDir, "xai-models.json");
    const usableXaiToken = async (): Promise<string | undefined> => usableToken(await credential());
    const modelStore = cacheFile<string[]>(modelsPath, {
        parse: (raw) => (Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string") : undefined),
        fallback: () => [],
    });
    const models = discoveredCatalog({
        ttlMs: 60_000,
        discover: async () => {
            const token = await usableXaiToken();
            return token === undefined ? [] : await discoverXaiModels(token, fetchImpl);
        },
        idOf: (id) => id,
        store: modelStore,
        toStored: (ids) => [...ids],
        seed: SEED_XAI_MODELS,
        fromLive: idCatalog,
        fromStored: idCatalog,
    });
    return {
        persisted: modelStore.read,
        // Each model names the reasoning tiers xAI takes for it, where it takes any.
        models: async () => {
            const catalog = await models.models();
            return {
                ...catalog,
                models: catalog.models.map((model) => {
                    const efforts = xaiEffortsOf(model.id);
                    return efforts.length === 0 ? model : { ...model, efforts: [...efforts] };
                }),
            };
        },
        record: async (ids: string[]): Promise<void> => {
            // A vendor's suggestions can name media endpoints; an empty result must not replace the known-good list.
            const valid = [...new Set(ids.filter(isChatModel))];
            if (valid.length > 0) {
                await models.record(valid);
            }
        },
        forget: async (): Promise<void> => {
            models.forget();
            await rm(modelsPath, { force: true });
        },
    };
};
