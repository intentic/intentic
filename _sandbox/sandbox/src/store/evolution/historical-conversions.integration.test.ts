import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import pino from "pino";
import { automationsDocument, automationsRelocationStep, fileAutomationsStore } from "../../automations/automations-store.js";
import { capabilitiesDocument, fileCapabilitiesStore } from "../../capabilities/capabilities-store.js";
import { fileSandboxSettingsStore, settingsDocument } from "../../settings/settings-store.js";
import { stateRelPath } from "../../state-paths.js";
import { workflowGateTokensStep, workflowsDocument } from "../../workflows/workflows-store.js";
import type { DocumentSpec } from "./documents.js";
import { clearNewestRun,newestRunDocument } from "../newest-run.js";
import { commitState, convergeState, resetStateStatus, type StateRoots } from "./state-convergence.js";
import type { StructuralStep } from "./state-steps.js";
import { deployLedgersLeftoversStep } from "./steps/deploy-ledgers-leftovers.js";
import { landCheckLeftoversStep } from "./steps/land-check-leftovers.js";
import { projectsHostLeftoversStep } from "./steps/projects-host-leftovers.js";
import { fieldNotesLeftoversStep } from "./steps/field-notes-leftovers.js";
import { pushChecksLeftoversStep } from "./steps/push-checks-leftovers.js";
import { stateRegroupStep } from "./steps/state-regroup.js";
import { earlierDefaultsStep } from "../../settings/earlier-defaults-step.js";
import { filePrivacyPolicy, privacyShieldDocument } from "../../privacy/privacy-policy.js";

// The conversions each document declares for the breaks its history holds, run over workspaces laid out the way the
// releases that wrote them left them, and read back through today's stores.

const logger = pino({ level: "silent" });
const made: string[] = [];

const volumes = async (): Promise<StateRoots> => {
    const base = await mkdtemp(join(tmpdir(), "historical-conversions-"));
    made.push(base);
    const roots = { workspace: join(base, "work"), history: join(base, "history"), auth: join(base, "work", "auth") };
    await Promise.all(Object.values(roots).map((root) => mkdir(root, { recursive: true })));
    return roots;
};

const put = async (path: string, value: unknown): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(value, undefined, 2)}\n`);
};

const json = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, "utf8"));

afterEach(async () => {
    clearNewestRun();
    resetStateStatus();
    await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const converge = (roots: StateRoots, documents: readonly DocumentSpec[], steps: readonly StructuralStep[]) =>
    convergeState({ roots, version: "1.400.0", logger, mayWrite: true, documents, steps });

test("a flat state dir from before the regroup comes up grouped, config copied and records moved", async () => {
    const roots = await volumes();
    const flat = join(roots.workspace, STATE_DIR);
    await put(join(flat, "settings.json"), { hashlineEdits: true });
    await put(join(flat, "identities.json"), [{ id: "writer", label: "Writer" }]);
    await put(join(flat, "bridge-tokens.json"), { tokens: [] });
    await put(join(flat, "drafts", "post.json"), { title: "hello" });
    await put(join(flat, "sessions", "claude", "one.jsonl"), { line: 1 });
    await put(join(flat, "attachments", "a", "b.txt"), "attached");

    const outcome = await converge(roots, [], [stateRegroupStep]);

    expect(await json(join(roots.workspace, stateRelPath(".intentic/config/settings.json")))).toEqual({ hashlineEdits: true });
    // Where the regroup put the cards; the next boot moves the file on to roles.json (roles-store.ts movedFrom).
    expect(await json(join(roots.workspace, STATE_DIR, "config", "personas.json"))).toEqual([{ id: "writer", label: "Writer" }]);
    expect(await json(join(roots.workspace, stateRelPath(".intentic/identity/control-tokens.json")))).toEqual({ tokens: [] });
    expect(await readdir(join(roots.workspace, stateRelPath(".intentic/config/approvals/")))).toEqual(["post.json"]);
    expect(await readdir(join(roots.workspace, stateRelPath(".intentic/records/sessions/claude/")))).toEqual(["one.jsonl"]);
    expect(await json(join(roots.workspace, stateRelPath(".intentic/records/artifacts/", "attachments", "a", "b.txt")))).toBe("attached");
    // Config was copied, so a rollback to a flat build still finds it; records were moved.
    expect(await json(join(flat, "settings.json"))).toEqual({ hashlineEdits: true });
    await expect(readdir(join(flat, "sessions"))).rejects.toThrow("ENOENT");
    expect(outcome.plan?.steps.map(({ change }) => change)).toContain("moves sessions to records/sessions");

    const again = await converge(roots, [], [stateRegroupStep]);
    expect(again.plan?.steps).toEqual([]);
});

test("the grouped address wins when the owner set things up again, and a directory at both gets what it lacks", async () => {
    const roots = await volumes();
    const flat = join(roots.workspace, STATE_DIR);
    await put(join(flat, "settings.json"), { hashlineEdits: true });
    await put(join(roots.workspace, stateRelPath(".intentic/config/settings.json")), { hashlineEdits: false });
    await put(join(flat, "skills", "old", "SKILL.md"), "old skill");
    await put(join(roots.workspace, stateRelPath(".intentic/config/skills/"), "new", "SKILL.md"), "new skill");

    await converge(roots, [], [stateRegroupStep]);
    expect(await json(join(roots.workspace, stateRelPath(".intentic/config/settings.json")))).toEqual({ hashlineEdits: false });
    expect((await readdir(join(roots.workspace, stateRelPath(".intentic/config/skills/")))).toSorted()).toEqual(["new", "old"]);
});

test("settings a withdrawn rule once made unreadable read again, the rule gone and roleRouting a boolean", async () => {
    const roots = await volumes();
    const path = join(roots.workspace, settingsDocument.path);
    await put(path, {
        personaRouting: "suggest",
        rules: [
            { id: "push", label: "Before a push", moment: "push.starting", action: { kind: "verdict", verdict: "hold" }, enabled: true },
            { id: "nudge", label: "Nudge", moment: "turn.ending", action: { kind: "instruct", text: "keep going" }, enabled: true },
            { id: "land", label: "Land", moment: "agent.finished", action: { kind: "verdict", verdict: "allow" }, enabled: true },
        ],
    });
    // Read before converging: the store converts on read, so the file is usable at once.
    const settings = await fileSandboxSettingsStore(path).load();
    expect(settings.unreadable).toBe(false);
    expect(settings.settings.roleRouting).toBe(true);
    expect(settings.settings.rules.map((rule) => rule.id)).toEqual(["land"]);

    const outcome = await converge(roots, [settingsDocument], []);
    expect(outcome.plan?.steps).toEqual([]);
    expect(outcome.plan?.converts).toEqual([
        { document: settingsDocument.path, change: "drops rules at a withdrawn moment or with a withdrawn action (push.starting, instruct, three built-in checks)" },
        { document: settingsDocument.path, change: "renames personaRouting to roleRouting" },
        // A file from before the project map turned on for new sandboxes (2026-11-04) keeps it off.
        { document: settingsDocument.path, change: "keeps the earlier default for workspaceMap" },
        { document: settingsDocument.path, change: "converts personaRouting from its old values", detail: '"suggest" became true' },
    ]);
    // The boot leaves the bytes to the store, whose next save writes today's shape, without what is the default anyway.
    expect(await json(path)).toMatchObject({ personaRouting: "suggest" });
    const store = fileSandboxSettingsStore(path);
    await store.set({ ...(await store.get()), chatPages: false });
    const saved = await json(path);
    expect(saved).toMatchObject({ rules: [{ id: "land" }], chatPages: false });
    expect(saved).not.toHaveProperty("roleRouting");
    expect((await store.get()).roleRouting).toBe(true);
});

test("a capability of the kind device was once called becomes a device, and withdrawn connections are retired", async () => {
    const roots = await volumes();
    const path = join(roots.workspace, capabilitiesDocument.path);
    // The retired kind, read off the conversion that maps it rather than spelled here a second time.
    const [retiredKind = ""] = Object.keys(capabilitiesDocument.history[0].mapping);
    await put(path, [
        { id: "laptop", kind: retiredKind, config: { platform: "linux" } },
        { id: "db", kind: "service", config: { service: "postgres" } },
        { id: "gh", kind: "cli", config: { provider: "github" } },
    ]);
    expect((await fileCapabilitiesStore(path).list()).map(({ id, kind }) => `${id}:${kind}`)).toEqual(["laptop:device", "gh:cli"]);

    const outcome = await converge(roots, [capabilitiesDocument], []);
    expect(outcome.plan?.converts).toEqual(
        expect.arrayContaining([
            {
                document: capabilitiesDocument.path,
                change: "retires a service or integration connection, withdrawn in favour of CLI connectors",
                detail: '{"id":"db","kind":"service","config":{"service":"postgres"}}',
            },
        ]),
    );
    // Nothing is written at boot, so nothing is journaled or entered in the ledger for it.
    expect(outcome.plan?.writes.size).toBe(0);
    expect((await json(path)) as unknown[]).toHaveLength(3);
});

// Self-hosting withdrawn (2026-11-17): a DevOps card stops parsing, so it is retired and every other entry reads on.
test("a DevOps card is retired with self-hosting, and the connections beside it read on", async () => {
    const roots = await volumes();
    const path = join(roots.workspace, capabilitiesDocument.path);
    await put(path, [
        { id: "devops", kind: "devops", config: {} },
        { id: "gh", kind: "cli", config: { provider: "github" } },
    ]);
    expect((await fileCapabilitiesStore(path).list()).map(({ id, kind }) => `${id}:${kind}`)).toEqual(["gh:cli"]);

    const outcome = await converge(roots, [capabilitiesDocument], []);
    expect(outcome.plan?.converts).toEqual(
        expect.arrayContaining([
            { document: capabilitiesDocument.path, change: "retires a DevOps card, withdrawn with self-hosting", detail: '{"id":"devops","kind":"devops","config":{}}' },
        ]),
    );
});

test("an automation that named a model gets a one-rung ladder; its runs and webhook token move where they live now", async () => {
    const roots = await volumes();
    const manifest = join(roots.workspace, automationsDocument.path);
    const base = { name: "Nightly", prompt: "tidy up", enabled: true, trigger: { kind: "event", token: "tok-123" } };
    await put(manifest, [
        { id: "nightly", ...base, agent: "codex", model: "gpt-5", runs: [{ at: 1, outcome: "ok" }] },
        { id: "unnamed", ...base, trigger: { kind: "event" } },
    ]);

    await converge(roots, [automationsDocument], [automationsRelocationStep]);

    // The step moved runs and the token out; the ladder is the store's to write, on its next save.
    const stored = (await json(manifest)) as { id: string; models?: unknown; trigger: unknown; runs?: unknown }[];
    expect(stored[0]).toMatchObject({ id: "nightly", agent: "codex", model: "gpt-5", trigger: { kind: "event" } });
    expect(stored[0]).not.toHaveProperty("runs");
    expect(stored[1]).not.toHaveProperty("models");
    expect(await json(join(roots.workspace, stateRelPath(".intentic/secrets/doors.json")))).toEqual({ automation: { nightly: "tok-123" } });
    const listed = await fileAutomationsStore(manifest, join(roots.workspace, stateRelPath(".intentic/records/automation-runs.json"))).list();
    // Named no model: nothing chooses one for it. It stays listed for its owner with no ladder, and the scheduler
    // refuses to fire it, saying so, until one is picked (scheduler.ts `wakeModel`).
    expect(listed.map(({ id, models }) => ({ id, models }))).toEqual([
        { id: "nightly", models: [{ provider: "codex", model: "gpt-5" }] },
        { id: "unnamed", models: undefined },
    ]);
});

test("a bug intake's keyFromBrowsers moves onto its listener trigger, where any extension's public door reads it", async () => {
    const roots = await volumes();
    const manifest = join(roots.workspace, automationsDocument.path);
    const base = { prompt: "fix it", enabled: true, models: [{ provider: "claude", model: "claude-sonnet-4-6" }] };
    await put(manifest, [
        { id: "open", ...base, trigger: { kind: "listener", provider: "issues", allowedOrigins: ["https://a.example"] }, issues: { keyFromBrowsers: true, dailyReportMax: 9 } },
        { id: "closed", ...base, trigger: { kind: "listener", provider: "issues" }, issues: { keyFromBrowsers: false } },
        { id: "untouched", ...base, trigger: { kind: "listener", provider: "issues" }, issues: { dailyReportMax: 5 } },
    ]);
    const listed = await fileAutomationsStore(manifest, join(roots.workspace, stateRelPath(".intentic/records/automation-runs.json"))).list();
    expect(listed.map(({ id, trigger, issues }) => ({ id, trigger, issues }))).toEqual([
        { id: "open", trigger: { kind: "listener", provider: "issues", allowedOrigins: ["https://a.example"], keyFromBrowsers: true }, issues: { dailyReportMax: 9 } },
        { id: "closed", trigger: { kind: "listener", provider: "issues" }, issues: {} },
        { id: "untouched", trigger: { kind: "listener", provider: "issues" }, issues: { dailyReportMax: 5 } },
    ]);
});

test("a release gate's token moves out of the tracked design into the door store", async () => {
    const roots = await volumes();
    const designs = join(roots.workspace, workflowsDocument.path);
    await put(designs, [{ id: "ship", name: "Ship", gate: { passes: ["pass"], token: "gate-9" } }]);
    await converge(roots, [workflowsDocument], [workflowGateTokensStep]);
    expect(await json(designs)).toEqual([{ id: "ship", name: "Ship", gate: { passes: ["pass"] } }]);
    expect(await json(join(roots.workspace, stateRelPath(".intentic/secrets/doors.json")))).toEqual({ gate: { ship: "gate-9" } });
});

test("what the retired check after landing kept is deleted, its folder with it, and nothing else is touched", async () => {
    const roots = await volumes();
    const verdicts = join(roots.workspace, STATE_DIR, "records", "verify.json");
    const runs = join(roots.workspace, STATE_DIR, "local", "verify");
    const kept = join(roots.workspace, stateRelPath(".intentic/records/automation-runs.json"));
    await put(verdicts, { projects: {}, runs: [] });
    await put(join(runs, "root.log"), "pnpm verify\n");
    await put(join(runs, "root.status"), 0);
    await put(kept, { nightly: [] });

    const outcome = await converge(roots, [], [landCheckLeftoversStep]);

    expect(outcome.plan?.steps).toEqual([{ document: "land-check-leftovers", change: "deletes 3 file(s) the retired check after landing left behind" }]);
    // The conversion ledger records what the boot did; the automations' run ledger beside it is untouched.
    expect((await readdir(join(roots.workspace, STATE_DIR, "records"))).toSorted()).toEqual(["automation-runs.json", "conversions.json"]);
    // The runs' folder went with its last file.
    expect(await readdir(join(roots.workspace, STATE_DIR, "local"))).not.toContain("verify");
    expect(await json(kept)).toEqual({ nightly: [] });
    // Its own output is nothing to do, for the next boot as for this one.
    await commitState(roots);
    clearNewestRun();
    expect((await converge(roots, [], [landCheckLeftoversStep])).plan?.steps ?? []).toEqual([]);
});

test("what the retired push checks kept is deleted, and nothing else is touched", async () => {
    const roots = await volumes();
    const record = join(roots.workspace, STATE_DIR, "records", "push-checks.json");
    const kept = join(roots.workspace, stateRelPath(".intentic/records/automation-runs.json"));
    await put(record, { pushes: [{ project: "app", id: "r1", at: 1, head: "a".repeat(40), commits: 1, findings: [] }], reds: {}, ended: {}, seen: ["r1"] });
    await put(kept, { nightly: [] });

    const outcome = await converge(roots, [], [pushChecksLeftoversStep]);

    expect(outcome.plan?.steps).toEqual([{ document: "push-checks-leftovers", change: "deletes the record the retired push checks left behind" }]);
    // The conversion ledger records what the boot did; the automations' run ledger beside it is untouched.
    expect((await readdir(join(roots.workspace, STATE_DIR, "records"))).toSorted()).toEqual(["automation-runs.json", "conversions.json"]);
    expect(await json(kept)).toEqual({ nightly: [] });
    // Its own output is nothing to do, for the next boot as for this one.
    await commitState(roots);
    clearNewestRun();
    expect((await converge(roots, [], [pushChecksLeftoversStep])).plan?.steps ?? []).toEqual([]);
});

test("what the retired field notes kept is deleted, and nothing else is touched", async () => {
    const roots = await volumes();
    const pins = join(roots.workspace, STATE_DIR, "local", "cache", "field-notes-pins.json");
    const kept = join(roots.workspace, stateRelPath(".intentic/records/automation-runs.json"));
    await put(pins, { briefs: {}, pins: {} });
    await put(kept, { nightly: [] });

    const outcome = await converge(roots, [], [fieldNotesLeftoversStep]);

    expect(outcome.plan?.steps).toEqual([{ document: "field-notes-leftovers", change: "deletes the pins the retired field notes left behind" }]);
    // The cache folder went with its last file.
    expect(await readdir(join(roots.workspace, STATE_DIR, "local"))).not.toContain("cache");
    expect(await json(kept)).toEqual({ nightly: [] });
    await commitState(roots);
    clearNewestRun();
    expect((await converge(roots, [], [fieldNotesLeftoversStep])).plan?.steps ?? []).toEqual([]);
});

// What the retired deploy engine's runs kept on /history (2026-11-17): deleted, the emptied folder with it, and every
// other file there left as it was.
test("the retired deploy engine's apply log and check event files are deleted, and nothing else is touched", async () => {
    const roots = await volumes();
    const applyEvents = join(roots.history, "apply-events.ndjson");
    const checks = join(roots.history, "check-events");
    const kept = join(roots.history, "project-deliveries.json");
    await put(applyEvents, { kind: "start" });
    await put(join(checks, "one.ndjson"), { kind: "log" });
    await put(join(checks, "two.ndjson"), { kind: "log" });
    await put(kept, { queue: [], attached: [] });

    const outcome = await converge(roots, [], [deployLedgersLeftoversStep]);

    expect(outcome.plan?.steps).toEqual([{ document: "deploy-ledgers-leftovers", change: "deletes 3 file(s) the retired deploy engine's runs left behind" }]);
    const left = await readdir(roots.history);
    expect(left).not.toContain("apply-events.ndjson");
    expect(left).not.toContain("check-events");
    expect(await json(kept)).toEqual({ queue: [], attached: [] });
    await commitState(roots);
    clearNewestRun();
    expect((await converge(roots, [], [deployLedgersLeftoversStep])).plan?.steps ?? []).toEqual([]);
});

// The folder registry of the retired one sandbox per computer (2026-10-21): deleted, and the folders it named, their
// repos and every other file on /history are left as they were.
test("the retired projects host's folder registry is deleted, and nothing else is touched", async () => {
    const roots = await volumes();
    const registry = join(roots.history, "projects.json");
    const kept = join(roots.history, "project-deliveries.json");
    const folder = join(roots.workspace, "my-app", "index.ts");
    await put(registry, [{ name: "my-app", attachedAt: 1, hostPath: "C:\\Users\\ada\\my-app", machine: "ADA" }]);
    await put(kept, { queue: [], attached: [] });
    await put(folder, "export {};");

    const outcome = await converge(roots, [], [projectsHostLeftoversStep]);

    expect(outcome.plan?.steps).toEqual([{ document: "projects-host-leftovers", change: "deletes the folder registry the retired one sandbox per computer left behind" }]);
    expect(await readdir(roots.history)).not.toContain("projects.json");
    expect(await json(kept)).toEqual({ queue: [], attached: [] });
    expect(await json(folder)).toBe("export {};");
    // Its own output is nothing to do, for the next boot as for this one.
    await commitState(roots);
    clearNewestRun();
    expect((await converge(roots, [], [projectsHostLeftoversStep])).plan?.steps ?? []).toEqual([]);
});

// New sandboxes start shielded and handed the project map (2026-11-04). A workspace a release from before ran and that
// never saved either file has the old values written down once; a new one, or one that saved its own, is left be. Night
// hours are on in all of them (2026-12-20), the off this step wrote for one release (2026-12-19) included.
describe("the defaults a sandbox from before 2026-11 ran on", () => {
    const stamped = async (version: string | undefined): Promise<{ roots: StateRoots; settings: string; privacy: string }> => {
        const roots = await volumes();
        if (version !== undefined) {
            await put(join(roots.workspace, newestRunDocument.path), { version, engine: 120 });
        }
        const settings = join(roots.workspace, settingsDocument.path);
        await mkdir(dirname(settings), { recursive: true });
        return { roots, settings, privacy: join(roots.auth, privacyShieldDocument.path) };
    };

    test("an older sandbox that never saved them keeps the shield and the project map off", async () => {
        const { roots, settings, privacy } = await stamped("1.394.0");

        const outcome = await converge(roots, [], [earlierDefaultsStep]);

        expect(outcome.plan?.steps).toEqual([
            { document: "earlier-defaults-2026-11", change: "keeps the project map off" },
            { document: "earlier-defaults-2026-11", change: "keeps the privacy shield off" },
        ]);
        const saved = await fileSandboxSettingsStore(settings).get();
        expect(saved.workspaceMap).toBe(false);
        expect(saved.nightHours.daily).toBe(true);
        expect((await filePrivacyPolicy(privacy).get()).mode).toBe("off");
        // Written down, so the stamp moving to this release changes nothing at the next boot.
        await commitState(roots);
        clearNewestRun();
        expect((await converge(roots, [], [earlierDefaultsStep])).plan?.steps ?? []).toEqual([]);
    });

    test("the night hours off this step wrote for one release turn on, the file's hours kept", async () => {
        const { roots, settings } = await stamped("1.463.0");
        await put(settings, { workspaceMap: true, nightHours: { on: false, from: "22:30", to: "07:00", questions: "decide" } });

        const outcome = await converge(roots, [settingsDocument], [earlierDefaultsStep]);

        expect(outcome.plan?.steps ?? []).toEqual([]);
        expect(outcome.plan?.converts).toEqual([
            { document: settingsDocument.path, change: "carries on into daily, a stored value taking the new default (on) and keeping its hours" },
        ]);
        expect((await fileSandboxSettingsStore(settings).get()).nightHours).toEqual({ daily: true, from: "22:30", to: "07:00", questions: "decide" });
    });

    test("what an older sandbox saved is never written over", async () => {
        const { roots, settings, privacy } = await stamped("1.300.0");
        await put(settings, { workspaceMap: true });
        await put(privacy, { mode: "watch" });

        const outcome = await converge(roots, [], [earlierDefaultsStep]);

        expect(outcome.plan?.steps ?? []).toEqual([]);
        expect(await json(settings)).toEqual({ workspaceMap: true });
        expect(await json(privacy)).toEqual({ mode: "watch" });
    });

    test.each([
        ["a first boot", undefined],
        ["a sandbox only a dev build ran", "0.0.0"],
        ["a sandbox made by a release with the new defaults", "1.395.0"],
    ])("%s starts shielded, with the project map and night hours", async (_name, version) => {
        const { roots, settings, privacy } = await stamped(version);

        const outcome = await converge(roots, [], [earlierDefaultsStep]);

        expect(outcome.plan?.steps ?? []).toEqual([]);
        const saved = await fileSandboxSettingsStore(settings).get();
        expect(saved.workspaceMap).toBe(true);
        expect(saved.nightHours.daily).toBe(true);
        expect((await filePrivacyPolicy(privacy).get()).mode).toBe("on");
    });
});
