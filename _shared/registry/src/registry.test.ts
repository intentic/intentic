import {
    compareEntries,
    isInternalSource,
    isOfficialRegistryUrl,
    OFFICIAL_DETERMINISTIC_SCAN_POLICY,
    OFFICIAL_DETERMINISTIC_SCANNER,
    OFFICIAL_DETERMINISTIC_SCANNER_VERSION,
    OFFICIAL_INTERNAL_REVIEW_POLICY,
    OFFICIAL_INTERNAL_REVIEWER,
    OFFICIAL_SECURITY_REVIEW_POLICY,
    OFFICIAL_SECURITY_REVIEWER,
    type RegistryEntry,
    RegistryFactsSchema,
    RegistryFileSchema,
    resolveRegistry,
} from "./registry.js";

const SHA = "9f2c1ab0d4e5f60718293a4b5c6d7e8f90a1b2c3";
const REGISTRY = "https://github.com/intentic/registry";
const REVIEW = {
    sha: SHA,
    url: "https://github.com/acme/incidents.git",
    policy: OFFICIAL_SECURITY_REVIEW_POLICY,
    reviewer: OFFICIAL_SECURITY_REVIEWER,
    reviewedAt: "2026-08-01T00:00:00.000Z",
    runId: "run-1",
    deterministic: {
        policy: OFFICIAL_DETERMINISTIC_SCAN_POLICY,
        scanner: OFFICIAL_DETERMINISTIC_SCANNER,
        version: OFFICIAL_DETERMINISTIC_SCANNER_VERSION,
        runId: "workflow-1",
    },
};
const INTERNAL = { ...REVIEW, policy: OFFICIAL_INTERNAL_REVIEW_POLICY, reviewer: OFFICIAL_INTERNAL_REVIEWER };
const github = (repo: string) => ({ source: "github", repo, sha: SHA });
const fileOf = (...plugins: readonly object[]) => ({ name: "intentic", plugins: plugins.map((plugin) => ({ kind: "extension", ...plugin })) });

const INCIDENTS = { name: "incidents", trust: "verified", securityReview: REVIEW, source: github("acme/incidents") };
const LINEAR = { name: "linear", source: github("acme/linear") };
const EVIL = { name: "evil", trust: "blocked", trustReason: "exfiltrates workspace secrets", source: github("bad/evil") };
const file = RegistryFileSchema.parse(fileOf(INCIDENTS, LINEAR, EVIL));
const resolved = (plugin: object, registry = REGISTRY): RegistryEntry | undefined => resolveRegistry(RegistryFileSchema.parse(fileOf(plugin)), undefined, registry)[0];

describe("resolveRegistry", () => {
    it("joins upstream facts by name, and checks only when they were derived from the sha the listing still pins", () => {
        const facts = RegistryFactsSchema.parse({
            scannedAt: "2026-08-01T00:00:00.000Z",
            entries: [
                { name: "linear", stars: 42, checks: { sha: SHA, manifest: "ok", bundle: "ok" } },
                { name: "incidents", checks: { sha: "b".repeat(40), manifest: "ok", bundle: "ok" } },
            ],
        });
        const [incidents, linear] = resolveRegistry(file, facts, REGISTRY);
        expect(linear).toMatchObject({ name: "linear", stars: 42, checks: { sha: SHA } });
        expect(incidents?.checks).toBeUndefined();
    });

    // Blocked rows must survive the resolve: deleting them is what hides a warning from the people who already installed
    // the thing.
    it("keeps a blocked entry, with its reason, and never admits it", () => {
        expect(resolved(EVIL)).toMatchObject({ trust: "blocked", trustReason: "exfiltrates workspace secrets", admitted: false });
        expect(resolved(EVIL, "https://github.com/acme/internal-registry")?.admitted).toBe(false);
    });

    it.each([
        ["both checks of this source", INCIDENTS, true],
        ["no review", LINEAR, false],
        ["an old scan policy", { ...INCIDENTS, securityReview: { ...REVIEW, deterministic: { ...REVIEW.deterministic, policy: "intentic-extension-deterministic-v0" } } }, false],
        ["an old scanner", { ...INCIDENTS, securityReview: { ...REVIEW, deterministic: { ...REVIEW.deterministic, version: "0.71.0" } } }, false],
        ["the scan alone, for an intentic source", { name: "docs", securityReview: { ...INTERNAL, url: "https://github.com/intentic/docs.git" }, source: github("intentic/docs") }, true],
        ["the scan alone, for anybody else's", { ...INCIDENTS, securityReview: INTERNAL }, false],
    ])("admits to the official registry by %s", (_case, plugin, admitted) => {
        expect(resolved(plugin)?.admitted).toBe(admitted);
    });

    it("leaves a third-party registry as its own trust boundary", () => {
        expect(resolved(LINEAR, "https://github.com/acme/internal-registry")?.admitted).toBe(true);
    });
});

it.each([
    ["https://github.com/intentic/extension-docs.git", true],
    ["https://github.com/Intentic/intentic", true],
    ["https://gitlab.com/intentic/extension-docs.git", false],
    ["https://github.com/intentic-evil/x.git", false],
    ["https://github.com/intentic", false],
    [undefined, false],
])("knows an internal source: %s", (url, internal) => {
    expect(isInternalSource(url)).toBe(internal);
});

it.each([
    ["https://github.com/intentic/registry.git/", true],
    ["http://github.com/intentic/registry", true],
    ["git@github.com:intentic/registry.git", true],
    ["https://github.com/INTENTIC/REGISTRY", true],
    ["https://github.com/intentic/registry-copy", false],
])("recognizes harmless spellings of the official registry so they cannot bypass admission: %s", (url, official) => {
    expect(isOfficialRegistryUrl(url)).toBe(official);
});

it("orders by verified trust, then stars, then recency, then name", () => {
    const entry = (over: Partial<RegistryEntry>): RegistryEntry => ({ name: "x", kind: "extension", trust: "listed", admitted: true, ...over });
    const ordered = [
        entry({ name: "checked", trust: "verified", stars: 1 }),
        entry({ name: "popular", stars: 900 }),
        entry({ name: "fresh", pushedAt: "2026-07-31T00:00:00Z" }),
        entry({ name: "stale", pushedAt: "2026-01-01T00:00:00Z" }),
        entry({ name: "undated a" }),
        entry({ name: "undated b" }),
    ];
    expect(ordered.toReversed().toSorted(compareEntries)).toEqual(ordered);
});

it.each([
    ["a verified row with no evidence", { name: "x", trust: "verified", source: github("x/v") }],
    ["a blocked row with no reason", { name: "x", trust: "blocked", source: github("x/b") }],
    ["evidence copied from another repository at the same sha", { ...INCIDENTS, source: github("x/changed") }],
    [
        "evidence copied from another subdirectory at the same sha",
        { ...INCIDENTS, securityReview: { ...REVIEW, path: "packages/other" }, source: { source: "git-subdir", url: REVIEW.url, path: "packages/changed", sha: SHA } },
    ],
])("refuses %s", (_case, plugin) => {
    expect(RegistryFileSchema.safeParse(fileOf(plugin)).success).toBe(false);
});

it("refuses two rows of one name", () => {
    expect(RegistryFileSchema.safeParse(fileOf(LINEAR, { ...INCIDENTS, name: "linear" })).success).toBe(false);
});
