import { convertDocument, isJsonObject, type JsonObject } from "../documents/conversions.js";
import { CORE_MODEL_ROLES, type ModelRole } from "../models/model-roles.js";
import { rolePins } from "../models/model-setups.js";
import { SETTINGS_HISTORY } from "./settings-history.js";
import { RepoChecksFileSchema, RuleSchema, SandboxSettingsSchema, SandboxSettingsWriteSchema, SettingsPatchSchema } from "./settings.js";

// A rule that saves cleanly and silently does nothing is the failure this schema exists to refuse: an action, and a
// built-in's name, are checked against the moment they are written at.

const rule = (moment: string, action: unknown) => RuleSchema.safeParse({ id: `r`, label: `r`, moment, action });

describe(`which built-in stands at which moment`, () => {
    test(`the versioner stands at the landed moment and nowhere else`, () => {
        expect(rule(`agent.landed`, { kind: `builtin`, name: `version-landed` }).success).toBe(true);
        expect(rule(`turn.ending`, { kind: `builtin`, name: `version-landed` }).success).toBe(false);
    });

    // It pushes what the versioner committed, which only the landed moment has.
    test(`the back-up stands at the landed moment and nowhere else`, () => {
        expect(rule(`agent.landed`, { kind: `builtin`, name: `push-landed` }).success).toBe(true);
        expect(rule(`agent.finished`, { kind: `builtin`, name: `push-landed` }).success).toBe(false);
        expect(rule(`turn.ending`, { kind: `builtin`, name: `push-landed` }).success).toBe(false);
    });

    test(`the look stands at the turn's end and not at the landing`, () => {
        expect(rule(`turn.ending`, { kind: `builtin`, name: `verify-ui-edits` }).success).toBe(true);
        expect(rule(`agent.landed`, { kind: `builtin`, name: `verify-ui-edits` }).success).toBe(false);
    });

    test(`the landed moment takes no verdict and no command: the work is already in the tree`, () => {
        expect(rule(`agent.landed`, { kind: `verdict`, verdict: `allow` }).success).toBe(false);
        expect(rule(`agent.landed`, { kind: `command`, command: `pnpm test` }).success).toBe(false);
    });

    test(`there is no push moment: nothing runs on the way to a push, CI checks what was pushed`, () => {
        expect(rule(`push.starting`, { kind: `command`, command: `pnpm test` }).success).toBe(false);
    });
});

describe(`where a command lives`, () => {
    test(`settings refuse a command rule, since it belongs to the repository it checks`, () => {
        const command = { id: `lint`, label: `lint`, moment: `file.edited`, action: { kind: `command`, command: `oxlint {file}` } };
        expect(SandboxSettingsSchema.safeParse({ rules: [command] }).success).toBe(false);
        const land = { id: `auto-land`, label: `land`, moment: `agent.finished`, action: { kind: `verdict`, verdict: `allow` } };
        expect(SandboxSettingsSchema.safeParse({ rules: [land] }).success).toBe(true);
    });

    test(`a repository declares edit, turn and land checks, and no push check`, () => {
        const file = (checks: unknown[]) => RepoChecksFileSchema.safeParse({ checks }).success;
        expect(
            file([
                { when: `edit`, run: `lint {file}` },
                { when: `turn`, run: `pnpm verify:turn` },
                { when: `land`, run: `pnpm verify` },
            ]),
        ).toBe(true);
        expect(file([{ when: `push`, run: `pnpm verify:push` }])).toBe(false);
    });

    // `land` is retired: it runs nothing, so a file written while it ran reads however it spelled one.
    test(`a retired land check still reads, however many a file names and whatever paths it gives`, () => {
        const file = (checks: unknown[]) => RepoChecksFileSchema.safeParse({ checks }).success;
        expect(
            file([
                { when: `land`, run: `pnpm verify` },
                { when: `land`, run: `pnpm test` },
            ]),
        ).toBe(true);
        expect(file([{ when: `land`, run: `pnpm verify`, paths: [`src/**`] }])).toBe(true);
    });
});

// Only the checks a repository declares run when a turn ends, and the daemon adds them to a turn's rules without saving
// them. An owner's rule there from before still reads, its conversion drops it, and no save may stand a new one there.
describe(`an owner's rule at the turn.ending moment`, () => {
    const look = {
        id: `verify-ui-edits`,
        label: `Look at what changed`,
        moment: `turn.ending`,
        action: { kind: `builtin`, name: `verify-ui-edits` },
    };
    const land = { id: `auto-land`, label: `land`, moment: `agent.finished`, action: { kind: `verdict`, verdict: `allow` } };

    test(`still reads, so an older file parses`, () => {
        expect(SandboxSettingsSchema.safeParse({ rules: [look, land] }).success).toBe(true);
    });

    test(`is refused on a save`, () => {
        const saved = SandboxSettingsWriteSchema.safeParse(SandboxSettingsSchema.parse({ rules: [look, land] }));
        expect(saved.error?.issues.map(({ message, path }) => ({ message, path }))).toEqual([
            {
                message: `turn.ending runs only the checks a repository declares in its own .intentic/checks.json, so a rule cannot stand there`,
                path: [`rules`],
            },
        ]);
        expect(SandboxSettingsWriteSchema.safeParse(SandboxSettingsSchema.parse({ rules: [land] })).success).toBe(true);
    });

    test(`is dropped from a stored file by its conversion, which leaves every other rule and settles`, () => {
        const converted = convertDocument(SETTINGS_HISTORY, `object`, { rules: [look, land] }, true);
        expect(converted.value).toEqual({ rules: [land] });
        expect(converted.changes.map(({ conversion }) => conversion)).toEqual([
            `drops rules at the retired turn.ending moment (and the verify-ui-edits built-in), which run nothing`,
        ]);
    });
});

// keep-warm's four top-level settings became one object on 2026-09-26, and the object itself the sandbox's own decision on
// 2026-12-19: a file from any era converges on none of them, and keeps every other pick.
describe(`the retired keep-warm settings`, () => {
    test(`the flat keys and the object they once folded into are both dropped, with the rest of the file kept`, () => {
        const stored = {
            timezone: `Europe/Warsaw`,
            keepWarm: true,
            keepWarmHours: 6,
            keepWarmMinTokens: 50_000,
            keepWarmReserve: 20,
            workspaceMap: true,
        };
        const converted = convertDocument(SETTINGS_HISTORY, `object`, stored, true);
        expect(converted.value).toEqual({ timezone: `Europe/Warsaw`, workspaceMap: true });
        expect(SandboxSettingsSchema.parse(converted.value)).not.toHaveProperty(`keepWarm`);
    });

    test(`an object written while it was a setting is dropped too`, () => {
        const converted = convertDocument(SETTINGS_HISTORY, `object`, { keepWarm: { auto: true, hours: 2 }, workspaceMap: false }, true);
        expect(converted.value).toEqual({ workspaceMap: false });
    });
});

// Tool-result clearing lost its A/B and was removed (2026-10-12); a file that still switches it on reads, without it.
test(`a stored tool-result clearing switch is dropped, and the rest of the file kept`, () => {
    const converted = convertDocument(
        SETTINGS_HISTORY,
        `object`,
        { workspaceMap: true, toolResultClearing: true, toolResultClearingHoldout: 0.5 },
        true,
    );
    expect(converted.value).toEqual({ workspaceMap: true });
    expect(SandboxSettingsSchema.parse(converted.value).workspaceMap).toBe(true);
});

// The field notes were removed (2026-11-06); a file that still switches them on reads, without them.
test(`stored field-notes settings are dropped, and the rest of the file kept`, () => {
    const converted = convertDocument(
        SETTINGS_HISTORY,
        `object`,
        { workspaceMap: true, fieldNotes: true, fieldNotesBudget: 4000, fieldNotesHoldout: 0.5 },
        true,
    );
    expect(converted.value).toEqual({ workspaceMap: true });
    expect(SandboxSettingsSchema.parse(converted.value).workspaceMap).toBe(true);
});

// iq was removed (2026-11-18); a file that still switches its teaching on reads, without it.
test(`stored iq teaching settings are dropped, and the rest of the file kept`, () => {
    const converted = convertDocument(SETTINGS_HISTORY, `object`, { workspaceMap: false, iqSearch: true, iqSearchHoldout: 0.5 }, true);
    expect(converted.value).toEqual({ workspaceMap: false });
    expect(SandboxSettingsSchema.parse(converted.value).workspaceMap).toBe(false);
});

// What a job runs on, read the way every reader reads it, over a sandbox with nothing connected: the setups a stored
// file converts into are judged by what they make each job run on, not by their shape.
const runsOn = (stored: unknown, role: ModelRole): readonly unknown[] => {
    const converted = convertDocument(SETTINGS_HISTORY, `object`, stored, true);
    return rolePins(SandboxSettingsSchema.parse(converted.value), role, []);
};

// The pre-push fix's model list went with the fix a refused push used to offer (2026-09-28). A settings file that still
// names it must read, since an unknown role refuses the whole file, and every other job's list stays as its owner set it.
describe(`the retired pre-push fix role`, () => {
    const pin = { provider: `claude`, model: `claude-opus-5-5` };

    test(`is dropped from a stored file, leaving every other job's list, and the file reads`, () => {
        const stored = { modelRoles: { "pipeline-fix": [pin], "pre-push-fix": [pin] } };
        // (2026-11-26) Any job's id reads since extensions declare their own, so a choice naming one nobody declares is kept.
        expect(SandboxSettingsSchema.safeParse({ roleSetups: { "pre-push-fix": `high` } }).success).toBe(true);
        expect(runsOn(stored, `pipeline-fix`)).toEqual([pin]);
    });
});

// The Refactors job arrived on 2026-10-09; a file from before it carries the owner's Maintenance chores list over, so a
// refactor started from Health opens on a model they chose rather than on an empty job.
describe(`the new Refactors job`, () => {
    const opus = { provider: `claude`, model: `claude-opus-5-5` };
    const sol = { provider: `codex`, model: `gpt-sol-6.1` };

    test(`takes the Maintenance chores list in a file from before it, and every other list stays`, () => {
        const stored = { modelRoles: { "maintenance-chore": [opus, sol], "pipeline-fix": [sol] } };
        expect(runsOn(stored, `refactor-run`)).toEqual([opus, sol]);
        expect(runsOn(stored, `pipeline-fix`)).toEqual([sol]);
    });

    test(`leaves a list the owner set, even an emptied one`, () => {
        expect(runsOn({ modelRoles: { "maintenance-chore": [opus], "refactor-run": [sol] } }, `refactor-run`)).toEqual([sol]);
        expect(runsOn({ modelRoles: { "maintenance-chore": [opus], "refactor-run": [] } }, `refactor-run`)).toEqual([]);
    });
});

// Setups (2026-10-12): per-job lists and the default list become named setups that jobs share.
describe(`per-job model lists`, () => {
    const opus = { provider: `claude`, model: `claude-opus-5-5`, effort: `high` };
    const haiku = { provider: `claude`, model: `claude-haiku-4-5` };
    const sol = { provider: `codex`, model: `gpt-sol-6.1` };

    test(`become setups that every job runs exactly as before on`, () => {
        const cases = [
            [`commit-message`, [haiku]],
            [`session-title`, [haiku]],
            [`pipeline-fix`, [opus, sol]],
            [`refactor-run`, [opus, sol]],
            [`handoff-summary`, [sol, haiku]],
            [`safety-judge`, []],
        ] as const satisfies readonly (readonly [ModelRole, readonly unknown[]])[];
        for (const [role, pins] of cases) {
            expect(runsOn({ modelRoles: Object.fromEntries(cases) }, role)).toEqual(pins);
        }
    });

    test(`share a setup where they held one list, which becomes the preset most of them suit`, () => {
        const converted = convertDocument(
            SETTINGS_HISTORY,
            `object`,
            { modelRoles: { "commit-message": [haiku], "session-title": [haiku], "pipeline-fix": [opus], "handoff-summary": [sol] } },
            true,
        );
        expect(converted.value).toEqual({
            modelSetups: [
                { id: `low`, pins: [haiku] },
                { id: `setup-1`, name: `Setup 1`, pins: [sol] },
                { id: `high`, pins: [opus] },
            ],
            roleSetups: { "commit-message": `low`, "session-title": `low`, "handoff-summary": `setup-1`, "pipeline-fix": `high` },
        });
    });

    test(`carry the default list to every job that had none of its own`, () => {
        const stored = { modelDefault: [sol], modelRoles: { "pipeline-fix": [opus] } };
        expect(runsOn(stored, `commit-message`)).toEqual([sol]);
        expect(runsOn(stored, `loop-iteration`)).toEqual([sol]);
        expect(runsOn(stored, `pipeline-fix`)).toEqual([opus]);
    });

    test(`leave a job that never had a list on none, running exactly as before`, () => {
        const converted = convertDocument(SETTINGS_HISTORY, `object`, { modelRoles: {} }, true);
        expect(converted.value).toEqual({ modelSetups: [], roleSetups: {} });
        expect(runsOn({ modelRoles: {} }, `safety-judge`)).toEqual([]);
    });

    test(`read once, and a file already in setups is left alone`, () => {
        expect(convertDocument(SETTINGS_HISTORY, `object`, { modelSetups: [{ id: `low`, pins: [haiku] }], roleSetups: {} }, true).changes).toEqual(
            [],
        );
    });
});

test("disk retention defaults bound checkouts and restore points while preserving explicit zero", () => {
    const defaults = SandboxSettingsSchema.parse({});
    expect(defaults.agentRetentionDays).toBe(3);
    expect(defaults.heldCheckoutDays).toBe(7);
    expect(defaults.retention.restorePointKeepDays).toBe(30);
    const existing = SandboxSettingsSchema.parse({ heldCheckoutDays: 0, retention: { restorePointKeepDays: 0 } });
    expect(existing.heldCheckoutDays).toBe(0);
    expect(existing.retention.restorePointKeepDays).toBe(0);
});

// Settings the engine owns (2026-12-19): a file that still names one reads, without it, and keeps every other pick.
describe(`settings the engine decides`, () => {
    const retired = {
        toolSearch: false,
        toolSearchHoldout: 0.5,
        stableSystemPrompt: false,
        toolHotSet: false,
        guidanceOnDemandHoldout: 0,
        meterLine: false,
        coldTrim: false,
        coldTrimMinTokens: 1,
        contextPruneHoldout: 1,
        workspaceMapHoldout: 0.1,
        outputHoldout: 0.1,
        limitMoveCarryUnder: 1,
        handoffSummaryOver: 2,
        homeFreshOver: 3,
        childRerunHorizonHours: 1,
        subagentReservePercent: 20,
        subagentsAtOnce: 2,
        subagentsPerTurn: 3,
        subagentDepth: 1,
        automationThreadsAtOnce: 1,
        turnCapMinutes: 5,
        runnerReclaimHours: 1,
        hashlineEdits: true,
        remoteIceServers: [],
        keepWarm: { auto: true },
        leanRustBuilds: true,
        rustIncrementalOff: true,
        sharedCargoTargets: true,
        buildOutputIdleHours: 1,
        diskReapBelowPercent: 30,
        autoRepair: false,
        camera: { maxWatchMinutes: 5, keepFramesDays: 0 },
        gpu: { shells: `all`, timeoutMinutes: 30 },
        audio: { engine: `whisper`, maxListenMinutes: 5, keepRecordingsDays: 0 },
    } as const;

    test(`every one of them is dropped, and what the file also holds stays`, () => {
        const converted = convertDocument(SETTINGS_HISTORY, `object`, { ...retired, workspaceMap: false }, true);
        expect(converted.value).toEqual({ workspaceMap: false, gpu: { shells: `all` }, audio: { engine: `whisper` } });
        const settings = SandboxSettingsSchema.parse(converted.value);
        expect(settings.gpu.shells).toBe(`all`);
        expect(settings.audio.engine).toBe(`whisper`);
    });

    test(`a file already without them converges on no change`, () => {
        expect(convertDocument(SETTINGS_HISTORY, `object`, { workspaceMap: false, gpu: { shells: `all` } }, true).changes).toEqual([]);
    });

    test(`the schema holds none of them any more`, () => {
        const keys = Object.keys(SandboxSettingsSchema.shape);
        for (const key of Object.keys(retired).filter((name) => name !== `gpu` && name !== `audio`)) {
            expect(keys).not.toContain(key);
        }
        expect(Object.keys(SandboxSettingsSchema.parse({}).gpu)).not.toContain(`timeoutMinutes`);
        expect(Object.keys(SandboxSettingsSchema.parse({}).audio)).not.toContain(`maxListenMinutes`);
    });
});

describe(`restore points' retention, renamed so a stored zero is the owner's own (2026-10-18)`, () => {
    const read = (retention: Record<string, unknown>) => {
        const converted = convertDocument(SETTINGS_HISTORY, `object`, { retention: { transcriptDays: 7, ...retention } }, true);
        return { retention: SandboxSettingsSchema.parse(converted.value).retention, changes: converted.changes };
    };

    test(`an earlier release's stored zero, which the settings page wrote for the old default, takes the 30-day default`, () => {
        const { retention, changes } = read({ restorePointDays: 0 });
        expect(retention.restorePointKeepDays).toBe(30);
        expect(retention.transcriptDays).toBe(7);
        expect(changes.map((change) => change.at)).toEqual([`retention`]);
    });

    test(`a positive choice carries over`, () => {
        expect(read({ restorePointDays: 90 }).retention.restorePointKeepDays).toBe(90);
    });

    test(`a zero stored under the new key is kept, and read again changes nothing`, () => {
        const { retention, changes } = read({ restorePointKeepDays: 0 });
        expect(retention.restorePointKeepDays).toBe(0);
        expect(changes).toEqual([]);
    });

    test(`a file naming both keeps the new one`, () => {
        expect(read({ restorePointDays: 0, restorePointKeepDays: 5 }).retention.restorePointKeepDays).toBe(5);
    });
});

describe(`converted documents and raw command output, renamed so a stored zero takes the new defaults (2026-12-20)`, () => {
    const read = (retention: Record<string, unknown>) => {
        const converted = convertDocument(SETTINGS_HISTORY, `object`, { retention: { transcriptDays: 7, ...retention } }, true);
        return { retention: SandboxSettingsSchema.parse(converted.value).retention, stored: converted.value, changes: converted.changes };
    };

    test(`an earlier release's stored zero, which every save wrote, takes 30 and 14 days`, () => {
        const { retention, stored, changes } = read({ cacheDays: 0, rawOutputDays: 0 });
        expect(retention).toMatchObject({ transcriptDays: 7, cacheKeepDays: 30, rawOutputKeepDays: 14 });
        expect(stored).toEqual({ retention: { transcriptDays: 7, cacheKeepDays: 30, rawOutputKeepDays: 14 } });
        expect(changes.map((change) => change.conversion)).toEqual([
            `carries cacheDays into cacheKeepDays, a stored zero taking the 30-day default`,
            `carries rawOutputDays into rawOutputKeepDays, a stored zero taking the 14-day default`,
        ]);
    });

    test(`a positive choice carries over`, () => {
        expect(read({ cacheDays: 90, rawOutputDays: 3 }).retention).toMatchObject({ cacheKeepDays: 90, rawOutputKeepDays: 3 });
    });

    test(`a zero stored under the new keys is the owner's own, kept forever, and read again changes nothing`, () => {
        const { retention, changes } = read({ cacheKeepDays: 0, rawOutputKeepDays: 0 });
        expect(retention).toMatchObject({ cacheKeepDays: 0, rawOutputKeepDays: 0 });
        expect(changes).toEqual([]);
    });

    test(`a file naming both keeps the new one`, () => {
        expect(read({ cacheDays: 0, cacheKeepDays: 5 }).retention.cacheKeepDays).toBe(5);
    });
});

// Night hours became being away (2026-12-22). Until 2026-12-20 every save wrote the switch as `on`, so an `on` stored false
// cannot tell the owner's off from the old default and reads as on; `daily: false` is only ever the owner's own.
describe(`night hours, folded into being away`, () => {
    const read = (settings: Record<string, unknown>) => {
        const { value } = convertDocument(SETTINGS_HISTORY, `object`, settings, true);
        return { away: SandboxSettingsSchema.parse(value).whenAway, stored: value };
    };
    const BY_DEFAULT = { carryOn: true, afterMinutes: 30 } as const;

    test(`the hours go, and what was at its default leaves nothing behind`, () => {
        for (const nightHours of [{ from: `02:30`, to: `09:00` }, { on: false, from: `21:30`, to: `06:15` }, { daily: true }]) {
            expect(read({ nightHours })).toEqual({ away: BY_DEFAULT, stored: {} });
        }
    });

    // A question they kept is the guardrails' answer since 2026-12-24, which a boot step carries over from this file.
    test(`the owner's off stays off, and what a question gets is no setting`, () => {
        expect(read({ nightHours: { daily: false, from: `22:00` } })).toEqual({ away: { ...BY_DEFAULT, carryOn: false }, stored: { whenAway: { carryOn: false } } });
        expect(read({ nightHours: { questions: `defer` } })).toEqual({ away: BY_DEFAULT, stored: { whenAway: {} } });
    });

    test(`a night begun by hand is not carried, since its stamp outlived its morning`, () => {
        expect(read({ nightHours: { daily: false, asleepSince: 1_765_700_000_000 } }).away.leftAt).toBeUndefined();
    });

    test(`a file naming both keeps what it says in the new one`, () => {
        expect(read({ nightHours: { daily: false, questions: `defer` }, whenAway: { carryOn: true, afterMinutes: 60 } }).away).toEqual({
            carryOn: true,
            afterMinutes: 60,
        });
    });

    test(`an off stored under the new key is read again unchanged`, () => {
        expect(convertDocument(SETTINGS_HISTORY, `object`, { whenAway: { carryOn: false } }, true).changes).toEqual([]);
    });
});

describe(`default job setups`, () => {
    const sources = [{ provider: `claude`, ready: true, models: [`claude-haiku-4-5`, `claude-sonnet-5`, `claude-opus-5`] }] as const;

    test(`new settings place no job, and every job runs on its suggested preset`, () => {
        const settings = SandboxSettingsSchema.parse({});
        expect(settings.roleSetups).toBeUndefined();
        expect(CORE_MODEL_ROLES.find((role) => role.id === `commit-message`)?.setup).toBe(`low`);
        expect(rolePins(settings, `commit-message`, sources)).toEqual([{ provider: `claude`, model: `claude-haiku-4-5` }]);
        expect(rolePins(settings, `safety-judge`, sources)).toEqual([{ provider: `claude`, model: `claude-sonnet-5` }]);
        expect(rolePins(settings, `safety-judge`, [])).toEqual([]);
    });

    test(`an extension's job runs on what its declaration suggests, and a job nobody declares on none`, () => {
        const settings = SandboxSettingsSchema.parse({});
        expect(rolePins(settings, `pipeline-fix`, sources, `high`)).toEqual([{ provider: `claude`, model: `claude-opus-5` }]);
        expect(rolePins(settings, `pipeline-fix`, sources)).toEqual([]);
    });

    test(`saved assignments keep their choices and jobs left off`, () => {
        expect(SandboxSettingsSchema.parse({ roleSetups: {} }).roleSetups).toEqual({});
        expect(SandboxSettingsSchema.parse({ roleSetups: { "commit-message": `high` } }).roleSetups).toEqual({ "commit-message": `high` });
        const saved = SandboxSettingsSchema.parse({ roleSetups: {} });
        expect(SandboxSettingsWriteSchema.parse({ ...saved, productAnalytics: false }).roleSetups).toEqual({});
        // A saved map leaves a job it does not name on none, whatever it is suggested.
        expect(rolePins(saved, `commit-message`, sources)).toEqual([]);
        expect(rolePins(saved, `pipeline-fix`, sources, `high`)).toEqual([]);
    });

    test(`a choice for an extension's job is kept through a save, whether or not anything declares it now`, () => {
        const saved = SandboxSettingsSchema.parse({
            roleSetups: { "commit-message": `low`, "deployment-fix": `medium`, "saldeo-reconcile": `high` },
        });
        const written = SandboxSettingsWriteSchema.parse({ ...saved, productAnalytics: false });
        expect(written.roleSetups).toEqual({ "commit-message": `low`, "deployment-fix": `medium`, "saldeo-reconcile": `high` });
        expect(rolePins(written, `deployment-fix`, sources)).toEqual([{ provider: `claude`, model: `claude-sonnet-5` }]);
    });
});

// Files written during the removed guidance experiment still load through settings history.
test("retires guidance experiment settings while preserving other owner settings", () => {
    const converted = convertDocument(SETTINGS_HISTORY, `object`, { guidanceLean: false, guidanceLeanHoldout: 0.3, workspaceMap: false }, true);
    expect(converted.value).toEqual({ workspaceMap: false });
    expect(converted.changes).toHaveLength(2);
});

// Turn breaks follow the mode (2026-12-19): a stored `wait` was the default every save wrote, so it follows the mode now;
// any other answer stays the owner's own.
describe(`turn breaks folded into the owner's answers apart from the mode`, () => {
    test(`a stored wait follows the mode and another answer is kept`, () => {
        const stored = { limitPolicy: `resend`, outagePolicy: `wait`, stopPolicy: `retry`, workspaceMap: false };
        const converted = convertDocument(SETTINGS_HISTORY, `object`, stored, true);
        expect(converted.value).toEqual({ turnBreaks: { limit: `resend`, stopped: `retry` }, workspaceMap: false });
        expect(SandboxSettingsSchema.parse(converted.value).turnBreaks).toEqual({ limit: `resend`, stopped: `retry` });
    });

    test(`every ending at its old default leaves nothing set apart`, () => {
        const converted = convertDocument(SETTINGS_HISTORY, `object`, { limitPolicy: `wait`, outagePolicy: `wait`, stopPolicy: `wait` }, true);
        expect(converted.value).toEqual({ turnBreaks: {} });
    });

    test(`an answer this ending does not take follows the mode instead of refusing the file`, () => {
        const converted = convertDocument(SETTINGS_HISTORY, `object`, { outagePolicy: `move`, limitPolicy: `move` }, true);
        expect(converted.value).toEqual({ turnBreaks: { limit: `move` } });
    });

    test(`a file already past it converts nothing`, () => {
        expect(convertDocument(SETTINGS_HISTORY, `object`, { turnBreaks: { outage: `retry` } }, true).changes).toEqual([]);
    });
});

// settings.json holds only what differs from the defaults (documents/choices.ts), a group field by field, so every field
// of a group has to read as its own default when it alone is left out.
describe(`settings left out`, () => {
    const defaults = SandboxSettingsSchema.parse({});
    const without = (value: JsonObject, defaultsOf: JsonObject): JsonObject[] =>
        Object.entries(value).flatMap(([key, held]) => {
            const { [key]: _gone, ...rest } = defaultsOf;
            const inner = isJsonObject(held) && isJsonObject(defaultsOf[key]) ? without(held, defaultsOf[key]).map((one) => ({ ...defaultsOf, [key]: one })) : [];
            return [rest, ...inner];
        });

    test(`each reads as its default, at any depth`, () => {
        const partials = without(defaults, defaults);
        expect(partials.length).toBeGreaterThan(Object.keys(defaults).length);
        for (const partial of partials) {
            expect(SandboxSettingsSchema.parse(partial)).toEqual(defaults);
        }
    });

    test(`a file a save wrote whole keeps what was chosen, and reads as it did`, () => {
        const chosen = { mode: `hands-off`, workspaceMap: true, retention: { transcriptDays: 90 }, gpu: { shells: `all` } };
        // The builds that saved every setting had the night's hours where being away is now, held three answers that are the
        // guardrails' since, and knew five periods.
        const { whenAway: _later, ...then } = SandboxSettingsSchema.parse(chosen);
        const since = {
            nightHours: { daily: true, from: `23:00`, to: `07:00`, questions: `decide` },
            admission: { schedule: `allow`, event: `allow`, listener: `allow`, workspace: `allow`, workflow: `allow` },
            actionRules: {},
            contacts: { agentMayAccept: false },
            retention: { transcriptDays: 90, restorePointKeepDays: 30, privacyVaultDays: 0, cacheKeepDays: 30, rawOutputKeepDays: 14 },
        };
        const whole = JSON.parse(JSON.stringify({ ...then, ...since }));
        const pruned = convertDocument(SETTINGS_HISTORY, `object`, whole).value;
        expect(pruned).toEqual(chosen);
        expect(SandboxSettingsSchema.parse(pruned)).toEqual(SandboxSettingsSchema.parse(chosen));
    });

    test(`a file that names only some of them keeps each as written, its default included`, () => {
        const byHand = { followOrigin: true, systemPrompt: ``, skills: [`lsp`, `fileq`] };
        expect(convertDocument(SETTINGS_HISTORY, `object`, byHand).value).toEqual(byHand);
    });
});

describe(`a change to some settings`, () => {
    test(`holds what was sent and fills in nothing else`, () => {
        expect(SettingsPatchSchema.parse({ chatPages: false })).toEqual({ chatPages: false });
        expect(SettingsPatchSchema.parse({ gpu: { shells: `all`, pausedFor: `a reset` }, madeUp: 1 })).toEqual({ gpu: { shells: `all`, pausedFor: `a reset` } });
    });

    test(`refuses what a whole save refuses`, () => {
        const command = { id: `lint`, label: `lint`, moment: `file.edited`, action: { kind: `command`, command: `oxlint {file}` } };
        const retired = { id: `look`, label: `look`, moment: `turn.ending`, action: { kind: `builtin`, name: `verify-ui-edits` } };
        expect(SettingsPatchSchema.safeParse({ rules: [command] }).success).toBe(false);
        expect(SettingsPatchSchema.safeParse({ rules: [retired] }).success).toBe(false);
        expect(SettingsPatchSchema.safeParse({ automationFailureLimit: 99 }).success).toBe(false);
    });
});
