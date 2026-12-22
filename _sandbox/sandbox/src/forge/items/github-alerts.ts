import type { ForgeAlert, ForgeAlertSeverity } from "@intentic/sandbox-contract/schemas/forge";
import { z } from "zod";
import { opt } from "../../opt.js";
import { type FetchFn, githubHeaders, json } from "../http.js";
import type { ForgeProject } from "../projects.js";
import { CiRefused } from "../refusals.js";

// GITHUB'S OWN SCANNERS ON A REPOSITORY'S DEFAULT BRANCH: the malware alerts Dependabot raises on what the lockfiles name
// (github.com/<repo>/security/malware) and the code scanning alerts (…/security/code-scanning), open ones only. Read
// oldest first, so an alert already listed never falls off the end of a read because newer ones arrived.

const PER_PAGE = 100;
// The most code scanning pages one read asks for: past a thousand open alerts, the newest wait for older ones to close.
const PAGES = 10;
const MESSAGE_KEPT = 300;

const SeveritySchema = z.enum(["critical", "high", "medium", "low"]);

const MalwareSchema = z.object({
    number: z.number(),
    html_url: z.string(),
    dependency: z.object({ package: z.object({ name: z.string() }), manifest_path: z.string().optional() }),
    security_advisory: z.object({ summary: z.string() }),
    security_vulnerability: z.object({ severity: SeveritySchema, vulnerable_version_range: z.string().optional() }),
});

const CodeScanningSchema = z.object({
    number: z.number(),
    html_url: z.string(),
    // `security_severity_level` is only on a security rule; `severity` is what any linter's rule carries.
    rule: z.object({ id: z.string(), severity: z.string().nullable().optional(), security_severity_level: SeveritySchema.nullable().optional() }),
    most_recent_instance: z.object({
        message: z.object({ text: z.string().optional() }).optional(),
        location: z.object({ path: z.string().optional(), start_line: z.number().optional() }).optional(),
    }),
});

const codeSeverity = (rule: z.infer<typeof CodeScanningSchema>["rule"]): ForgeAlertSeverity => rule.security_severity_level ?? (rule.severity === "error" ? "medium" : "low");

const malwareOf = (alert: z.infer<typeof MalwareSchema>): ForgeAlert => {
    const { severity, vulnerable_version_range: range } = alert.security_vulnerability;
    return {
        kind: "malware",
        number: alert.number,
        rule: alert.dependency.package.name,
        severity,
        message: `${alert.security_advisory.summary.slice(0, MESSAGE_KEPT)}${range === undefined ? "" : ` (affected: ${range})`}`,
        ...opt("path", alert.dependency.manifest_path),
        url: alert.html_url,
    };
};

const codeScanningOf = (alert: z.infer<typeof CodeScanningSchema>): ForgeAlert => {
    const { message, location } = alert.most_recent_instance;
    return {
        kind: "code-scanning",
        number: alert.number,
        rule: alert.rule.id,
        severity: codeSeverity(alert.rule),
        // CodeQL says a line once for each way the value gets there, often the same line many times over.
        message: [...new Set((message?.text ?? "").split("\n"))].join(" ").slice(0, MESSAGE_KEPT),
        ...opt("path", location?.path),
        ...opt("line", location?.start_line === undefined || location.start_line < 1 ? undefined : location.start_line),
        url: alert.html_url,
    };
};

// A scanner that is not switched on for the repository, which is no alerts rather than a failed read: 404 "no analysis
// found", and 403 in the words matched below (seen 2026-12-22, and in GitHub's REST reference).
const switchedOff = (error: Error): boolean =>
    error instanceof CiRefused &&
    // allow(dependency-text): GitHub answers a scanner switched off and a token that may not read it with the same 403; only the message tells them apart, and an unmatched wording is thrown as the refusal it is.
    (error.status === 404 || (error.status === 403 && /not enabled|must be enabled|disabled|archived/iu.test(error.body)));

export const githubAlerts = async (fetchFn: FetchFn, project: ForgeProject): Promise<ForgeAlert[]> => {
    const page = async <T extends z.ZodType>(path: string, schema: T, what: string): Promise<z.infer<T>[]> => {
        try {
            const answer = await fetchFn(`${project.account.apiBase}/repos/${project.project}${path}&state=open&sort=created&direction=asc&per_page=${PER_PAGE}`, {
                headers: githubHeaders(project.account.token),
            });
            return z.array(schema).parse(await json<unknown>(answer, what));
        } catch (error) {
            if (error instanceof Error && switchedOff(error)) {
                return [];
            }
            throw error;
        }
    };
    const malware = await page("/dependabot/alerts?classification=malware", MalwareSchema, "GitHub's malware alerts");
    const code: z.infer<typeof CodeScanningSchema>[] = [];
    for (let number = 1; number <= PAGES; number += 1) {
        const read = await page(`/code-scanning/alerts?page=${number}`, CodeScanningSchema, "GitHub's code scanning alerts");
        code.push(...read);
        if (read.length < PER_PAGE) {
            break;
        }
    }
    return [...malware.map(malwareOf), ...code.map(codeScanningOf)];
};
