import {
    OFFICIAL_DETERMINISTIC_SCANNER,
    OFFICIAL_DETERMINISTIC_SCANNER_VERSION,
    OFFICIAL_DETERMINISTIC_SCAN_POLICY,
    OFFICIAL_INTERNAL_REVIEW_POLICY,
    OFFICIAL_INTERNAL_REVIEWER,
    OFFICIAL_SECURITY_REVIEW_POLICY,
    OFFICIAL_SECURITY_REVIEWER,
    type RegistryFile,
    RegistryFileSchema,
} from "@intentic/registry";
import { admissionProblems, attestSecurityAudit, gateTargets, securityAuditTargets } from "./audit.js";

const sha = (char: string): string => char.repeat(40);
const REVIEWED_AT = "2026-08-11T12:00:00.000Z";

const review = (name: string, commit: string, runId = "run-old", url = `https://github.com/acme/${name}.git`, path?: string) => ({
    sha: commit,
    url,
    ...(path !== undefined ? { path } : {}),
    policy: OFFICIAL_SECURITY_REVIEW_POLICY,
    reviewer: OFFICIAL_SECURITY_REVIEWER,
    reviewedAt: REVIEWED_AT,
    runId,
    deterministic: {
        policy: OFFICIAL_DETERMINISTIC_SCAN_POLICY,
        scanner: OFFICIAL_DETERMINISTIC_SCANNER,
        version: OFFICIAL_DETERMINISTIC_SCANNER_VERSION,
        runId: "scan-old",
    },
});

const file = (plugins: unknown[]): RegistryFile => RegistryFileSchema.parse({ name: "intentic", plugins });
const extension = (name: string, commit: string, extra: Record<string, unknown> = {}) => ({
    name,
    kind: "extension",
    trust: "listed",
    source: { source: "github", repo: `acme/${name}`, sha: commit },
    ...extra,
});

describe("security audit targets", () => {
    test("a new extension and a changed sha need a gate; metadata-only edits reuse immutable evidence", () => {
        const base = file([
            extension("stable", sha("a"), { description: "old", securityReview: review("stable", sha("a")) }),
            extension("upgrade", sha("a"), { securityReview: review("upgrade", sha("a")) }),
        ]);
        const candidate = file([
            extension("stable", sha("a"), { description: "new", securityReview: review("stable", sha("a")) }),
            extension("upgrade", sha("b")),
            extension("new", sha("c")),
        ]);

        expect(securityAuditTargets(base, candidate)).toEqual([
            { name: "new", url: "https://github.com/acme/new.git", sha: sha("c") },
            { name: "upgrade", url: "https://github.com/acme/upgrade.git", sha: sha("b"), previousSha: sha("a") },
        ]);
    });

    test("unblocking and editing an audit record both force a fresh gate", () => {
        const base = file([
            extension("restored", sha("a"), { trust: "blocked", trustReason: "incident" }),
            extension("evidence", sha("b"), { securityReview: review("evidence", sha("b")) }),
        ]);
        const candidate = file([
            extension("restored", sha("a")),
            extension("evidence", sha("b"), { securityReview: review("evidence", sha("b"), "invented") }),
        ]);

        expect(securityAuditTargets(base, candidate).map((target) => target.name)).toEqual(["evidence", "restored"]);
    });

    test("changing the repository or subdirectory at the same sha forces a fresh gate", () => {
        const base = file([
            extension("moved", sha("a"), { securityReview: review("moved", sha("a")) }),
            {
                ...extension("repathed", sha("b"), {
                    securityReview: review("repathed", sha("b"), "run-old", "https://github.com/acme/monorepo.git", "safe"),
                }),
                source: { source: "git-subdir", url: "https://github.com/acme/monorepo.git", path: "safe", sha: sha("b") },
            },
        ]);
        const candidate = file([
            {
                ...extension("moved", sha("a")),
                source: { source: "github", repo: "elsewhere/moved", sha: sha("a") },
            },
            {
                ...extension("repathed", sha("b")),
                source: { source: "git-subdir", url: "https://github.com/acme/monorepo.git", path: "dangerous", sha: sha("b") },
            },
        ]);

        expect(securityAuditTargets(base, candidate)).toEqual([
            { name: "moved", url: "https://github.com/elsewhere/moved.git", sha: sha("a") },
            { name: "repathed", url: "https://github.com/acme/monorepo.git", path: "dangerous", sha: sha("b") },
        ]);
    });
});

describe("official admission", () => {
    test("untouched unaudited rows stay disabled while a touched row can be audited independently", () => {
        const base = file([extension("legacy", sha("a")), extension("refresh", sha("b"))]);
        const candidate = file([extension("legacy", sha("a")), extension("refresh", sha("b"), { description: "request a review" })]);
        const targets = securityAuditTargets(base, candidate);

        expect(targets.map((target) => target.name)).toEqual(["refresh"]);
        expect(admissionProblems(candidate, targets)).toEqual([]);
    });

    test("a pass binds both automated runs to the exact repository, sha and path", () => {
        const base = file([]);
        const candidate = file([extension("one", sha("a"))]);
        const targets = securityAuditTargets(base, candidate);
        // An outside source is the agent gate's to judge, and is never attested without its run.
        expect(gateTargets(targets)).toEqual(targets);
        expect(() => attestSecurityAudit(candidate, targets, undefined, "workflow-17", REVIEWED_AT)).toThrow("gate run id");

        const attested = RegistryFileSchema.parse(attestSecurityAudit(candidate, targets, "run-42", "workflow-17", REVIEWED_AT));
        expect(admissionProblems(attested, [])).toEqual([]);
        expect(attested.plugins[0]?.securityReview).toEqual({
            ...review("one", sha("a"), "run-42"),
            deterministic: { ...review("one", sha("a")).deterministic, runId: "workflow-17" },
        });
    });

    test("an intentic-org source skips the agent gate and is attested on the deterministic scan alone", () => {
        const candidate = file([extension("docs", sha("a"), { source: { source: "github", repo: "intentic/extension-docs", sha: sha("a") } })]);
        const targets = securityAuditTargets(file([]), candidate);
        expect(gateTargets(targets)).toEqual([]);

        const attested = RegistryFileSchema.parse(attestSecurityAudit(candidate, targets, undefined, "workflow-17", REVIEWED_AT));
        expect(admissionProblems(attested, [])).toEqual([]);
        expect(attested.plugins[0]?.securityReview).toMatchObject({
            url: "https://github.com/intentic/extension-docs.git",
            policy: OFFICIAL_INTERNAL_REVIEW_POLICY,
            reviewer: OFFICIAL_INTERNAL_REVIEWER,
            runId: "workflow-17",
            deterministic: { runId: "workflow-17" },
        });
        expect(securityAuditTargets(candidate, attested)).toHaveLength(1);
        expect(securityAuditTargets(attested, attested)).toEqual([]);
    });

    test("a field this version does not know stays on every row it attests or leaves alone", () => {
        const base = file([extension("one", sha("a")), extension("other", sha("b"), { nickname: "Other" })]);
        const candidate = file([extension("one", sha("c"), { nickname: "One" }), extension("other", sha("b"), { nickname: "Other" })]);
        const targets = securityAuditTargets(base, candidate);
        const attested = RegistryFileSchema.parse(attestSecurityAudit(candidate, targets, "run-42", "workflow-17", REVIEWED_AT));

        expect(targets.map((target) => target.name)).toEqual(["one"]);
        expect(attested.plugins.map((entry) => entry["nickname"])).toEqual(["One", "Other"]);
        expect(attested.plugins[1]).toEqual(candidate.plugins[1]!);
    });

    test.each([{ policy: "intentic-extension-deterministic-v0" }, { version: "0.71.0" }])("evidence from an older check (%j) is refreshed when its row is touched", (stale) => {
        const old = review("old", sha("a"));
        const securityReview = { ...old, deterministic: { ...old.deterministic, ...stale } };
        const base = file([extension("old", sha("a"), { securityReview })]);
        const candidate = file([extension("old", sha("a"), { description: "request a review", securityReview })]);

        expect(securityAuditTargets(base, base)).toEqual([]);
        expect(securityAuditTargets(base, candidate).map((target) => target.name)).toEqual(["old"]);
    });

    test("one executable subject per pull request, each from a public HTTPS host and inside its checkout", () => {
        const problemsOf = (...plugins: unknown[]): string[] => admissionProblems(file(plugins), securityAuditTargets(file([]), file(plugins)));
        const subdir = (url: string, path: string) => ({ ...extension("one", sha("c")), source: { source: "git-subdir", url, path, sha: sha("c") } });

        expect(problemsOf(extension("one", sha("a")), extension("two", sha("b")))).toEqual([expect.stringContaining("one executable extension")]);
        for (const url of ["ssh://github.com/a/b.git", "https://example.test/b.git", "https://user:pass@github.com/a/b.git", "https://github.com:8443/a/b.git", "https://github.com/a/b.git?x=1"]) {
            expect(problemsOf(subdir(url, "inside")), url).toEqual([expect.stringContaining("over HTTPS")]);
        }
        for (const path of ["../outside", "a\\..\\..\\b", "/etc", ""]) {
            expect(problemsOf(subdir("https://gitlab.com/acme/mono.git", path)), path).toEqual([expect.stringContaining("stay inside")]);
        }
        expect(problemsOf(subdir("https://codeberg.org/acme/mono.git", "packages/one"))).toEqual([]);
    });
});
