import { CompatSummarySchema, type CompatReportRecord } from "@intentic/api-contract/ingress";
import type { PrismaClient } from "@intentic/prisma";
import { signExtensionPayload, signIdentity, type S2sKeySetV2 } from "@intentic/sandbox-contract/s2s";
import type { SandboxIdentityV2 } from "@intentic/sandbox-contract/schemas/s2s-identity";
import { keySetFor } from "@intentic/sandbox-contract/protocol/s2s/s2s.testing";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { Hono } from "hono";
import { type Logger, pino } from "pino";
import { z } from "zod";
import { DAY_MS, HOUR_MS } from "../durations.js";
import { memoryAllowances } from "../testing.js";
import { COMPAT_REPORTS_PER_HOUR, COMPAT_SUMMARY_CACHE_MS, compatHttpRoutes, compatSummaryOf, type CompatReportRow } from "./compat.routes.js";

// Compat reports are authenticated by the signature the body carries, not a connect token, so the suite signs real
// payloads with real key sets throughout: the platform's whole job here is checking them.

const logger: Logger = pino({ level: `silent` });
const START = new Date(`2026-12-10T12:00:00Z`).getTime();

const KEYS = new Map<string, S2sKeySetV2>();
const keysOf = (name: string): S2sKeySetV2 => {
    const held = KEYS.get(name) ?? keySetFor(name);
    KEYS.set(name, held);
    return held;
};

const identityOf = (name: string): SandboxIdentityV2 =>
    signIdentity({ sandbox: `sandbox-${name}`, name, host: `${name}.sbx.test`, domains: [], issuedAt: START - DAY_MS }, keysOf(name));

interface RecordFacts {
    readonly catalogId?: string;
    readonly op?: "install" | "run";
    readonly tier?: "wine" | "proton" | "steam" | "vm";
    readonly host?: "cpu" | "gpu" | "screen";
    readonly wine?: string;
    readonly ok?: boolean;
    readonly rating?: "up" | "down";
}

const recordOf = (facts: RecordFacts = {}): CompatReportRecord => {
    const record: CompatReportRecord = {
        catalogId: facts.catalogId ?? `notepad-plus-plus`,
        op: facts.op ?? `run`,
        tier: facts.tier ?? `wine`,
        host: facts.host ?? `cpu`,
        ok: facts.ok ?? true,
    };
    if (facts.wine !== undefined) {
        record.wine = facts.wine;
    }
    if (facts.rating !== undefined) {
        record.rating = facts.rating;
    }
    return record;
};

// A signed report as the extension's backend posts it: payload, signature, fingerprint and document.
const reportOf = (name: string, records: readonly ReturnType<typeof recordOf>[], sign: { extension?: string; purpose?: string } = {}) => {
    const payload = {
        v: 1 as const,
        extension: `intentic.windows-apps`,
        version: `1.2.3`,
        records: [...records],
    };
    const keys = keysOf(name);
    const extension = sign.extension ?? `intentic.windows-apps`;
    const purpose = sign.purpose ?? `compat-report`;
    return {
        payload,
        signed: {
            domain: `ext:${extension}/${purpose}`,
            sig: signExtensionPayload(extension, purpose, payload, keys),
            fingerprint: keys.fingerprint,
            document: identityOf(name),
        },
    };
};

/* THE REPORT TABLE IN MEMORY: createMany appends with the next seq, and the summary's query answers the window's rows.
 * Which of them Postgres leaves out is the query's own (e2e/platform-queries.e2e.test.ts); the arithmetic is over any set
 * that holds each sandbox's latest. */
interface StoredRow extends CompatReportRow {
    readonly id: string;
}

const fakePrisma = () => {
    const rows: StoredRow[] = [];
    let seq = 0;
    const compatReport = {
        createMany: async ({ data }: { data: readonly Omit<StoredRow, "id" | "seq">[] }) => {
            for (const row of data) {
                seq += 1;
                rows.push({ id: `r${seq}`, seq, ...row });
            }
            return { count: data.length };
        },
    };
    const $queryRaw = jest.fn(async (_sql: TemplateStringsArray, since: Date) => rows.filter((row) => row.createdAt.getTime() >= since.getTime()));
    // SAFETY: only the two calls the compat routes make, each in the shape they read.
    const prisma: PrismaClient = { compatReport, $queryRaw } as never;
    const failNext = () => void $queryRaw.mockImplementationOnce(() => Promise.reject(new Error(`no database`)));
    return { prisma, rows, computed: () => $queryRaw.mock.calls.length, failNext };
};

const AnswerSchema = z.union([z.object({ ok: z.literal(true) }), z.object({ error: z.string() }), CompatSummarySchema]);

const compat = () => {
    let now = START;
    const { prisma, rows, computed, failNext } = fakePrisma();
    const host = new Hono<{ Variables: { logger: Logger } }>();
    host.use(async (c, next) => {
        c.set(`logger`, logger);
        await next();
    });
    host.route(`/compat`, compatHttpRoutes({ prisma, allowances: memoryAllowances(), now: () => new Date(now) }));
    const post = async (body: unknown) => {
        const response = await host.request(`/compat/reports`, {
            method: `POST`,
            headers: { "content-type": `application/json` },
            body: JSON.stringify(body),
        });
        return { status: response.status, body: AnswerSchema.parse(await response.json()) };
    };
    const summary = async () => {
        const response = await host.request(`/compat/summary`);
        return { status: response.status, headers: response.headers, body: CompatSummarySchema.parse(await response.json()) };
    };
    return {
        post,
        summary,
        rows,
        computed,
        failNext,
        advance: (ms: number) => {
            now += ms;
        },
    };
};

describe(`compat reports`, () => {
    it(`stores a good signed report keyed by a hash of the fingerprint, never the document`, async () => {
        const api = compat();
        const answer = await api.post(reportOf(`sandbox-a`, [recordOf({ catalogId: `notepad-plus-plus` }), recordOf({ catalogId: `vlc`, op: `install`, wine: `wine-11.0` })]));
        expect(answer).toEqual({ status: 200, body: { ok: true } });
        expect(api.rows).toHaveLength(2);
        const hash = sha256Hex(`compat-report:${keysOf(`sandbox-a`).fingerprint}`);
        expect(api.rows[0]).toMatchObject({ sandboxHash: hash, catalogId: `notepad-plus-plus`, op: `run`, ok: true, rating: null });
        // Nothing the document or fingerprint said survives: no isk fingerprint, no sandbox name, no keys.
        expect(JSON.stringify(api.rows)).not.toContain(keysOf(`sandbox-a`).fingerprint);
        expect(JSON.stringify(api.rows)).not.toContain(`sandbox-a`);
    });

    it(`refuses a payload whose signature does not verify`, async () => {
        const api = compat();
        const good = reportOf(`sandbox-a`, [recordOf()]);
        const tampered = { ...good, payload: { ...good.payload, version: `9.9.9` } };
        expect(await api.post(tampered)).toMatchObject({ status: 401, body: { error: expect.stringContaining(`signature`) } });
        const hsig = good.signed.sig.hsig;
        const forgedSig = { ...good, signed: { ...good.signed, sig: { hsig: `${hsig.startsWith(`A`) ? `B` : `A`}${hsig.slice(1)}` } } };
        expect((await api.post(forgedSig)).status).toBe(401);
        expect(api.rows).toHaveLength(0);
    });

    it(`refuses a signature made for another extension or purpose, and a document that does not verify`, async () => {
        const api = compat();
        const otherExtension = reportOf(`sandbox-a`, [recordOf()], { extension: `intentic.other-app` });
        expect(await api.post(otherExtension)).toMatchObject({ status: 401, body: { error: expect.stringContaining(`not ext:intentic.windows-apps/compat-report`) } });
        const otherPurpose = reportOf(`sandbox-a`, [recordOf()], { purpose: `telemetry` });
        expect((await api.post(otherPurpose)).status).toBe(401);
        const badDocument = reportOf(`sandbox-a`, [recordOf()]);
        const forged = { ...badDocument, signed: { ...badDocument.signed, document: { ...badDocument.signed.document, name: `impostor` } } };
        expect(await api.post(forged)).toMatchObject({ status: 401, body: { error: expect.stringContaining(`identity document`) } });
        expect(api.rows).toHaveLength(0);
    });

    it(`refuses bodies that do not read: another extension's payload, too many records, a bad field`, async () => {
        const api = compat();
        const wrongExtension = reportOf(`sandbox-a`, [recordOf()]);
        const relabeled = { ...wrongExtension, payload: { ...wrongExtension.payload, extension: `intentic.other-app` } };
        expect((await api.post(relabeled)).status).toBe(400);
        const tooMany = reportOf(`sandbox-a`, Array.from({ length: 501 }, () => recordOf()));
        expect((await api.post(tooMany)).status).toBe(400);
        const badWine = reportOf(`sandbox-a`, [recordOf({ wine: `w`.repeat(33) })]);
        expect((await api.post(badWine)).status).toBe(400);
        const badOp = JSON.parse(JSON.stringify(reportOf(`sandbox-a`, [recordOf()])));
        badOp.payload.records[0].op = `delete`;
        expect((await api.post(badOp)).status).toBe(400);
        expect(await api.post({})).toMatchObject({ status: 400 });
        expect(api.rows).toHaveLength(0);
    });

    it(`allows ${COMPAT_REPORTS_PER_HOUR} reports an hour per sandbox fingerprint, then 429`, async () => {
        const api = compat();
        const report = reportOf(`sandbox-a`, [recordOf()]);
        for (let index = 0; index < COMPAT_REPORTS_PER_HOUR; index += 1) {
            expect((await api.post(report)).status).toBe(200);
        }
        expect(await api.post(report)).toMatchObject({ status: 429, body: { error: expect.stringContaining(`in the last hour`) } });
        expect((await api.post(reportOf(`sandbox-b`, [recordOf()]))).status).toBe(200);
        api.advance(HOUR_MS);
        expect((await api.post(report)).status).toBe(200);
    });
});

describe(`compat summary`, () => {
    const row = (over: Partial<CompatReportRow> & Pick<CompatReportRow, "sandboxHash" | "catalogId">): CompatReportRow => ({
        op: `run`,
        ok: true,
        rating: null,
        createdAt: new Date(START),
        seq: 1,
        ...over,
    });

    it(`counts distinct sandboxes per entry, and works by latest run and latest rating`, () => {
        const now = new Date(START + DAY_MS);
        const rows: CompatReportRow[] = [
            // sandbox-a: latest run ok, no rating → works.
            row({ sandboxHash: `a`, catalogId: `app`, createdAt: new Date(START), seq: 1 }),
            // sandbox-b: latest run ok but latest rating down → not works.
            row({ sandboxHash: `b`, catalogId: `app`, createdAt: new Date(START), seq: 2, rating: `down` }),
            // sandbox-c: install only → total, never works.
            row({ sandboxHash: `c`, catalogId: `app`, op: `install`, createdAt: new Date(START), seq: 3 }),
            // sandbox-d: latest run failed → not works.
            row({ sandboxHash: `d`, catalogId: `app`, createdAt: new Date(START), seq: 4, ok: false }),
            // sandbox-e: failed run then ok run → works (latest run ok).
            row({ sandboxHash: `e`, catalogId: `app`, createdAt: new Date(START), seq: 5, ok: false }),
            row({ sandboxHash: `e`, catalogId: `app`, createdAt: new Date(START + 1000), seq: 6, ok: true }),
            // sandbox-f: down rating then up → works.
            row({ sandboxHash: `f`, catalogId: `app`, createdAt: new Date(START), seq: 7, rating: `down` }),
            row({ sandboxHash: `f`, catalogId: `app`, createdAt: new Date(START + 1000), seq: 8, rating: `up` }),
            // sandbox-g: ok run then failed run → not works.
            row({ sandboxHash: `g`, catalogId: `app`, createdAt: new Date(START), seq: 9, ok: true }),
            row({ sandboxHash: `g`, catalogId: `app`, createdAt: new Date(START + 1000), seq: 10, ok: false }),
            // sandbox-h: reported another entry only.
            row({ sandboxHash: `h`, catalogId: `game`, createdAt: new Date(START), seq: 11 }),
            // sandbox-i: reported `app` but outside the 180-day window → counted nowhere.
            row({ sandboxHash: `i`, catalogId: `app`, createdAt: new Date(START - 181 * DAY_MS), seq: 12 }),
        ];
        expect(compatSummaryOf(rows, now)).toEqual({
            generatedAt: now.toISOString(),
            entries: {
                app: { works: 3, total: 7 },
                game: { works: 1, total: 1 },
            },
        });
    });

    it(`is served over GET with a cache window, recomputed once it passes`, async () => {
        const api = compat();
        await api.post(reportOf(`sandbox-a`, [recordOf({ catalogId: `notepad-plus-plus` })]));
        await api.post(reportOf(`sandbox-b`, [recordOf({ catalogId: `notepad-plus-plus`, rating: `down` })]));
        const first = await api.summary();
        expect(first.status).toBe(200);
        expect(first.headers.get(`cache-control`)).toBe(`public, max-age=300`);
        expect(first.body.entries[`notepad-plus-plus`]).toEqual({ works: 1, total: 2 });
        // Within the cache window a new report is not counted yet.
        await api.post(reportOf(`sandbox-c`, [recordOf({ catalogId: `notepad-plus-plus` })]));
        expect((await api.summary()).body.entries[`notepad-plus-plus`]).toEqual({ works: 1, total: 2 });
        api.advance(COMPAT_SUMMARY_CACHE_MS);
        expect((await api.summary()).body.entries[`notepad-plus-plus`]).toEqual({ works: 2, total: 3 });
    });

    it(`is computed once for the reads that come together when the window has passed`, async () => {
        const api = compat();
        await api.post(reportOf(`sandbox-a`, [recordOf({ catalogId: `notepad-plus-plus` })]));
        const answers = await Promise.all(Array.from({ length: 20 }, () => api.summary()));
        expect(answers.map((answer) => answer.body.entries[`notepad-plus-plus`])).toEqual(Array.from({ length: 20 }, () => ({ works: 1, total: 1 })));
        expect(api.computed()).toBe(1);
        api.advance(COMPAT_SUMMARY_CACHE_MS);
        await api.summary();
        expect(api.computed()).toBe(2);
    });

    it(`is computed again after a computation that failed`, async () => {
        const api = compat();
        await api.post(reportOf(`sandbox-a`, [recordOf({ catalogId: `notepad-plus-plus` })]));
        api.failNext();
        await expect(api.summary()).rejects.toThrow();
        expect((await api.summary()).body.entries[`notepad-plus-plus`]).toEqual({ works: 1, total: 1 });
    });
});
