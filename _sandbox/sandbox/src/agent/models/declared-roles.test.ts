import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { ExtensionManifestSchema, MODEL_ROLE_ID, MODEL_ROLE_ID_MAX } from "@intentic/extension-manifest";
import { CORE_MODEL_ROLES, coreModelRoleEntries } from "@intentic/sandbox-contract/models/model-roles";
import { roleLadder } from "@intentic/sandbox-contract/models/model-setups";
import { SandboxSettingsSchema, SandboxSettingsWriteSchema } from "@intentic/sandbox-contract/schemas/settings";
import type { InstalledExtension } from "../../capabilities/extension-inventory/installed-extensions.js";
import { automationJob } from "@intentic/sandbox-contract/schemas/automations";
import { automationModelRole, modelRolesOf, withAutomationJobs, wornRoles } from "./declared-roles.js";

// The jobs the settings page lists and a run resolves by id: the sandbox's own, then each installed extension's
// declaration (`contributes.modelRoles`). Pipelines' is read off its manifest in this repository.

const pipelinesManifest = ExtensionManifestSchema.parse(
    JSON.parse(readFileSync(join(repoRoot(import.meta.url), "_extensions", "pipelines", "intentic-extension.json"), "utf8")),
);

const installed = (manifest: InstalledExtension["manifest"], enabled: boolean): InstalledExtension => ({
    id: `${manifest.publisher}.${manifest.name}`,
    dir: `/opt/extensions/${manifest.name}`,
    manifest,
    source: "workspace",
    enabled,
});

const acme = (roles: readonly object[]): InstalledExtension["manifest"] =>
    ExtensionManifestSchema.parse({ publisher: "acme", name: "jobs", version: "1.0.0", engines: { intentic: "^2.52.0" }, contributes: { modelRoles: roles } });

test("lists the sandbox's own jobs first, then the two jobs Pipelines declares, as the settings page draws them", () => {
    const roles = modelRolesOf([installed(pipelinesManifest, true)]);
    expect(roles.slice(0, CORE_MODEL_ROLES.length).map((role) => role.id)).toEqual(CORE_MODEL_ROLES.map((role) => role.id));
    expect(roles.slice(CORE_MODEL_ROLES.length)).toEqual([
        {
            id: "pipeline-fix",
            label: "Pipeline fixes",
            blurb: "The agent Fix starts on a failed pipeline. While this job is on a rung, the sandbox also starts it by itself on a failed run of any branch but main's, never on a fork's pull request, and leaves a branch to you once three fixes in a row did not help.",
            kind: "run",
            icon: "wave-pulse",
            setup: "high",
            extension: "intentic.pipelines",
            enabled: true,
        },
        // (2026-12-21) Main's repair, a job of its own: on a rung it starts by itself, which was a setting until then.
        {
            id: "pipeline-repair",
            label: "Main CI repair",
            blurb: "The one agent that owns main's failing CI until a run passes. While this job is on a rung, the sandbox starts it by itself at main's first failed job. Under Not assigned, main's failure is only reported.",
            kind: "run",
            icon: "wave-pulse",
            setup: "high",
            extension: "intentic.pipelines",
            enabled: true,
        },
    ]);
});

test("an extension switched off keeps its job listed, switched off, and the owner's choice for it stays as stored", () => {
    const off = modelRolesOf([installed(pipelinesManifest, false)]).find((role) => role.id === "pipeline-fix");
    expect(off).toMatchObject({ extension: "intentic.pipelines", enabled: false });
    // The owner put the job on Medium; a save made while the extension is off writes the map back as it was.
    const saved = SandboxSettingsSchema.parse({ roleSetups: { "commit-message": "low", "pipeline-fix": "medium" } });
    const resaved = SandboxSettingsWriteSchema.parse({ ...saved, timezone: "Europe/Warsaw" });
    expect(resaved.roleSetups).toEqual({ "commit-message": "low", "pipeline-fix": "medium" });
    // Switched on again, the job reads the same choice.
    const on = modelRolesOf([installed(pipelinesManifest, true)]).find((role) => role.id === "pipeline-fix");
    expect(on?.enabled).toBe(true);
    expect(roleLadder(resaved, "pipeline-fix", on?.setup)).toEqual({ kind: "preset", preset: "medium" });
});

test("a sandbox that placed no job runs an extension's job on the setup its declaration suggests", () => {
    const fix = modelRolesOf([installed(pipelinesManifest, true)]).find((role) => role.id === "pipeline-fix");
    expect(roleLadder(SandboxSettingsSchema.parse({}), "pipeline-fix", fix?.setup)).toEqual({ kind: "preset", preset: "high" });
});

test("one declaration per id: the sandbox's own wins, then the first installed, an enabled one over a switched-off one", () => {
    const takesCore = acme([{ id: "commit-message", label: "Commits", explanation: "Not the sandbox's." }]);
    expect(modelRolesOf([installed(takesCore, true)]).filter((role) => role.id === "commit-message")).toEqual([
        expect.objectContaining({ label: "Commit messages", enabled: true }),
    ]);
    expect(modelRolesOf([installed(takesCore, true)]).find((role) => role.id === "commit-message")?.extension).toBeUndefined();
    const second = ExtensionManifestSchema.parse({ ...acme([{ id: "pipeline-fix", label: "Other fixes", explanation: "Someone else's." }]), name: "other" });
    expect(modelRolesOf([installed(pipelinesManifest, true), installed(second, true)]).filter((role) => role.id === "pipeline-fix")).toEqual([
        expect.objectContaining({ extension: "intentic.pipelines" }),
    ]);
    expect(modelRolesOf([installed(pipelinesManifest, false), installed(second, true)]).filter((role) => role.id === "pipeline-fix")).toEqual([
        expect.objectContaining({ extension: "acme.other", enabled: true }),
    ]);
});

// An automation's job is stored under its id (`roleSetups`) and named by its turns, so the id must be a job's id for every
// automation id the schema takes, and two automations must never share one.

describe(`the job an automation runs as`, () => {
    test(`is its id behind a prefix when that is already a job's words and short enough`, () => {
        expect(automationJob(`x-grow`)).toBe(`automation-x-grow`);
    });

    test(`is a job's id, and its own, for any id the automation schema takes`, () => {
        const ids = [`X_grow`, `x-grow-`, `x--grow`, `x-grow`, `Nightly_Dependency_Audit_For_The_Whole_Monorepo_2026`, `___`, `9lives`, `a`.repeat(60)];
        const jobs = ids.map(automationJob);
        for (const job of jobs) {
            expect(job).toMatch(MODEL_ROLE_ID);
            expect(job.length).toBeLessThanOrEqual(MODEL_ROLE_ID_MAX);
        }
        expect(new Set(jobs).size).toBe(ids.length);
    });
});

describe(`automations listed as jobs`, () => {
    const prompt = `Read the timeline.\nThen post.`;

    test(`lists one that starts a new agent, by its id, on Medium until placed, its note or first line said under it`, () => {
        expect(automationModelRole({ id: `x-grow`, prompt })).toEqual({
            id: `automation-x-grow`,
            label: `x-grow`,
            blurb: `Read the timeline.`,
            kind: `run`,
            icon: `clock`,
            setup: `medium`,
            extension: `intentic.automations`,
            enabled: true,
        });
        expect(automationModelRole({ id: `x-grow`, prompt, note: `Bun ships` })?.blurb).toBe(`Bun ships`);
    });

    test(`leaves out one that continues a conversation or only notifies, which spends no models of its own`, () => {
        expect(automationModelRole({ id: `ping`, prompt, target: { kind: `notify` } })).toBeUndefined();
        expect(automationModelRole({ id: `wake`, prompt, target: { kind: `conversation`, conversationId: `c` } })).toBeUndefined();
    });

    test(`come after every other job, and never take an id another holds`, () => {
        const core = coreModelRoleEntries();
        const held = { ...core[0]!, id: `automation-x-grow` };
        const roles = withAutomationJobs([...core, held], [{ id: `x-grow`, prompt }, { id: `x-publish`, prompt }]);
        expect(roles.slice(0, core.length + 1)).toEqual([...core, held]);
        expect(roles.at(-1)?.id).toBe(`automation-x-publish`);
        expect(roles.filter((role) => role.id === `automation-x-grow`)).toEqual([held]);
    });
});

// (2026-12-23) Roles are placed beside the jobs, and served beside them rather than among them.
describe(`roles listed as jobs`, () => {
    const cards = [
        { id: `maya`, label: `Maya`, brief: `Answers customers.`, capabilities: [] },
        { id: `ops`, capabilities: [] },
    ];

    test(`each under its own job, named as its card is, with the setup it is on`, () => {
        const settings = SandboxSettingsSchema.parse({ roleSetups: { "role-maya": `high` } });
        expect(wornRoles(settings, cards, [])).toEqual([
            { id: `role-maya`, role: `maya`, label: `Maya`, brief: `Answers customers.`, on: `high` },
            { id: `role-ops`, role: `ops`, label: `ops` },
        ]);
    });

    test(`on none in a sandbox that never placed its jobs, and on a setup that is gone`, () => {
        expect(wornRoles(SandboxSettingsSchema.parse({}), cards, []).map((role) => role.on)).toEqual([undefined, undefined]);
        expect(wornRoles(SandboxSettingsSchema.parse({ roleSetups: { "role-maya": `setup-9` } }), cards, [])[0]?.on).toBeUndefined();
    });

    test(`never under an id a job already holds`, () => {
        expect(wornRoles(SandboxSettingsSchema.parse({}), cards, [{ id: `role-maya` }]).map((role) => role.role)).toEqual([`ops`]);
    });
});
