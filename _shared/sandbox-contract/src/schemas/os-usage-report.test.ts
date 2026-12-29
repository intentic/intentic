import { readFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { z } from "zod";
import { IntenticOsUsageSchema } from "./intentic-os-usage.js";
import { OsUsageReportSchema } from "./os-usage-report.js";

// What may leave a PC, held to the golden's answers of `ic os telemetry show --json`.
const [sent] = z
    .object({ usage: z.array(IntenticOsUsageSchema) })
    .parse(JSON.parse(readFileSync(join(packageRoot(import.meta.url), "golden", "intentic-os.json"), "utf8"))).usage;

test("a report is the system's answer without the sandboxes' names and the browser's pages", () => {
    expect(sent).toMatchObject({ telemetry: "send", names: expect.anything(), tabs: expect.anything() });
    const report = OsUsageReportSchema.parse(sent);
    expect(report).not.toHaveProperty("names");
    expect(report).not.toHaveProperty("tabs");
    expect(sent).toEqual({ ...report, names: sent?.names, tabs: sent?.tabs });
});

test("an answer of a PC that keeps its figures is no report", () => {
    for (const telemetry of ["local", "off"]) {
        expect(OsUsageReportSchema.safeParse({ ...sent, telemetry }).success, telemetry).toBe(false);
    }
});
