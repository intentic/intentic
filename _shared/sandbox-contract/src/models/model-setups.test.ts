import type { ModelPin } from "../schemas/agent.js";
import { type ModelSource, readyChain } from "./model-pins.js";
import { endpointProvider } from "./agent-catalog.js";
import type { ModelRole } from "./model-roles.js";
import {
    ladderIsEmpty,
    MODEL_SETUPS_MAX,
    ModelSetupSchema,
    placedJobs,
    presetPins,
    roleLadder,
    rolePins,
    roleSetupId,
    setupForPins,
    setupsFromRoleLists,
    withJobsPlaced,
    withOwnJobPlaced,
    withPlacements,
} from "./model-setups.js";

// What a job runs on is read here by the daemon and the browser alike, so the rules are pinned once: where a job starts,
// what a preset is worked out from, and what a written setup overrides.

const opus: ModelPin = { provider: `claude`, model: `claude-opus-5-5`, effort: `high` };
const haiku: ModelPin = { provider: `claude`, model: `claude-haiku-4-5` };

const CLAUDE: ModelSource = { provider: `claude`, ready: true, models: [`claude-haiku-4-5-20251001`, `claude-opus-4-8`, `claude-opus-5`, `claude-sonnet-5`] };
const CODEX: ModelSource = { provider: `codex`, ready: true, models: [`gpt-5.2-codex`, `gpt-5.6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5-mini`] };
const GEMINI: ModelSource = { provider: `gemini`, ready: true, models: [`gemini-3-flash`, `gemini-3-flash-lite`, `gemini-3-pro`] };

const NOTHING_SET = { modelSetups: [], roleSetups: {} };

describe(`a preset worked out from what is connected`, () => {
    test(`takes each connected provider's newest model on the preset's rung, in the order they come`, () => {
        expect(presetPins(`high`, [CLAUDE, CODEX, GEMINI]).map((pin) => pin.model)).toEqual([`claude-opus-5`, `gpt-5.6-sol`, `gemini-3-pro`]);
        expect(presetPins(`medium`, [CLAUDE, CODEX, GEMINI]).map((pin) => pin.model)).toEqual([`claude-sonnet-5`, `gpt-5.6-terra`, `gemini-3-flash`]);
        expect(presetPins(`low`, [CLAUDE, CODEX, GEMINI]).map((pin) => pin.model)).toEqual([`claude-haiku-4-5-20251001`, `gpt-5.6-luna`, `gemini-3-flash-lite`]);
    });

    test(`leaves out a provider that is not connected, a local endpoint, and anything past three`, () => {
        const local: ModelSource = { provider: endpointProvider(`ollama`), ready: true, models: [`qwen-coder`] };
        const extra: ModelSource = { provider: `grok`, ready: true, models: [`grok-5-heavy`] };
        expect(presetPins(`high`, [{ ...CLAUDE, ready: false }, local, CODEX, GEMINI, extra]).map((pin) => pin.provider)).toEqual([`codex`, `gemini`, `grok`]);
        expect(presetPins(`high`, [CLAUDE, CODEX, GEMINI, extra])).toHaveLength(3);
    });

    test(`takes a provider's own model over one it serves from another maker`, () => {
        const google: ModelSource = { provider: `gemini`, ready: true, models: [`claude-opus-4-6-thinking`, `gemini-3-pro`, `gemini-3-flash`] };
        expect(presetPins(`high`, [google])).toEqual([{ provider: `gemini`, model: `gemini-3-pro` }]);
        // With none of its own on the rung, the borrowed one still serves.
        expect(presetPins(`high`, [{ ...google, models: [`claude-opus-4-6-thinking`, `gemini-3-flash`, `gemini-3-flash-lite`] }])).toEqual([
            { provider: `gemini`, model: `claude-opus-4-6-thinking` },
        ]);
    });

    test(`is empty while nothing is connected`, () => {
        expect(presetPins(`low`, [])).toEqual([]);
    });
});

describe(`which setup a job runs on`, () => {
    test(`a job nobody placed runs on nothing, however much is connected`, () => {
        expect(roleSetupId(NOTHING_SET, `commit-message`)).toBeUndefined();
        expect(ladderIsEmpty(roleLadder(NOTHING_SET, `safety-judge`))).toBe(true);
        expect(rolePins(NOTHING_SET, `pipeline-fix`, [CLAUDE, CODEX, GEMINI])).toEqual([]);
    });

    test(`a job put on a preset nobody edited runs what is connected, and follows it`, () => {
        const settings = { modelSetups: [], roleSetups: { "commit-message": `low` } };
        expect(roleLadder(settings, `commit-message`)).toEqual({ kind: `preset`, preset: `low` });
        expect(rolePins(settings, `commit-message`, [CLAUDE])).toEqual([{ provider: `claude`, model: `claude-haiku-4-5-20251001` }]);
    });

    test(`a written preset is run as written, and stops following what is connected`, () => {
        const settings = { modelSetups: [{ id: `low`, pins: [opus] }], roleSetups: { "commit-message": `low` } };
        expect(rolePins(settings, `commit-message`, [CLAUDE, CODEX])).toEqual([opus]);
    });

    test(`a preset that was only renamed still follows what is connected`, () => {
        const settings = { modelSetups: [{ id: `low`, name: `Cheap` }], roleSetups: { "commit-message": `low` } };
        expect(roleLadder(settings, `commit-message`)).toEqual({ kind: `preset`, preset: `low` });
    });

    test(`a job put on a setup of the owner's runs that setup's models`, () => {
        const settings = { modelSetups: [{ id: `setup-1`, name: `Reviews`, pins: [opus, haiku] }], roleSetups: { "commit-message": `setup-1` } };
        expect(rolePins(settings, `commit-message`, [CLAUDE])).toEqual([opus, haiku]);
    });

    test(`an entry naming the account that pays keeps it, as stored and as resolved`, () => {
        const onWork = { ...opus, account: `acct-work` };
        const stored = ModelSetupSchema.parse({ id: `setup-1`, name: `Reviews`, pins: [onWork, haiku] });
        expect(stored.pins).toEqual([onWork, haiku]);
        // A list written before entries could name one reads as it did: every entry on the account with the most room.
        expect(ModelSetupSchema.parse({ id: `setup-1`, pins: [opus] }).pins).toEqual([opus]);
        const settings = { modelSetups: [stored], roleSetups: { "pipeline-fix": `setup-1` } };
        expect(readyChain([{ ...CLAUDE, accounts: [`acct-work`] }], rolePins(settings, `pipeline-fix`, [CLAUDE]))).toEqual([onWork, haiku]);
        // Its account gone, the job opens on the next entry.
        expect(readyChain([{ ...CLAUDE, accounts: [`acct-home`] }], rolePins(settings, `pipeline-fix`, [CLAUDE]))).toEqual([haiku]);
    });

    test(`a job put on a setup that is gone is on none`, () => {
        const settings = { modelSetups: [], roleSetups: { "commit-message": `setup-9` } };
        expect(roleSetupId(settings, `commit-message`)).toBeUndefined();
    });

    test(`a setup of the owner's with no models is empty, never a preset`, () => {
        const settings = { modelSetups: [{ id: `setup-1`, name: `Later` }], roleSetups: { "pipeline-fix": `setup-1` } };
        expect(ladderIsEmpty(roleLadder(settings, `pipeline-fix`))).toBe(true);
    });
    // What an extension's backend asks before it starts its own job unasked (state/fixes/auto-fix.ts).
    test(`the served jobs say which setup each is on now, and nothing for one on none`, () => {
        const served = [
            { id: `forge-fix`, label: `Issue fixes`, blurb: `Fix with agent on an issue.`, kind: `run` as const, icon: `wrench`, setup: `high` as const, enabled: true },
            { id: `pipeline-fix`, label: `Pipeline fixes`, blurb: `Fix on a failed pipeline.`, kind: `run` as const, icon: `wrench`, setup: `high` as const, enabled: true },
        ];
        // Never placed: every job runs on its own suggestion.
        expect(withPlacements({ modelSetups: [] }, served).map((role) => role.on)).toEqual([`high`, `high`]);
        // Placed: the one left out of the saved map is on none, and one on a setup that is gone is too.
        const placed = withPlacements({ modelSetups: [], roleSetups: { "forge-fix": `medium` } }, served);
        expect(placed.map((role) => role.on)).toEqual([`medium`, undefined]);
        expect(placed[1]).not.toHaveProperty(`on`);
        expect(withPlacements({ modelSetups: [], roleSetups: { "forge-fix": `setup-9` } }, served)[0]).not.toHaveProperty(`on`);
    });

    // What an extension may do with a job of its own (POST /settings/model-roles/own): main's CI repair, split from
    // `pipeline-fix`, carried onto the rung its work ran on, or carried off for an owner who had switched repairs off.
    const known = [
        { id: `commit-message`, setup: `low` as const },
        { id: `pipeline-fix`, setup: `high` as const },
        { id: `pipeline-repair`, setup: `high` as const },
    ];

    test(`a job put beside another of its extension's goes where that one's stored choice is`, () => {
        const placed = { roleSetups: { "commit-message": `low`, "pipeline-fix": `setup-2` } };
        expect(withOwnJobPlaced(placed, known, `pipeline-repair`, `pipeline-fix`)).toEqual({ "commit-message": `low`, "pipeline-fix": `setup-2`, "pipeline-repair": `setup-2` });
        // Already there: nothing to write.
        expect(withOwnJobPlaced({ roleSetups: { "pipeline-fix": `high`, "pipeline-repair": `high` } }, known, `pipeline-repair`, `pipeline-fix`)).toBeUndefined();
    });

    test(`beside a job that is on none, it is on none too`, () => {
        expect(withOwnJobPlaced({ roleSetups: { "commit-message": `low` } }, known, `pipeline-repair`, `pipeline-fix`)).toBeUndefined();
        expect(withOwnJobPlaced({ roleSetups: { "commit-message": `low`, "pipeline-repair": `medium` } }, known, `pipeline-repair`, `pipeline-fix`)).toEqual({ "commit-message": `low` });
    });

    test(`in a sandbox that never placed its jobs, beside writes nothing: both run on their suggestions already`, () => {
        expect(withOwnJobPlaced({}, known, `pipeline-repair`, `pipeline-fix`)).toBeUndefined();
    });

    test(`taken off the ladder, a job leaves every other job where it ran, written down if nothing was placed yet`, () => {
        expect(withOwnJobPlaced({}, known, `pipeline-repair`, undefined)).toEqual({ "commit-message": `low`, "pipeline-fix": `high` });
        expect(withOwnJobPlaced({ roleSetups: { "pipeline-fix": `high`, "pipeline-repair": `high` } }, known, `pipeline-repair`, undefined)).toEqual({ "pipeline-fix": `high` });
        // Already on none: nothing to write.
        expect(withOwnJobPlaced({ roleSetups: { "pipeline-fix": `high` } }, known, `pipeline-repair`, undefined)).toBeUndefined();
    });
});

test(`per-job lists become setups every job runs exactly as before on`, () => {
    const cases = [
        [`commit-message`, [haiku]],
        [`session-title`, [haiku]],
        [`pipeline-fix`, [opus]],
        [`safety-judge`, []],
    ] as const satisfies readonly (readonly [ModelRole, readonly ModelPin[]])[];
    const settings = setupsFromRoleLists(Object.fromEntries(cases));

    for (const [role, pins] of cases) {
        expect(rolePins(settings, role, [CLAUDE, CODEX])).toEqual(pins);
    }
    // A job that never had a list, or had an empty one, ran on nothing and is on none.
    expect([settings.roleSetups[`loop-iteration`], settings.roleSetups[`safety-judge`]]).toEqual([undefined, undefined]);
});


test("Low skips explicitly slow models and keeps the fast capable alternatives", () => {
    expect(presetPins("low", [
        { provider: "devin", ready: true, models: ["swe-1-6-slow", "swe-1-6-fast-slow", "swe-1-6-fast"] },
        CLAUDE,
    ])).toEqual([
        { provider: "devin", model: "swe-1-6-fast" },
        { provider: "claude", model: "claude-haiku-4-5-20251001" },
    ]);
});

describe(`a list of models written elsewhere, moved onto a setup`, () => {
    test(`goes onto the stored setup holding exactly that list, knobs and all, whatever order each entry's fields are in`, () => {
        const settings = { modelSetups: [{ id: `high`, pins: [{ effort: `high`, model: `claude-opus-5-5`, provider: `claude` } as ModelPin] }] };
        expect(setupForPins(settings, [opus], `x-studio`)).toEqual({ id: `high`, modelSetups: settings.modelSetups });
    });

    test(`makes a new setup named for it when none holds that list, at the lowest free number`, () => {
        const settings = { modelSetups: [{ id: `setup-1`, name: `Mine`, pins: [haiku] }, { id: `high`, pins: [{ ...opus, effort: `low` }] }] };
        const moved = setupForPins(settings, [opus, haiku], `x-grow`);
        expect(moved?.id).toBe(`setup-2`);
        expect(moved?.modelSetups.at(-1)).toEqual({ id: `setup-2`, name: `x-grow`, pins: [opus, haiku] });
    });

    test(`finds no room once the settings hold as many setups as they may`, () => {
        const modelSetups = Array.from({ length: MODEL_SETUPS_MAX }, (_, n) => ({ id: `setup-${n + 1}`, name: `S${n}`, pins: [haiku] }));
        expect(setupForPins({ modelSetups }, [opus], `full`)).toBeUndefined();
        expect(setupForPins({ modelSetups }, [haiku], `full`)?.id).toBe(`setup-1`);
    });
});

describe(`placing jobs`, () => {
    const known = [
        { id: `commit-message`, setup: `low` as const },
        { id: `loop-iteration`, setup: `high` as const },
    ];

    test(`in a sandbox that never placed its jobs, writes every known job down on its suggestion beside the one moved`, () => {
        expect(withJobsPlaced({}, known, [`automation-x-grow`], () => `setup-1`)).toEqual({
            "commit-message": `low`,
            "loop-iteration": `high`,
            "automation-x-grow": `setup-1`,
        });
    });

    test(`moves only the named jobs in a saved map, and takes one off every setup when it names none`, () => {
        const settings = { roleSetups: { "commit-message": `low`, "loop-iteration": `high` } };
        expect(withJobsPlaced(settings, known, [`loop-iteration`], () => undefined)).toEqual({ "commit-message": `low` });
        expect(placedJobs(settings, known)).toEqual(settings.roleSetups);
    });
});
