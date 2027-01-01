import { PcSummarySchema } from "@intentic/api-contract/ingress";
import type { PrismaClient } from "@intentic/prisma";
import { memoryAllowances } from "../testing.js";
import { COMPAT_REPORTS_PER_HOUR, COMPAT_SUMMARY_CACHE_MS, compatHttpRoutes } from "./compat.routes.js";
import type { PcCount } from "./pc.js";

const report = {
    maker: "ASUS",
    model: "ROG Strix G731GV",
    version: "2026.12.31.946",
    devices: [{ bus: "pci", id: "8086:abcd", driver: "i915" }],
    answers: { sound: "yes", camera: "skip" },
};

const setup = () => {
    let now = Date.parse("2027-01-01T00:00:00Z");
    const rows: PcCount[] = [];
    const create = jest.fn(async (_args: unknown) => ({ id: 1 }));
    const query = jest.fn(async () => rows);
    // SAFETY: the two operations used on the PC routes, returning a selected id and aggregate rows.
    const prisma: PrismaClient = { pcCompatReport: { create }, $queryRaw: query } as never;
    const api = compatHttpRoutes({ prisma, allowances: memoryAllowances(), now: () => new Date(now) });
    return {
        create,
        query,
        rows,
        advance: (ms: number) => {
            now += ms;
        },
        post: (body: unknown) => api.request("/pcs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
        summary: async () => PcSummarySchema.parse(await (await api.request("/pcs/summary")).json()),
    };
};

describe("opt-in PC reports", () => {
    it("stores exactly the preview plus server time and refuses private fields", async () => {
        const { post, create } = setup();
        for (const invalid of [
            { serial: "SN123" },
            { maker: "homewifi" },
            { model: "laptop.local" },
            { answers: { camera: "a sentence" } },
            { devices: [{ ...report.devices[0], address: "aa:bb:cc:dd:ee:ff" }] },
            { devices: [{ ...report.devices[0], driver: "Some One" }] },
        ]) {
            expect((await post({ ...report, ...invalid })).status).toBe(400);
        }
        expect((await post({ ...report, extra: "x".repeat(17000) })).status).toBe(413);
        expect(create).not.toHaveBeenCalled();
        expect((await post(report)).status).toBe(200);
        expect(create).toHaveBeenCalledWith({ data: { ...report, createdAt: new Date("2027-01-01") }, select: { id: true } });
    });

    it("caps reports and reopens the next hour", async () => {
        const { post, advance } = setup();
        for (let i = 0; i < COMPAT_REPORTS_PER_HOUR; i++) {
            expect((await post(report)).status).toBe(200);
        }
        expect((await post(report)).status).toBe(429);
        advance(3600001);
        expect((await post(report)).status).toBe(200);
    });

    it("caches even an empty list and keeps a model with no answers separate from a no", async () => {
        const { summary, query, advance, rows } = setup();
        expect((await summary()).models).toEqual([]);
        const first = { maker: "ASUS", model: report.model, lastReported: new Date("2026-12-31"), reports: 3 };
        rows.push(
            { ...first, question: "sound", yes: 2, no: 1 },
            { ...first, question: "wake", yes: 0, no: 1 },
            { ...first, model: "ROG Strix G731GW", question: null, yes: 0, no: 0 },
        );
        expect((await summary()).models).toEqual([]);
        advance(COMPAT_SUMMARY_CACHE_MS);
        const [result] = await Promise.all([summary(), summary()]);
        expect(query).toHaveBeenCalledTimes(2);
        expect(result.models).toEqual([
            { ...first, lastReported: first.lastReported.toISOString(), results: { sound: { yes: 2, no: 1 }, wake: { yes: 0, no: 1 } } },
            { ...first, model: "ROG Strix G731GW", lastReported: first.lastReported.toISOString(), results: {} },
        ]);
    });
});
