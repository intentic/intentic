import { S2sFingerprintSchema, S2sSignatureSchema, SandboxIdentitySchema } from "@intentic/sandbox-contract/schemas/s2s-identity";
import { z } from "zod";

/* COMPATIBILITY REPORTS (api compat/): an opted-in sandbox's word on how one entry of the windows-apps catalog
   installed and ran, so every sandbox can show "works on N of M sandboxes". The report is not a connect-token call:
   it is signed as the sandbox (`api.identity.sign`, domain `ext:intentic.windows-apps/compat-report`), and the
   identity document it carries is the whole credential — the platform keeps a hash of the document's fingerprint and
   nothing else about the sandbox. */

// The extension and purpose every compat signature must name; anything else is refused before a byte is stored.
export const COMPAT_REPORTS_EXTENSION = "intentic.windows-apps";
export const COMPAT_REPORTS_PURPOSE = "compat-report";
// The most install/run records one report carries.
export const COMPAT_REPORT_MAX_RECORDS = 500;

// A catalog entry's id, the catalog's own slug (extensions/windows-apps contract.ts), bounded.
const CompatCatalogIdSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u);

// One install or run of one catalog entry, as the extension's results log saw it. `rating` is the owner's latest word
// on the entry when the report was made.
export const CompatReportRecordSchema = z.strictObject({
    catalogId: CompatCatalogIdSchema,
    op: z.enum(["install", "run"]),
    tier: z.enum(["wine", "proton", "steam", "vm"]),
    host: z.enum(["cpu", "gpu", "screen"]),
    wine: z.string().max(32).optional(),
    ok: z.boolean(),
    rating: z.enum(["up", "down"]).optional(),
});
export type CompatReportRecord = z.infer<typeof CompatReportRecordSchema>;

// The signed payload itself (api.identity.sign's `payload` argument), exactly as the extension builds it.
export const CompatReportPayloadSchema = z.strictObject({
    v: z.literal(1),
    extension: z.literal(COMPAT_REPORTS_EXTENSION),
    version: z.string().min(1).max(64),
    records: z.array(CompatReportRecordSchema).max(COMPAT_REPORT_MAX_RECORDS),
});
export type CompatReportPayload = z.infer<typeof CompatReportPayloadSchema>;

// What `api.identity.sign` answers, carried whole: anyone checks the three together with verifyExtensionPayload
// after verifyIdentity.
export const CompatSignedSchema = z.strictObject({
    domain: z.string(),
    sig: S2sSignatureSchema,
    fingerprint: S2sFingerprintSchema,
    document: SandboxIdentitySchema,
});
export type CompatSigned = z.infer<typeof CompatSignedSchema>;

// POST /compat/reports: `{ payload, signed }`.
export const CompatReportBodySchema = z.strictObject({ payload: CompatReportPayloadSchema, signed: CompatSignedSchema });
export type CompatReportBody = z.infer<typeof CompatReportBodySchema>;

// GET /compat/summary: per catalog id, how many distinct sandboxes reported it in the window, and how many of those
// the latest run and rating say work.
export const CompatSummarySchema = z.object({
    generatedAt: z.string().describe("When the tally was computed, ISO 8601."),
    entries: z.record(
        z.string(),
        z.object({
            works: z.number().int().nonnegative().describe("Distinct sandboxes whose latest run was ok and whose latest rating, if any, is not down."),
            total: z.number().int().nonnegative().describe("Distinct sandboxes that reported a run or install in the window."),
        }),
    ),
});
export type CompatSummary = z.infer<typeof CompatSummarySchema>;
