import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import pino from "pino";
import { automationsDocument, automationsRelocationStep, fileAutomationsStore } from "../../automations/automations-store.js";
import { capabilitiesDocument, fileCapabilitiesStore } from "../../capabilities/capabilities-store.js";
import { extensionEnablementDocument, readExtensionEnablement } from "../../capabilities/extension-inventory/extension-enablement.js";
import { extensionConversations, extensionConversationsDocument } from "../../extensions/runtime/extension-conversations.js";
import { fileGuardrails, guardrailsDocument } from "../../guardrails/guardrails-store.js";
import { guardrailsFromSettingsStep } from "../../guardrails/guardrails-from-settings-step.js";
import { contactTasksDocument, contactTasksStep } from "../../links/contacts/contact-tasks-store.js";
import { fileNeedsStore, needsDocument } from "../../needs/needs-store.js";
import { fileSandboxSettingsStore, settingsDocument } from "../../settings/settings-store.js";
import { stateRelPath } from "../../state-paths.js";
import { workflowGateTokensStep, workflowsDocument } from "../../workflows/workflows-store.js";
import type { DocumentSpec } from "./documents.js";
import { clearNewestRun,newestRunDocument } from "../newest-run.js";
import { commitState, convergeState, resetStateStatus, type StateRoots } from "./state-convergence.js";
import type { StructuralStep } from "./state-steps.js";
import { borrowedAccountsLeftoversStep } from "./steps/borrowed-accounts-leftovers.js";
import { deployLedgersLeftoversStep } from "./steps/deploy-ledgers-leftovers.js";
import { landCheckLeftoversStep } from "./steps/land-check-leftovers.js";
import { oldCarriersLeftoversStep } from "./steps/old-carriers-leftovers.js";
import { projectsHostLeftoversStep } from "./steps/projects-host-leftovers.js";
import { fieldNotesLeftoversStep } from "./steps/field-notes-leftovers.js";
import { offloadProfilesLeftoversStep } from "./steps/offload-profiles-leftovers.js";
import { pushChecksLeftoversStep } from "./steps/push-checks-leftovers.js";
import { stateRegroupStep } from "./steps/state-regroup.js";
import { earlierDefaultsStep } from "../../settings/earlier-defaults-step.js";
import { filePrivacyPolicy, privacyShieldDocument } from "../../privacy/privacy-policy.js";

// The conversions each document declares for the breaks its history holds, run over workspaces laid out the way the
// releases that wrote them left them, and read back through today's stores.

const logger = pino({ level: "silent" });

const volumes = async (): Promise<StateRoots> => {
    const base = await mkdtemp(join(tmpdir(), "historical-conversions-"));
    const roots = { workspace: join(base, "work"), history: join(base, "history"), auth: join(base, "work", "auth") };
    await Promise.all(Object.values(roots).map((root) => mkdir(root, { recursive: true })));
    return roots;
};

const put = async (path: string, value: unknown): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(value, undefined, 2)}\n`);
};

const json = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, "utf8"));

afterEach(() => {
    clearNewestRun();
    resetStateStatus();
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
        // Self-hosting went on 2026-11-17, links to other sandboxes on 2026-12-22.
        { id: "devops", kind: "devops", config: {} },
        { id: "ops", kind: "link", config: { url: "https://sandbox-ops.sbx.test", token: "ilk_x", name: "Ops" } },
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
    expect((await json(path)) as unknown[]).toHaveLength(5);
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

// Each names what it deletes under the state directory or /history; everything beside it is left as it was.
test.each([
    { step: landCheckLeftoversStep, gone: ["work/.intentic/records/verify.json", "work/.intentic/local/verify/root.log", "work/.intentic/local/verify/root.status"], change: "deletes 3 file(s) the retired check after landing left behind" },
    { step: pushChecksLeftoversStep, gone: ["work/.intentic/records/push-checks.json"], change: "deletes the record the retired push checks left behind" },
    { step: fieldNotesLeftoversStep, gone: ["work/.intentic/local/cache/field-notes-pins.json"], change: "deletes the pins the retired field notes left behind" },
    { step: offloadProfilesLeftoversStep, gone: ["history/offload-profiles.json"], change: "deletes the offloaded commands' measurements from before they were kept with the queued ones" },
    { step: deployLedgersLeftoversStep, gone: ["history/apply-events.ndjson", "history/check-events/one.ndjson", "history/check-events/two.ndjson"], change: "deletes 3 file(s) the retired deploy engine's runs left behind" },
    { step: projectsHostLeftoversStep, gone: ["history/projects.json"], change: "deletes the folder registry the retired one sandbox per computer left behind" },
    { step: borrowedAccountsLeftoversStep, gone: ["history/identity/borrowed-accounts.json"], change: "deletes the borrowed-accounts list the retired accounts links left behind" },
])("$step.id: $change, and nothing else, once", async ({ step, gone, change }) => {
    const roots = await volumes();
    const base = dirname(roots.workspace);
    const kept = ["work/.intentic/records/automation-runs.json", "history/project-deliveries.json", "history/identity/key.json"];
    for (const file of [...gone, ...kept]) {
        await put(join(base, file), { file });
    }

    expect((await converge(roots, [], [step])).plan?.steps).toEqual([{ document: step.id, change }]);

    const left = (await readdir(base, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => relative(base, join(entry.parentPath, entry.name)));
    expect(left).toEqual(expect.arrayContaining(kept));
    expect(left.filter((file) => (gone as readonly string[]).includes(file))).toEqual([]);
    // Its own output is nothing to do, for the next boot as for this one.
    await commitState(roots);
    clearNewestRun();
    expect((await converge(roots, [], [step])).plan?.steps).toEqual([]);
});

test("a card asking for a link asks for the contact instead; one asking to take a link away is left as it was", async () => {
    const roots = await volumes();
    const path = join(roots.workspace, needsDocument.path);
    const need = (id: string, subject: object) => ({ id, conversationId: "brave-fox", title: "Connect Linked sandbox", status: "open", createdAt: 1, updatedAt: 1, subject });
    const link = { kind: "capability", entry: "link", name: "Linked sandbox" };
    await put(path, {
        "need-a": need("need-a", { ...link, mode: "connect", target: "billing" }),
        "need-b": need("need-b", { ...link, mode: "connect" }),
        "need-c": need("need-c", { ...link, mode: "remove", instance: "ops" }),
    });
    await converge(roots, [needsDocument], []);
    const subjects = new Map((await fileNeedsStore(path).all()).map(({ id, subject }) => [id, subject]));
    expect(subjects.get("need-a")).toEqual({ kind: "contact-pair", sandbox: "billing" });
    expect(subjects.get("need-b")).toEqual({ kind: "contact-pair", sandbox: "Linked sandbox" });
    expect(subjects.get("need-c")).toMatchObject({ kind: "capability", entry: "link", mode: "remove", instance: "ops" });
});

test.each([
    ["both off", { "intentic.product-health": false, "intentic.operations": false, "intentic.pipelines": false }, { "intentic.problems": false, "intentic.pipelines": false }],
    ["one off", { "intentic.product-health": false }, { "intentic.problems": true }],
    ["both off, and the new one switched since", { "intentic.product-health": false, "intentic.operations": false, "intentic.problems": true }, { "intentic.problems": true }],
    ["neither touched", { "intentic.pipelines": false }, { "intentic.pipelines": false }],
])("the board that Product health and Operations became is off only where both were: %s", async (_what, were, are) => {
    const roots = await volumes();
    await put(join(roots.workspace, extensionEnablementDocument.path), were);
    expect(await readExtensionEnablement(roots.workspace)).toEqual(are);
});

test("a run either of them started before they became one is heard by the one", async () => {
    const roots = await volumes();
    await put(join(roots.history, extensionConversationsDocument.path), { "health-x": { extension: "intentic.product-health", at: 1 }, "ops-x": { extension: "intentic.operations", at: 2, unasked: true }, fix: { extension: "intentic.pipelines", at: 3 } });
    expect(await extensionConversations(roots.history)).toEqual({ "health-x": { extension: "intentic.problems", at: 1 }, "ops-x": { extension: "intentic.problems", at: 2, unasked: true }, fix: { extension: "intentic.pipelines", at: 3 } });
});

test("what links and route pairings kept is deleted, a person's contact's tasks moved out of it first", async () => {
    const roots = await volumes();
    const task = { requestId: "r1", conversationId: "route-1", hops: 0, state: "running", version: 1, askedAt: 1, updatedAt: 1 };
    const files = [join(roots.history, "identity", "links.json"), join(roots.history, "account-pairings.json"), join(roots.history, "links", "person-tasks.json"), join(roots.auth, "route-secrets.json")];
    const [links = "", pairings = "", tasks = "", secrets = ""] = files;
    await put(links, { links: [] });
    await put(pairings, { pairings: [] });
    await put(tasks, { routes: [{ from: "contact:c-1", fromName: "a", person: "ada@acme.test", tasks: [task] }, { from: "aaaaaaaaaaaa", fromName: "old", person: "ada@acme.test", tasks: [{ ...task, requestId: "r2" }] }] });
    await put(secrets, { secrets: [] });
    const kept = join(roots.history, "identity", "key.json");
    await put(kept, { kept: true });

    const outcome = await converge(roots, [], [contactTasksStep, oldCarriersLeftoversStep]);

    expect(outcome.plan?.steps).toContainEqual({ document: "old-carriers-leftovers", change: "deletes the links and route pairings kept for sandboxes from before contacts" });
    for (const file of files) {
        await expect(readFile(file)).rejects.toThrow("ENOENT");
    }
    expect(await json(join(roots.history, contactTasksDocument.path))).toMatchObject({ contacts: [{ contact: "c-1", tasks: [{ requestId: "r1" }] }] });
    expect(await json(kept)).toEqual({ kept: true });
});

// New sandboxes start shielded and handed the project map (2026-11-04). A workspace a release from before ran and that
// never saved either file has the old values written down once; a new one, or one that saved its own, is left be.
// Agents carry on while the owner is away in all of them, the night hours off this step wrote for one release (2026-12-19)
// included.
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
        expect(saved.whenAway.carryOn).toBe(true);
        expect((await filePrivacyPolicy(privacy).get()).mode).toBe("off");
        // Written down, so the stamp moving to this release changes nothing at the next boot.
        await commitState(roots);
        clearNewestRun();
        expect((await converge(roots, [], [earlierDefaultsStep])).plan?.steps ?? []).toEqual([]);
    });

    test("the night hours off this step wrote for one release does not stop agents carrying on while the owner is away", async () => {
        const { roots, settings } = await stamped("1.463.0");
        await put(settings, { workspaceMap: true, nightHours: { on: false, from: "22:30", to: "07:00", questions: "decide" } });

        const outcome = await converge(roots, [settingsDocument], [earlierDefaultsStep]);

        expect(outcome.plan?.steps ?? []).toEqual([]);
        expect(outcome.plan?.converts).toEqual([
            { document: settingsDocument.path, change: "carries on into daily, a stored value taking the new default (on) and keeping its hours" },
            { document: settingsDocument.path, change: "folds nightHours into whenAway, its hours dropped" },
        ]);
        expect((await fileSandboxSettingsStore(settings).get()).whenAway).toEqual({ carryOn: true, afterMinutes: 30 });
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
    ])("%s starts shielded, with the project map and agents that carry on while the owner is away", async (_name, version) => {
        const { roots, settings, privacy } = await stamped(version);

        const outcome = await converge(roots, [], [earlierDefaultsStep]);

        expect(outcome.plan?.steps ?? []).toEqual([]);
        const saved = await fileSandboxSettingsStore(settings).get();
        expect(saved.workspaceMap).toBe(true);
        expect(saved.whenAway.carryOn).toBe(true);
        expect((await filePrivacyPolicy(privacy).get()).mode).toBe("on");
    });
});

// What settings.json held back beside the guardrails until 2026-12-24, which an agent could write: carried once into the
// owner's document, at least as strict, in the boot that then drops it from the settings.
describe("what settings.json held back", () => {
    const held = {
        actionRules: { "slack.*": "hold", "imap.message.send": "deny", "discord.message.send": "allow", "agents.spawn": "deny" },
        admission: { schedule: "hold", workflow: "hold", listener: "allow", webchat: "deny" },
        whenAway: { afterMinutes: 60, questions: "defer" },
        contacts: { agentMayAccept: true },
    };
    const booted = async (settings: unknown, guardrails?: unknown) => {
        const roots = await volumes();
        const paths = { settings: join(roots.workspace, settingsDocument.path), guardrails: join(roots.auth, guardrailsDocument.path) };
        await put(paths.settings, settings);
        if (guardrails !== undefined) {
            await put(paths.guardrails, guardrails);
        }
        const outcome = await converge(roots, [settingsDocument], [guardrailsFromSettingsStep]);
        return { roots, paths, outcome, owners: () => fileGuardrails(paths.guardrails).get() };
    };

    test("becomes the owner's answers, never an allow, and the settings keep the rest", async () => {
        const { paths, outcome, owners } = await booted(held);

        expect(outcome.plan?.steps.map(({ change }) => change)).toEqual([
            "carries slack.*: hold",
            "carries slack.api.call: hold",
            "carries imap.message.send: deny",
            "carries schedule: hold",
            "carries workflow: hold",
            "carries questions while away: defer",
        ]);
        expect(await owners()).toEqual({
            unreadable: false,
            guardrails: {
                posture: "comfort",
                paymentCapUsd: "10",
                // A question can only wait in a queue; a yes an agent could have written to itself is not taken.
                useCases: { "agents.nightQuestions": "queue" },
                items: {
                    "outward.actions:slack.*": "queue",
                    "outward.actions:slack.api.call": "queue",
                    "outward.actions:imap.message.send": "never",
                    "work.starts:schedule": "ask",
                    // A pipeline cannot wait for a person, so its gate answers no.
                    "work.starts:workflow": "never",
                },
            },
        });
        const settings = await fileSandboxSettingsStore(paths.settings).get();
        expect(settings.whenAway).toEqual({ carryOn: true, afterMinutes: 60 });
        expect(settings).not.toHaveProperty("actionRules");
    });

    test("never loosens what the owner set, nor an item of a service it holds", async () => {
        const { owners } = await booted(
            { actionRules: { "slack.*": "hold", "imap.message.send": "hold" } },
            { posture: "secure", items: { "outward.actions:slack.message.send": "allow", "outward.actions:imap.*": "never" } },
        );
        expect((await owners()).guardrails).toMatchObject({
            posture: "secure",
            items: {
                "outward.actions:slack.*": "queue",
                "outward.actions:slack.message.send": "queue",
                "outward.actions:imap.*": "never",
                "outward.actions:imap.message.send": "never",
            },
        });
    });

    test("is taken once: what the owner allows afterwards stays allowed, whatever an agent writes back", async () => {
        const { roots, paths, owners } = await booted(held);
        await commitState(roots);
        await fileGuardrails(paths.guardrails).update((current) => ({ ...current, items: {}, useCases: {} }));
        await put(paths.settings, held);
        clearNewestRun();
        expect((await converge(roots, [settingsDocument], [guardrailsFromSettingsStep])).plan?.steps ?? []).toEqual([]);
        expect((await owners()).guardrails).toMatchObject({ items: {}, useCases: {} });
    });

    test("a sandbox that held nothing back, and guardrails that do not read, are left as they are", async () => {
        const nothing = await booted({ actionRules: {}, admission: { schedule: "allow" }, whenAway: { questions: "decide" } });
        expect(nothing.outcome.plan?.steps ?? []).toEqual([]);
        await expect(readFile(nothing.paths.guardrails)).rejects.toThrow("ENOENT");
        const broken = await booted(held, { posture: "lax" });
        expect(broken.outcome.plan?.steps ?? []).toEqual([]);
        expect(await json(broken.paths.guardrails)).toEqual({ posture: "lax" });
    });
});
