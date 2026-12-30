import type { ForgeAlert, ForgeAlertKind, ForgeAlertSeverity, ForgeAlertsResponse } from "@intentic/sandbox-contract/schemas/forge";
import { z } from "zod";
import { opt } from "../../opt.js";
import { type FetchFn, githubHeaders, readJson } from "../http.js";
import type { ForgeProject } from "../projects.js";
import { CiRefused, throwOn } from "../refusals.js";

// GITHUB'S OWN SCANNERS ON A REPOSITORY'S DEFAULT BRANCH: what Dependabot raises on what the lockfiles name, malware
// (github.com/<repo>/security/malware) and known vulnerabilities (…/security/dependabot), and the code scanning alerts
// (…/security/code-scanning), open ones only. Read oldest first, so an alert already listed never falls off the end of a
// read because newer ones arrived. A list switched off is said (`off`) rather than read as empty: until 2026-12-26 the
// two looked alike, and ten repositories nobody scanned read as ten with nothing wrong.

const PER_PAGE = 100;
// The most pages of one list a read asks for: past a thousand open alerts, the newest wait for older ones to close.
const PAGES = 10;
const MESSAGE_KEPT = 300;

const SeveritySchema = z.enum(["critical", "high", "medium", "low"]);

const DependencySchema = z.object({
    number: z.number(),
    html_url: z.string(),
    dependency: z.object({ package: z.object({ name: z.string() }), manifest_path: z.string().optional(), scope: z.string().nullable().optional() }),
    security_advisory: z.object({ summary: z.string() }),
    security_vulnerability: z.object({
        severity: SeveritySchema,
        vulnerable_version_range: z.string().optional(),
        first_patched_version: z.object({ identifier: z.string() }).nullable().optional(),
    }),
});

const CodeScanningSchema = z.object({
    number: z.number(),
    html_url: z.string(),
    // `security_severity_level` is only on a security rule; `severity` is what any linter's rule carries.
    rule: z.object({
        id: z.string(),
        name: z.string().nullable().optional(),
        description: z.string().nullable().optional(),
        severity: z.string().nullable().optional(),
        security_severity_level: SeveritySchema.nullable().optional(),
    }),
    most_recent_instance: z.object({
        message: z.object({ text: z.string().optional() }).optional(),
        location: z.object({ path: z.string().optional(), start_line: z.number().optional() }).optional(),
    }),
});

const RepositorySchema = z.object({ archived: z.boolean().optional(), permissions: z.object({ admin: z.boolean().optional() }).optional() });

const codeSeverity = (rule: z.infer<typeof CodeScanningSchema>["rule"]): ForgeAlertSeverity => rule.security_severity_level ?? (rule.severity === "error" ? "medium" : "low");

const dependencyOf =
    (kind: "malware" | "dependabot") =>
    (alert: z.infer<typeof DependencySchema>): ForgeAlert => {
        const { severity, vulnerable_version_range: range, first_patched_version: patched } = alert.security_vulnerability;
        // The version that fixes it already says which ones are affected; what malware got into is said either way.
        const said = range !== undefined && (kind === "malware" || !patched);
        return {
            kind,
            number: alert.number,
            rule: alert.dependency.package.name,
            severity,
            message: `${alert.security_advisory.summary.slice(0, MESSAGE_KEPT)}${said ? ` (affected: ${range})` : ""}`,
            ...opt("path", alert.dependency.manifest_path),
            ...opt("fixedIn", patched?.identifier),
            ...opt("dev", alert.dependency.scope === "development" ? true : undefined),
            url: alert.html_url,
        };
    };

// What Scorecard puts around what it found (seen 2026-12-30): its score, a pointer to a part of GitHub's own page, and in
// place of a file, words saying there is none.
const SCORE = /^score is -?\d+: | -- score normalized to -?\d+/gu;
const PAGE_POINTER = /^Click Remediation section below/u;
const NO_FILE = "no file associated with this alert";

// The alert's name in plain words. CodeQL describes its rule ("Insecure temporary file"). Scorecard only repeats the
// rule's name there ("SAST"), and says what it found on its message's first line, in lower case.
const titleOf = ({ id, name, description }: z.infer<typeof CodeScanningSchema>["rule"], said: string): string | undefined => {
    const described = description && description !== id && description !== name ? description : said.replaceAll(SCORE, "").replace(/:$/u, "");
    const title = described.trim().replace(/^[a-z]+\b/u, (word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`);
    return title === "" ? undefined : title.slice(0, MESSAGE_KEPT);
};

const codeScanningOf = (alert: z.infer<typeof CodeScanningSchema>): ForgeAlert => {
    const { message, location } = alert.most_recent_instance;
    // CodeQL says a line once for each way the value gets there, often the same line many times over.
    const lines = [...new Set((message?.text ?? "").split("\n"))].filter((line) => !PAGE_POINTER.test(line));
    const placed = location?.path !== NO_FILE;
    return {
        kind: "code-scanning",
        number: alert.number,
        rule: alert.rule.id,
        ...opt("title", titleOf(alert.rule, lines[0] ?? "")),
        severity: codeSeverity(alert.rule),
        message: lines.join(" ").slice(0, MESSAGE_KEPT),
        ...opt("path", placed ? location?.path : undefined),
        ...opt("line", !placed || location?.start_line === undefined || location.start_line < 1 ? undefined : location.start_line),
        url: alert.html_url,
    };
};

// A scanner that is not switched on for the repository, rather than a failed read: 404 "no analysis found", and 403 in
// the words matched below (seen 2026-12-22, and in GitHub's REST reference).
const switchedOff = (error: Error): boolean =>
    error instanceof CiRefused &&
    // GitHub answers a scanner switched off and a token that may not read it with the same 403; only the message tells them apart, and an unmatched wording is thrown as the refusal it is.
    (error.status === 404 || (error.status === 403 && /not enabled|must be enabled|disabled|archived/iu.test(error.body)));

// The query of the next page, as the `Link` header names it: Dependabot's lists take only its cursor, and refuse `page`.
const nextQuery = (link: string | null): string | undefined => {
    const next = /<([^>]+)>;\s*rel="next"/u.exec(link ?? "")?.[1];
    return next === undefined ? undefined : new URL(next).search;
};

export const githubAlerts = async (fetchFn: FetchFn, project: ForgeProject): Promise<ForgeAlertsResponse> => {
    const repository = `${project.account.apiBase}/repos/${project.project}`;
    const headers = githubHeaders(project.account.token);

    // Every open alert of one list, or undefined where it is switched off.
    const listed = async <T extends z.ZodType>(list: string, filter: string, schema: T, what: string): Promise<z.infer<T>[] | undefined> => {
        const read: z.infer<T>[] = [];
        let query: string | undefined = `?${filter}state=open&sort=created&direction=asc&per_page=${PER_PAGE}`;
        try {
            for (let page = 1; page <= PAGES && query !== undefined; page += 1) {
                const answer: Response = await throwOn(await fetchFn(`${repository}${list}${query}`, { headers }), what);
                read.push(...z.array(schema).parse(await readJson(answer)));
                query = nextQuery(answer.headers.get("link"));
            }
        } catch (error) {
            if (error instanceof Error && switchedOff(error)) {
                return undefined;
            }
            throw error;
        }
        return read;
    };

    const malware = await listed("/dependabot/alerts", "classification=malware&", DependencySchema, "GitHub's malware alerts");
    // One switch covers both of Dependabot's lists.
    const vulnerable = malware === undefined ? undefined : await listed("/dependabot/alerts", "classification=general&", DependencySchema, "GitHub's Dependabot alerts");
    const code = await listed("/code-scanning/alerts", "", CodeScanningSchema, "GitHub's code scanning alerts");
    const alerts = [...(malware ?? []).map(dependencyOf("malware")), ...(vulnerable ?? []).map(dependencyOf("dependabot")), ...(code ?? []).map(codeScanningOf)];

    const off: ForgeAlertKind[] = [...(vulnerable === undefined ? (["malware", "dependabot"] as const) : []), ...(code === undefined ? (["code-scanning"] as const) : [])];
    if (off.length === 0) {
        return { alerts };
    }
    const { archived, permissions } = RepositorySchema.parse(await readJson(await throwOn(await fetchFn(repository, { headers }), "GitHub's repository settings")));
    return archived !== true && permissions?.admin === true ? { alerts, off } : { alerts };
};

/** Has GitHub watch the repository's dependencies, which raises its malware and vulnerability alerts from then on. */
export const switchOnGithubAlerts = async (fetchFn: FetchFn, project: ForgeProject): Promise<void> => {
    await throwOn(
        await fetchFn(`${project.account.apiBase}/repos/${project.project}/vulnerability-alerts`, { method: "PUT", headers: githubHeaders(project.account.token) }),
        "GitHub refused to switch Dependabot alerts on",
    );
};
