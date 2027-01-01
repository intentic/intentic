import { COMPAT_REPORTS_EXTENSION, COMPAT_REPORTS_PURPOSE, type CompatSummary } from "@intentic/api-contract/ingress";
import type { PrismaClient } from "@intentic/prisma";
import { type ExtensionSignPayload, extensionSignDomain, verifyExtensionPayload, verifyIdentity } from "@intentic/sandbox-contract/s2s";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Logger } from "pino";
import { pcCounts, pcSummaryOf } from "./pc.js";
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
    readonly ipOf?: (headers: Headers) => string | undefined;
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

/* THE SUMMARY'S ARITHMETIC, pure over the window's rows: per catalog id, `total` is the distinct sandboxes that reported
 * a run or install, and `works` those whose latest run was ok and whose latest rating, if any, is not "down"; one that
 * never ran is in `total` alone. "Latest" is by createdAt, then by seq for the batch that shares one. */
export const compatSummaryOf = (rows: readonly CompatReportRow[], now: Date): CompatSummary => {
    const entries = new Map<string, Map<string, { ok?: boolean; rating?: string }>>();
    for (const row of rows.toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.seq - a.seq)) {
        const sandboxes = entries.get(row.catalogId) ?? new Map<string, { ok?: boolean; rating?: string }>();
        entries.set(row.catalogId, sandboxes);
        const latest = sandboxes.get(row.sandboxHash) ?? {};
        sandboxes.set(row.sandboxHash, latest);
        // Newest first, so the first run and the first rating met are the latest.
        if (row.op === `run`) {
            latest.ok ??= row.ok;
        }
        if (row.rating !== null) {
            latest.rating ??= row.rating;
        }
    }
    const tally = [...entries].map(([catalogId, sandboxes]) => {
        const works = [...sandboxes.values()].filter((latest) => latest.ok === true && latest.rating !== `down`).length;
        return [catalogId, { works, total: sandboxes.size }] as const;
    });
    return { generatedAt: now.toISOString(), entries: Object.fromEntries(tally) };
};

// A read while a summary is computed shares the in-flight query. A failed query is never cached.
const summaryCache = <T>(load: (since: Date, now: Date) => Promise<T>) => {
    let cached: { at: Date; body: T } | undefined;
    let computing: Promise<T> | undefined;
    return async (at: Date): Promise<T> => {
        if (cached && at.getTime() - cached.at.getTime() < COMPAT_SUMMARY_CACHE_MS) {
            return cached.body;
        }
        computing ??= load(new Date(at.getTime() - COMPAT_SUMMARY_WINDOW_MS), at)
            .then((body) => {
                cached = { at, body };
                return body;
            })
            .finally(() => {
                computing = undefined;
            });
        return computing;
    };
};

export const compatHttpRoutes = ({ prisma, ipOf, allowances = prismaCodeAllowances(prisma), now = () => new Date() }: CompatDeps) => {
    const app = new Hono<CompatEnv>();
    const ingress = ingressServer(app, `/compat`);
    const limit = bodyLimit({ maxSize: COMPAT_BODY_LIMIT_BYTES, onError: (c) => c.json({ error: `request body too large` }, 413) });
    const windows = summaryCache(async (since, at) => compatSummaryOf(await latestReports(prisma, since), at));
    const pcs = summaryCache(async (since, at) => pcSummaryOf(await pcCounts(prisma, since), at));

    // The PC can be checked before its owner even has a sandbox. Its report cannot carry the
    // name or address in a sandbox identity document. Count submissions, never unique PCs.
    ingress(
        `pcReport`,
        async (c, kit) => {
            const report = await kit.body();
            if (report === undefined) {
                return kit.refuse(400, `invalid PC report`);
            }
            const at = now();
            // The trusted edge's address goes only into the short-lived rate counter, hashed.
            // With no trusted edge, share one bucket. Never accept a caller's forwarding header.
            const bucket = sha256Hex(`pc-compat:${ipOf?.(c.req.raw.headers) ?? "unknown"}`);
            const allowance = await takeHourlyAllowance(allowances, `pc-compat:${bucket}`, COMPAT_REPORTS_PER_HOUR, at);
            if (!allowance.allowed) {
                return kit.refuse(429, `too many PC reports this hour`);
            }
            await prisma.pcCompatReport.create({ data: { ...report, createdAt: at }, select: { id: true } });
            return kit.answer({ ok: true });
        },
        bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: "request body too large" }, 413) }),
    );
    ingress(`pcSummary`, async (c, kit) => {
        const summary = await pcs(now());
        c.header(`cache-control`, `public, max-age=${COMPAT_SUMMARY_CACHE_MS / 1000}`);
        return kit.answer(summary);
    });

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
            if (
                !verifyExtensionPayload(
                    COMPAT_REPORTS_EXTENSION,
                    COMPAT_REPORTS_PURPOSE,
                    payload as ExtensionSignPayload,
                    signed.sig,
                    signed.document.keys,
                )
            ) {
                return kit.refuse(401, `the payload signature does not verify`);
            }
            // What every kept row is keyed by: a hash, so the fingerprint itself is never stored either.
            const sandboxHash = sha256Hex(`compat-report:${signed.fingerprint}`);
            const at = now();
            const allowance = await takeHourlyAllowance(allowances, `compat-report:${sandboxHash}`, COMPAT_REPORTS_PER_HOUR, at);
            if (!allowance.allowed) {
                return kit.refuse(
                    429,
                    `this sandbox has reported compat results ${COMPAT_REPORTS_PER_HOUR} times in the last hour; try again after ${allowance.retryAt.toISOString()}`,
                );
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
        const summary = await windows(now());
        c.header(`cache-control`, `public, max-age=${COMPAT_SUMMARY_CACHE_MS / 1000}`);
        return kit.answer(summary);
    });

    return app;
};
