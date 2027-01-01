import { STATE_DIR } from "@intentic/constants";
import type { Environment } from "../../schemas/environment.js";
import type { BackupStatus, RepoBackup } from "../../schemas/git/backup.js";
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

const building = { state: "building" as const, hash: "new", startedAt: new Date(NOW - 60_000).toISOString() };
const failedBuild = { ...building, state: "failed" as const };
const ELIGIBLE = { liveApply: { eligible: true } as Environment["liveApply"] };
const handed = (more: object): Partial<Environment> => ({ rebuildWhenIdle: { host: "studio", hash: "new", requestedAt: 1, waitingOn: [], ...more } as unknown as Environment["rebuildWhenIdle"] });
const PROPOSAL = { hash: "p", content: "RUN true" } as Environment["proposal"];
const RELEASED = { updateAvailable: true, latest: "2.0.0" };
const STAGED = { ...RELEASED, staged: { version: "2.0.0", channel: "stable", at: 1 } };
// A sandbox an `ic` can swap, so an environment and a release waiting together are one update.
const NAMED = waiting({ container: "intentic-sandbox-demo" });

test.each<[string, Partial<NeedsYouFacts>, string[]]>([
    ["nothing was read", {}, []],
    ["no AI account can run a turn", { providers: providers({}) }, ["noAccount"]],
    ["one can", { providers: providers({ native: ["claude"] }) }, []],
    ["an installed agent can", { providers: providers({ agents: [{ id: "goose", label: "Goose" }] }) }, []],
    ["an endpoint can", { providers: providers({ endpoints: [{ id: "endpoint/gemini", label: "Gemini", kind: "endpoint" }] }) }, []],
    ["weights that only take decisions", { providers: providers({ endpoints: [{ id: "endpoint/judge", label: "Judge", kind: "localmodel", produces: ["decisions"] }] }) }, ["noAccount"]],
    ["an approved environment is not in", { environment: waiting() }, ["rebuild"]],
    ["it is in", { environment: waiting({ appliedHash: "new" }) }, []],
    ["the platform builds it", { environment: waiting(), build: { build: building, applied: null } }, ["building"]],
    ["the platform builds some other recipe", { environment: waiting(), build: { build: { ...building, hash: "older" }, applied: null } }, ["rebuild"]],
    ["the computer was handed it", { environment: waiting(handed({ phase: "rebuilding", live: true })) }, ["building"]],
    ["it can go in without a restart", { environment: waiting(ELIGIBLE), appliesLive: true }, ["apply"]],
    ["on a computer that cannot do that", { environment: waiting(ELIGIBLE), appliesLive: false }, ["rebuild"]],
    ["a live apply was refused", { environment: waiting({ ...ELIGIBLE, ...handed({ phase: "failed", live: true }) }), appliesLive: true }, ["rebuild"]],
    ["a proposal waits", { environment: { proposal: PROPOSAL } as Environment }, ["proposal"]],
    ["the proposal is what was approved", { environment: { proposal: PROPOSAL, custom: PROPOSAL } as Environment }, []],
    ["a disk is under a tenth free", { disk: pressure("low") }, ["disk"]],
    ["the sandbox is still clearing it by itself", { disk: pressure("reaping") }, []],
    ["work has nowhere to go", { remotes: { repos: [] }, names: [".intentic", "my-app"] }, ["noRemote"]],
    ["nobody made any", { remotes: { repos: [] }, names: [".intentic", "refs"] }, []],
    ["it has a remote", { remotes: { repos: [{ repo: "my-app", host: "github.com", project: "me/my-app" }] }, names: ["my-app"] }, []],
    ["intentic runs the machine and nothing copies its files", { hosted: true, sync: { enrolled: false, syncing: false, available: true } }, ["noCopy"]],
    ["the owner's own machine holds them", { sync: { enrolled: false, syncing: false, available: true } }, []],
    // Never an apply beside a downloaded release: the computer refuses one then.
    ["an environment and a release wait together", { environment: { ...NAMED, ...ELIGIBLE }, appliesLive: true, info: STAGED }, ["update"]],
    ["the platform builds the environment, on the release", { hosted: true, environment: waiting(), info: RELEASED, build: { build: building, applied: null } }, ["building"]],
    ["the recipe does not build, which holds back no release", { hosted: true, environment: waiting(), info: RELEASED, build: { build: failedBuild, applied: null } }, ["rebuild", "update"]],
    [
        "everything at once, what stops everything first",
        { providers: providers({}), disk: pressure("critical"), settings: { gpu: { shells: "all", pausedFor: "Xid 79" } }, environment: waiting(), info: { updateAvailable: true } },
        ["disk", "gpu", "noAccount", "rebuild", "update"],
    ],
])("asks for what is owed where %s", (_name, facts, rows) => {
    const asked = rowsOf(facts);
    expect(kinds(asked)).toEqual(rows);
    expect(NeedsYouSchema.parse({ rows: asked })).toEqual({ rows: asked });
});

test("an update is owed only where it brings the environment too and is not still downloading, staged only for the release on offer", () => {
    const update = (facts: Partial<NeedsYouFacts>) => rowsOf(facts)[0];
    expect(update({ info: RELEASED })).toEqual({ kind: "update", owed: false, staged: false });
    expect(update({ info: STAGED })).toEqual({ kind: "update", owed: false, staged: true });
    expect(update({ info: { ...STAGED, latest: "2.1.0" } })).toMatchObject({ staged: false });
    expect(update({ environment: NAMED, info: RELEASED })).toEqual({ kind: "update", owed: true, staged: false, environment: true });
    expect(update({ environment: NAMED, info: { ...RELEASED, preparing: { phase: "pull", at: 1 } } as unknown as NeedsYouFacts["info"] })).toMatchObject({ owed: false, environment: true });
});

test("names each computer that is gone and each whose CI disk is not kept", () => {
    const trouble = { kind: "held" as const, since: 2, drive: "C:", freeBytes: 1, totalBytes: 100 };
    expect(rowsOf({ hosts: [host({ id: "rog", ciDisk: trouble }), host({ away: { since: 1 } }), host({ id: "here" })] })).toEqual([
        { kind: "away", owed: true, device: "studio", since: 1 },
        { kind: "ciDisk", owed: true, device: "rog", trouble },
    ]);
});

test("says what is wrong with this sandbox's backups on the computer that keeps them, owed unless it is an offer", () => {
    const damaged = { kind: "damaged" as const, since: 2, said: "pack aa contains 2 errors" };
    const none = { kind: "outsideNone" as const, since: 3 };
    expect(rowsOf({ hosts: [host({ id: "rog", backups: damaged }), host({ id: "nas", backups: none })] })).toEqual([
        { kind: "hostBackup", owed: true, device: "rog", trouble: damaged },
        { kind: "hostBackup", owed: false, device: "nas", trouble: none },
    ]);
});

test("a second place for a copy is offered only for what git does not have", () => {
    const none = { kind: "outsideNone" as const, since: 3 };
    const at = (...repos: Partial<RepoBackup>[]): Partial<NeedsYouFacts> => ({
        hosts: [host({ id: "nas", backups: none })],
        remotes: { repos: [{ repo: "my-app" }] } as NeedsYouFacts["remotes"],
        backup: { repos } as BackupStatus,
    });
    const offered = (notOnGit: string[]): NeedsYouRow[] => [{ kind: "hostBackup", owed: false, device: "nas", trouble: none, notOnGit }];
    const root = { repo: "root", state: "backed-up", branch: "main" } as const;
    expect(rowsOf(at(root, { repo: "my-app", state: "waiting", branch: "main" }))).toEqual([]);
    // The remote has what came before the refused push, whose own row says the rest.
    const refused = { repo: "my-app", state: "problem", branch: "main", problem: { kind: "remote-ahead", reason: "no", since: 1, at: 1 } } as const;
    expect(kinds(rowsOf(at(root, refused)))).toEqual(["backup"]);
    expect(rowsOf(at(root, { repo: "my-app", state: "no-remote", branch: "main" }))).toEqual(offered(["my-app"]));
    expect(rowsOf(at(root, { repo: "my-app", state: "not-published", branch: "idea" }))).toEqual(offered(["my-app"]));
    // A checkout on no branch is somebody else's commit.
    expect(rowsOf(at(root, { repo: "my-app", state: "not-published" }))).toEqual([]);
    // The workspace holds the sandbox's settings, and is missing where it is no repository at all.
    expect(rowsOf(at({ repo: "my-app", state: "backed-up", branch: "main" }))).toEqual(offered(["root"]));
    // With no remote anywhere the row that says so says it alone.
    const nowhere = { ...at({ ...root, state: "no-remote" }), remotes: { repos: [] }, names: ["my-app"] };
    expect(kinds(rowsOf(nowhere))).toEqual(["noRemote"]);
});

test("a cloud machine whose work is all on git has its copy", () => {
    const cloud = { hosted: true, sync: { enrolled: false, syncing: false, available: true } } as Partial<NeedsYouFacts>;
    const backup = (state: "backed-up" | "no-remote") => ({ repos: [{ repo: "root", state, branch: "main" }] }) as BackupStatus;
    expect(rowsOf({ ...cloud, backup: backup("backed-up") })).toEqual([]);
    expect(kinds(rowsOf({ ...cloud, backup: backup("no-remote") }))).toEqual(["noCopy"]);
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
