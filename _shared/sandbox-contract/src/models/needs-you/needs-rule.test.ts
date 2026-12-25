import { STATE_DIR } from "@intentic/constants";
import type { Environment } from "../../schemas/environment.js";
import type { HostSummary } from "../../schemas/hosts.js";
import type { DiskPressure } from "../../schemas/metrics.js";
import { type NeedsYouRow, NeedsYouSchema } from "../../schemas/needs-you.js";
import { type NeedsYouClient, needsYouOf, type NeedsYouFacts, type NeedsYouSource, readNeedsYou } from "./needs-rule.js";

// Which rows "Needs you" has: one rule, drawn by the editor and the phone, which each had one of their own before.

const NOW = Date.parse("2026-12-24T09:00:00.000Z");
const BARE: NeedsYouFacts = { now: NOW, maintains: true, hosted: false };
const kinds = (rows: readonly NeedsYouRow[]): string[] => rows.map((row) => row.kind);
const rowsOf = (facts: Partial<NeedsYouFacts>): NeedsYouRow[] => needsYouOf({ ...BARE, ...facts });

const providers = (more: Partial<NonNullable<NeedsYouFacts["providers"]>>): NonNullable<NeedsYouFacts["providers"]> => ({ native: [], agents: [], endpoints: [], loops: {}, ...more });
const waiting = (more: Partial<Environment> = {}): Environment => ({ approved: { hash: "new", content: "RUN true" }, appliedHash: "old", ...more }) as Environment;
const host = (more: Partial<HostSummary>): HostSummary => ({ id: "studio", platform: "linux", environments: [], online: false, ...more }) as HostSummary;
const pressure = (level: DiskPressure["level"]): DiskPressure => ({ level, freeBytes: 5, totalBytes: 100, measuredAt: 1, using: [] });

test("says nothing of a sandbox nothing was read of", () => {
    expect(needsYouOf(BARE)).toEqual([]);
});

test("asks for an AI account only once the read says nothing here can run a turn", () => {
    expect(kinds(rowsOf({ providers: providers({}) }))).toEqual(["noAccount"]);
    expect(rowsOf({ providers: providers({ native: ["claude"] }) })).toEqual([]);
    expect(rowsOf({ providers: providers({ agents: [{ id: "goose", label: "Goose" }] }) })).toEqual([]);
    expect(rowsOf({ providers: providers({ endpoints: [{ id: "endpoint/gemini", label: "Gemini", kind: "endpoint" }] }) })).toEqual([]);
    // Weights that only take decisions answer nobody.
    expect(kinds(rowsOf({ providers: providers({ endpoints: [{ id: "endpoint/judge", label: "Judge", kind: "localmodel", produces: ["decisions"] }] }) }))).toEqual(["noAccount"]);
});

describe("an approved environment not in yet", () => {
    const building = { state: "building" as const, hash: "new", startedAt: new Date(NOW - 60_000).toISOString() };

    test("asks for the rebuild, and never while the platform is building it", () => {
        expect(rowsOf({ environment: waiting() })).toEqual([{ kind: "rebuild", owed: true }]);
        expect(rowsOf({ environment: waiting(), build: { build: building, applied: null } })).toEqual([{ kind: "building", owed: false }]);
        // A build of some other recipe says nothing of this one.
        expect(kinds(rowsOf({ environment: waiting(), build: { build: { ...building, hash: "older" }, applied: null } }))).toEqual(["rebuild"]);
        expect(rowsOf({ environment: waiting({ appliedHash: "new" }) })).toEqual([]);
    });

    test("is building once the computer was handed the rebuild or the live apply", () => {
        const wait = (more: object) => ({ host: "studio", hash: "new", requestedAt: 1, waitingOn: [], ...more }) as unknown as NonNullable<Environment["rebuildWhenIdle"]>;
        expect(kinds(rowsOf({ environment: waiting({ rebuildWhenIdle: wait({ phase: "rebuilding" }) }) }))).toEqual(["building"]);
        expect(kinds(rowsOf({ environment: waiting({ rebuildWhenIdle: wait({ phase: "rebuilding", live: true }) }) }))).toEqual(["building"]);
        // Refused: the rebuild is the step left.
        const refused = waiting({ liveApply: { eligible: true } as Environment["liveApply"], rebuildWhenIdle: wait({ phase: "failed", live: true }) });
        expect(kinds(rowsOf({ environment: refused, appliesLive: true }))).toEqual(["rebuild"]);
    });

    test("is an apply where the change only adds and the computer can put it in without a restart", () => {
        const eligible = waiting({ liveApply: { eligible: true } as Environment["liveApply"] });
        expect(kinds(rowsOf({ environment: eligible, appliesLive: true }))).toEqual(["apply"]);
        expect(kinds(rowsOf({ environment: eligible, appliesLive: false }))).toEqual(["rebuild"]);
    });

    test("a proposal waits beside it until it is the section already approved", () => {
        const proposal = { hash: "p", content: "RUN true" } as Environment["proposal"];
        expect(kinds(rowsOf({ environment: { proposal } as Environment }))).toEqual(["proposal"]);
        expect(rowsOf({ environment: { proposal, custom: { hash: "p", content: "RUN true" } } as Environment })).toEqual([]);
    });
});

test("names each computer that is gone and each whose CI disk is not kept", () => {
    const trouble = { kind: "held" as const, since: 2, drive: "C:", freeBytes: 1, totalBytes: 100 };
    expect(rowsOf({ hosts: [host({ id: "rog", ciDisk: trouble }), host({ away: { since: 1 } }), host({ id: "here" })] })).toEqual([
        { kind: "away", owed: true, device: "studio", since: 1 },
        { kind: "ciDisk", owed: true, device: "rog", trouble },
    ]);
});

test("warns of a disk under a tenth free, not of one the sandbox is still clearing by itself", () => {
    expect(rowsOf({ disk: pressure("low") })).toEqual([{ kind: "disk", owed: true, pressure: pressure("low") }]);
    expect(rowsOf({ disk: pressure("reaping") })).toEqual([]);
});

test("says work has nowhere to go only once somebody made some, and its files are on one machine only where intentic runs it", () => {
    expect(kinds(rowsOf({ remotes: { repos: [] }, names: [".intentic", "my-app"] }))).toEqual(["noRemote"]);
    expect(rowsOf({ remotes: { repos: [] }, names: [".intentic", "refs"] })).toEqual([]);
    expect(rowsOf({ remotes: { repos: [{ repo: "my-app", host: "github.com", project: "me/my-app" }] }, names: ["my-app"] })).toEqual([]);
    const sync = { enrolled: false, syncing: false, available: true };
    expect(kinds(rowsOf({ hosted: true, sync }))).toEqual(["noCopy"]);
    expect(rowsOf({ sync })).toEqual([]);
});

test("an update is worth knowing, and says when it is only a restart away", () => {
    expect(rowsOf({ info: { updateAvailable: true, latest: "2.0.0" } })).toEqual([{ kind: "update", owed: false, staged: false }]);
    expect(rowsOf({ info: { updateAvailable: true, latest: "2.0.0", staged: { version: "2.0.0", channel: "stable", at: 1 } } })).toEqual([{ kind: "update", owed: false, staged: true }]);
    // A newer release overtook the one downloaded.
    expect(rowsOf({ info: { updateAvailable: true, latest: "2.1.0", staged: { version: "2.0.0", channel: "stable", at: 1 } } })).toEqual([{ kind: "update", owed: false, staged: false }]);
});

describe("an approved environment and a newer release waiting together", () => {
    const named = (more: Partial<Environment> = {}): Environment => waiting({ container: "intentic-sandbox-demo", ...more });
    const released = { updateAvailable: true, latest: "2.0.0" };
    const staged = { ...released, staged: { version: "2.0.0", channel: "stable", at: 1 } };

    test("are one row, the update that brings both, owed as the environment is", () => {
        expect(rowsOf({ environment: named(), info: staged })).toEqual([{ kind: "update", owed: true, staged: true, environment: true }]);
        expect(rowsOf({ environment: named(), info: released })).toEqual([{ kind: "update", owed: true, staged: false, environment: true }]);
        expect(rowsOf({ hosted: true, environment: waiting(), info: released })).toEqual([{ kind: "update", owed: true, staged: false, environment: true }]);
        // Never an apply beside it: the computer refuses one once the release is downloaded.
        const eligible = named({ liveApply: { eligible: true } as Environment["liveApply"] });
        expect(kinds(rowsOf({ environment: eligible, appliesLive: true, info: staged }))).toEqual(["update"]);
    });

    test("owe nothing while the release is still being downloaded", () => {
        const downloading = { ...released, preparing: { phase: "pull", at: 1 } } as unknown as NeedsYouFacts["info"];
        expect(rowsOf({ environment: named(), info: downloading })).toEqual([{ kind: "update", owed: false, staged: false, environment: true }]);
    });

    test("say only that the environment is building once the platform is at it, since that build is on the release", () => {
        const build = { state: "building" as const, hash: "new", startedAt: new Date(NOW - 60_000).toISOString() };
        expect(kinds(rowsOf({ hosted: true, environment: waiting(), info: released, build: { build, applied: null } }))).toEqual(["building"]);
    });

    test("stay two where the recipe does not build, so the release is not held back by it", () => {
        const failed = { state: "failed" as const, hash: "new", startedAt: new Date(NOW - 60_000).toISOString() };
        expect(kinds(rowsOf({ hosted: true, environment: waiting(), info: released, build: { build: failed, applied: null } }))).toEqual(["rebuild", "update"]);
    });
});

test("extensions, contacts and a moved extension are a maintainer's to answer", () => {
    const facts: Partial<NeedsYouFacts> = {
        extensions: { pending: [{}, {}] },
        movedExtension: "Issues moved",
        threads: { threads: [{ unread: 2 }, { unread: 0 }], requests: 1 } as unknown as NeedsYouFacts["threads"],
    };
    expect(kinds(rowsOf(facts))).toEqual(["movedExtension", "extensions", "unread", "contacts"]);
    expect(rowsOf({ ...facts, maintains: false })).toEqual([{ kind: "unread", owed: true, count: 1 }]);
});

test("heads the list with what stops everything", () => {
    const facts: Partial<NeedsYouFacts> = {
        providers: providers({}),
        disk: pressure("critical"),
        settings: { gpu: { shells: "all", pausedFor: "Xid 79" } },
        environment: waiting(),
        info: { updateAvailable: true },
    };
    const rows = rowsOf(facts);
    expect(kinds(rows)).toEqual(["disk", "gpu", "noAccount", "rebuild", "update"]);
    expect(NeedsYouSchema.parse({ rows })).toEqual({ rows });
});

describe("the reads", () => {
    // Every read refused but the ones a test answers, each noted as it is asked.
    const source = (answers: Record<string, unknown>, more: Partial<NeedsYouSource> = {}) => {
        const asked: string[] = [];
        const group = (name: string) =>
            new Proxy({}, {
                get: (_target, method) => async () => {
                    const route = `${name}.${String(method)}`;
                    asked.push(route);
                    if (!(route in answers)) {
                        throw new Error(`${route} is refused`);
                    }
                    return answers[route];
                },
            });
        // SAFETY: a stand-in that answers any procedure by its name; the reads above say which it holds.
        const client = new Proxy({}, { get: (_target, name) => group(String(name)) }) as unknown as NeedsYouClient;
        const failed: string[] = [];
        const reads: NeedsYouSource = {
            client,
            maintains: true,
            hosted: false,
            slug: () => "demo",
            hostedBuild: () => Promise.reject(new Error("not hosted")),
            topLevel: async () => ["my-app"],
            movedExtension: async () => undefined,
            failed: (error) => failed.push(String(error)),
            ...more,
        };
        return { reads, asked, failed };
    };

    test("a read that fails takes only its own row with it", async () => {
        const { reads, failed } = source({ "providers.list": providers({}), "git.remoteRepos": { repos: [] } });
        expect(kinds(await readNeedsYou(reads))).toEqual(["noAccount", "noRemote"]);
        expect(failed).toContain("Error: git.backup is refused");
    });

    test("asks the platform of a build only over a waiting environment of a hosted sandbox", async () => {
        let builds = 0;
        const hostedBuild = async () => {
            builds += 1;
            return { build: { state: "building" as const, hash: "new", startedAt: new Date().toISOString() }, applied: null };
        };
        const quiet = source({ "environment.view": waiting({ appliedHash: "new" }) }, { hosted: true, hostedBuild });
        expect(await readNeedsYou(quiet.reads)).toEqual([]);
        expect(builds).toBe(0);
        const owed = source({ "environment.view": waiting() }, { hosted: true, hostedBuild });
        expect(kinds(await readNeedsYou(owed.reads))).toEqual(["building"]);
        expect(builds).toBe(1);
    });

    test("reads the starter's history only while it is all there is, and asks a member below maintainer nothing they may not read", async () => {
        const seed = { "git.remoteRepos": { repos: [] }, "git.log": { repo: "site", branch: "main", hasMore: false, commits: [{}] }, "git.changes": { repos: [] } };
        const fresh = source(seed, { topLevel: async () => [STATE_DIR, "site"] });
        expect(await readNeedsYou(fresh.reads)).toEqual([]);
        expect(fresh.asked).toContain("git.log");
        const work = source(seed, { maintains: false });
        expect(kinds(await readNeedsYou(work.reads))).toEqual(["noRemote"]);
        for (const route of ["git.log", "system.diskPressure", "members.requests", "extensions.list"]) {
            expect(work.asked).not.toContain(route);
        }
    });

    test("does not ask the history of a starter site git cannot read, and counts the site as work", async () => {
        const site = { repo: "site", conflicted: [], staged: [], unstaged: [], error: "fatal: not a git repository: /data/history/gits/site" };
        const lost = source({ "git.remoteRepos": { repos: [] }, "git.changes": { repos: [site] } }, { topLevel: async () => [STATE_DIR, "site"] });
        expect(kinds(await readNeedsYou(lost.reads))).toEqual(["noRemote"]);
        expect(lost.asked).not.toContain("git.log");
    });
});
