import {
    COMPAT_REPORTS_EXTENSION,
    COMPAT_REPORTS_PURPOSE,
    type CompatSummary,
} from "@intentic/api-contract/ingress";
import type { PrismaClient } from "@intentic/prisma";
import { type ExtensionSignPayload, extensionSignDomain, verifyExtensionPayload, verifyIdentity } from "@intentic/sandbox-contract/s2s";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Logger } from "pino";
import { DAY_MS } from "../durations.js";
import { ingressServer } from "../ingress.js";
import { takeHourlyAllowance } from "../directory/hourly-allowance.js";
import { prismaCodeAllowances, type CodeAllowances } from "../sign-in.js";

/* COMPATIBILITY REPORTS (docs/architecture/... pending): an opted-in sandbox's word on how a windows-apps catalog entry
 * installed and ran, so every sandbox can show "works on N of M sandboxes". There is no connect token here: the body
 * carries the sandbox's identity document and the signature `api.identity.sign` made over the payload under
 * `ext:intentic.windows-apps/compat-report`, and that pair is the whole credential. What is kept is a SHA-256 of the
 * document's key fingerprint and the record fields — never the document, the fingerprint itself, or anything else that
 * names the sandbox. The summary is public and counts only distinct hashes. */

type CompatEnv = { Variables: { logger: Logger } };

// Reports per sandbox fingerprint per hour: a batch is at most 500 records, so this leaves room for an agent's honest
// reporting and caps a loop.
export const COMPAT_REPORTS_PER_HOUR = 60;
// The summary counts reports from the last 180 days; retention.ts sweeps rows older than a year.
const COMPAT_SUMMARY_WINDOW_MS = 180 * DAY_MS;
// How long one computed summary is served before the next read recomputes it, and the Cache-Control it carries.
export const COMPAT_SUMMARY_CACHE_MS = 5 * 60_000;
// An s2s/2 identity document is at most 160 KiB and a signed payload at most 256 KiB of canonical JSON; this fits both.
const COMPAT_BODY_LIMIT_BYTES = 512 * 1024;

const EXPECTED_DOMAIN = extensionSignDomain(COMPAT_REPORTS_EXTENSION, COMPAT_REPORTS_PURPOSE);

export interface CompatDeps {
    readonly prisma: PrismaClient;
    readonly allowances?: CodeAllowances;
    readonly now?: () => Date;
}

// The row shape the summary reads; `seq` orders rows that share `createdAt` (one report's batch).
export interface CompatReportRow {
    readonly sandboxHash: string;
    readonly catalogId: string;
    readonly op: string;
    readonly ok: boolean;
    readonly rating: string | null;
    readonly createdAt: Date;
    readonly seq: number;
}

// What one sandbox's newest word on an entry amounts to: its latest run, and its latest rating when it gave one.
interface Standing {
    run?: { ok: boolean; at: number; seq: number };
    rating?: { value: string; at: number; seq: number };
}

// The rows of the window the summary can turn on: each sandbox's latest on an entry among its runs and its other
// reports, rated and unrated apart, so its latest run and its latest rating are both among them. Chosen inside Postgres,
// since the reports are append-only and one sandbox may send thousands an hour: read here, a busy window is hundreds of
// thousands of rows in this process at every recompute.
const latestReports = (prisma: PrismaClient, since: Date): Promise<CompatReportRow[]> =>
    prisma.$queryRaw<CompatReportRow[]>`
        SELECT DISTINCT ON ("catalogId", "sandboxHash", ("op" = 'run'), ("rating" IS NULL))
            "sandboxHash", "catalogId", "op", "ok", "rating", "createdAt", "seq"
        FROM "compat_report"
        WHERE "createdAt" >= ${since}
        ORDER BY "catalogId", "sandboxHash", ("op" = 'run'), ("rating" IS NULL), "createdAt" DESC, "seq" DESC`;

// Whether `row` postdates what `held` already names: a later createdAt, or the same instant's later seq (one batch).
const later = (held: { at: number; seq: number } | undefined, row: CompatReportRow): boolean => {
    if (held === undefined) {
        return true;
    }
    const at = row.createdAt.getTime();
    return at > held.at || (at === held.at && row.seq > held.seq);
};

const noteRow = (entries: Map<string, Map<string, Standing>>, row: CompatReportRow): void => {
    let sandboxes = entries.get(row.catalogId);
    if (sandboxes === undefined) {
        sandboxes = new Map();
        entries.set(row.catalogId, sandboxes);
    }
    let standing = sandboxes.get(row.sandboxHash);
    if (standing === undefined) {
        standing = {};
        sandboxes.set(row.sandboxHash, standing);
    }
    if (row.op === `run` && later(standing.run, row)) {
        standing.run = { ok: row.ok, at: row.createdAt.getTime(), seq: row.seq };
    }
    if (row.rating !== null && later(standing.rating, row)) {
        standing.rating = { value: row.rating, at: row.createdAt.getTime(), seq: row.seq };
    }
};

// A sandbox counts as working when its latest run was ok and its latest rating, if any, is not "down"; one that never
// ran is in `total` but never in `works`.
const works = (standing: Standing): boolean => standing.run?.ok === true && standing.rating?.value !== `down`;

/* THE SUMMARY'S ARITHMETIC, pure over the window's rows: per catalog id, `total` is the distinct sandboxes that
 * reported a run or install, and `works` those `works` counts. "Latest" is by createdAt, then by seq for the batch
 * that shares one. */
export const compatSummaryOf = (rows: readonly CompatReportRow[], now: Date): CompatSummary => {
    const cutoff = now.getTime() - COMPAT_SUMMARY_WINDOW_MS;
    const entries = new Map<string, Map<string, Standing>>();
    for (const row of rows) {
        if (row.createdAt.getTime() >= cutoff) {
            noteRow(entries, row);
        }
    }
    const tally: CompatSummary[`entries`] = {};
    for (const catalogId of [...entries.keys()].toSorted()) {
        const sandboxes = entries.get(catalogId) ?? new Map<string, Standing>();
        let count = 0;
        for (const standing of sandboxes.values()) {
            if (works(standing)) {
                count += 1;
            }
        }
        tally[catalogId] = { works: count, total: sandboxes.size };
    }
    return { generatedAt: now.toISOString(), entries: tally };
};

export const compatHttpRoutes = ({ prisma, allowances = prismaCodeAllowances(prisma), now = () => new Date() }: CompatDeps) => {
    const app = new Hono<CompatEnv>();
    const ingress = ingressServer(app, `/compat`);
    const limit = bodyLimit({ maxSize: COMPAT_BODY_LIMIT_BYTES, onError: (c) => c.json({ error: `request body too large` }, 413) });
    // The last computed summary and when; one per process, which is all the cache asks for. A read that comes while one
    // is being computed waits for that one.
    let cached: { readonly at: Date; readonly body: CompatSummary } | undefined;
    let computing: Promise<CompatSummary> | undefined;
    const compute = async (at: Date): Promise<CompatSummary> => {
        const body = compatSummaryOf(await latestReports(prisma, new Date(at.getTime() - COMPAT_SUMMARY_WINDOW_MS)), at);
        cached = { at, body };
        return body;
    };

    ingress(
        `compatReport`,
        async (c, kit) => {
            const body = await kit.body();
            if (body === undefined) {
                return kit.refuse(400, `the report does not read as a compat payload and its signature`);
            }
            const { payload, signed } = body;
            const identity = verifyIdentity(signed.document);
            if (!identity.ok) {
                return kit.refuse(401, `the identity document does not verify: ${identity.reason}`);
            }
            if (signed.domain !== EXPECTED_DOMAIN) {
                return kit.refuse(401, `signed for ${signed.domain}, not ${EXPECTED_DOMAIN}`);
            }
            if (signed.fingerprint !== signed.document.fingerprint) {
                return kit.refuse(401, `the fingerprint is not the identity document's`);
            }
            // SAFETY: the schema parsed `payload` as CompatReportPayloadSchema's output, a JSON value by construction;
            // verifyExtensionPayload canonicalizes whatever it is handed, which is what the signature covers.
            if (!verifyExtensionPayload(COMPAT_REPORTS_EXTENSION, COMPAT_REPORTS_PURPOSE, payload as ExtensionSignPayload, signed.sig, signed.document.keys)) {
                return kit.refuse(401, `the payload signature does not verify`);
            }
            // What every kept row is keyed by: a hash, so the fingerprint itself is never stored either.
            const sandboxHash = sha256Hex(`compat-report:${signed.fingerprint}`);
            const at = now();
            const allowance = await takeHourlyAllowance(allowances, `compat-report:${sandboxHash}`, COMPAT_REPORTS_PER_HOUR, at);
            if (!allowance.allowed) {
                return kit.refuse(429, `this sandbox has reported compat results ${COMPAT_REPORTS_PER_HOUR} times in the last hour; try again after ${allowance.retryAt.toISOString()}`);
            }
            await prisma.compatReport.createMany({
                data: payload.records.map((record) => ({
                    sandboxHash,
                    catalogId: record.catalogId,
                    op: record.op,
                    tier: record.tier,
                    host: record.host,
                    wine: record.wine ?? null,
                    ok: record.ok,
                    rating: record.rating ?? null,
                    createdAt: at,
                })),
            });
            c.get(`logger`).info({ records: payload.records.length }, `compat report stored`);
            return kit.answer({ ok: true });
        },
        limit,
    );

    ingress(`compatSummary`, async (c, kit) => {
        const at = now();
        const fresh = cached !== undefined && at.getTime() - cached.at.getTime() < COMPAT_SUMMARY_CACHE_MS ? cached.body : undefined;
        const recompute = (): Promise<CompatSummary> => (computing ??= compute(at).finally(() => (computing = undefined)));
        const summary = fresh ?? (await recompute());
        c.header(`cache-control`, `public, max-age=${COMPAT_SUMMARY_CACHE_MS / 1000}`);
        return kit.answer(summary);
    });

    return app;
};
