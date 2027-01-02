import type { ModelPin } from "../schemas/agent.js";
import type { ModelSource } from "./model-pins.js";
import { endpointProvider } from "./agent-catalog.js";
import {
    ladderIsEmpty,
    ladderPins,
    MODEL_SETUPS_MAX,
    placedJobs,
    presetPins,
    roleLadder,
    rolePins,
    roleSetupId,
    setupForPins,
    setupsFromRoleLists,
    withJobsPlaced,
    withoutJob,
    withOwnJobPlaced,
    withPlacements,
} from "./model-setups.js";
import { coreModelRoleEntries, type PresetSetup } from "./model-roles.js";

// What a job runs on, read here by the daemon and the browser alike: where a job starts, what a preset is worked out from,
// and what a written setup overrides.

const opus: ModelPin = { provider: `claude`, model: `claude-opus-5-5`, effort: `high` };
const haiku: ModelPin = { provider: `claude`, model: `claude-haiku-4-5` };

const source = (provider: string, ...models: string[]): ModelSource => ({ provider, ready: true, models });
// Five sign-ins as a well-connected sandbox has them, the ids those on the owner's own rungs on 2026-12-21.
const CLAUDE = source(`claude`, `claude-sonnet-5-6`, `claude-opus-5-6`, `claude-fable-5-2`, `claude-haiku-5-5`, `claude-opus-5-5`);
const CODEX = source(`codex`, `gpt-6.3-astra`, `gpt-6.3-sol`, `gpt-6.1-terra`, `gpt-6-luna`);
const KIMI = source(`kimi`, `kimi-k3.2-flash`, `kimi-k3.1-pro`, `kimi-k3`, `kimi-k2.6`);
const GEMINI = source(`gemini`, `gemini-4-neon-xhigh`, `gemini-helium`, `gemini-3.8-flash`, `gemini-3.1-flash-lite`);
const DEVIN = source(`devin`, `swe-2-flash-medium`, `swe-1-6-slow`);
const EVERYTHING = [CLAUDE, CODEX, KIMI, GEMINI, DEVIN];
const GROK = source(`grok`, `grok-4.20-multi-agent-0309`, `grok-4.7`, `grok-4.6`);
const META = source(`meta`, `muse-spark-1.3`, `muse-wonder-1.0`, `muse-ember-1.1`);
const ZAI = source(`zai`, `glm-5.4`, `glm-5.3`, `glm-5.3-flash`);
const GOOGLE_SELLING_CLAUDE = source(`gemini`, `claude-opus-4-6-thinking`, `gemini-3-pro`, `gemini-3-flash`, `gemini-3-flash-lite`);

const suggested = (preset: PresetSetup, sources: readonly ModelSource[]): string[] => presetPins(preset, sources).map((pin) => pin.model);

describe(`a preset worked out from what is connected`, () => {
    test.each<[string, readonly ModelSource[], Record<PresetSetup, string[]>]>([
        [
            `everything: free sign-ins first on the cheap rungs, the strongest subscriptions first on High, six at most`,
            [...EVERYTHING, GROK],
            {
                low: [`swe-2-flash-medium`, `gemini-3.1-flash-lite`, `grok-4.7`, `gpt-6-luna`, `claude-haiku-5-5`, `kimi-k3.2-flash`],
                medium: [`gemini-helium`, `swe-2-flash-medium`, `grok-4.7`, `gpt-6.1-terra`, `claude-sonnet-5-6`, `kimi-k3.2-flash`],
                high: [`claude-opus-5-6`, `gpt-6.3-astra`, `kimi-k3.2-flash`, `gemini-4-neon-xhigh`],
            },
        ],
        [
            `a provider without its suggested line: its newest on the rung`,
            [source(`codex`, `gpt-5.2-codex`, `gpt-5.6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5-mini`)],
            { low: [`gpt-5.6-luna`], medium: [`gpt-5.6-terra`], high: [`gpt-5.6-sol`] },
        ],
        [`free sign-ins alone: High steps down to the everyday models, never to a slow one`, [DEVIN], { low: [`swe-2-flash-medium`], medium: [`swe-2-flash-medium`], high: [`swe-2-flash-medium`] }],
        // 2026-12-21: with no tier word in their ids, these were suggested for High beside Opus on scores below Terra's.
        [
            `makers behind the frontier: off High beside a frontier subscription`,
            [GROK, ZAI, META, CLAUDE],
            {
                low: [`muse-ember-1.1`, `grok-4.7`, `claude-haiku-5-5`, `glm-5.3-flash`],
                medium: [`grok-4.7`, `claude-sonnet-5-6`, `muse-wonder-1.0`, `glm-5.4`],
                high: [`claude-opus-5-6`],
            },
        ],
        [`one line alone: the nearest rung it has`, [GROK], { low: [`grok-4.7`], medium: [`grok-4.7`], high: [`grok-4.7`] }],
        [`a frontier model alone: Low stays empty rather than climb to it`, [source(`claude`, `claude-opus-5-6`)], { low: [], medium: [`claude-opus-5-6`], high: [`claude-opus-5-6`] }],
        [`a catalog reselling another maker's: the provider's own first`, [GOOGLE_SELLING_CLAUDE], { low: [`gemini-3-flash-lite`], medium: [`gemini-3-flash`], high: [`gemini-3-pro`, `gemini-3-flash`] }],
        [`nothing signed in, and an endpoint, which is the owner's to place`, [{ ...CLAUDE, ready: false }, source(endpointProvider(`ollama`), `qwen-coder`)], { low: [], medium: [], high: [] }],
    ])(`%s`, (_name, sources, presets) => {
        expect({ low: suggested(`low`, sources), medium: suggested(`medium`, sources), high: suggested(`high`, sources) }).toEqual(presets);
    });

    test(`a slow model is never suggested, on Low either`, () => {
        expect(suggested(`low`, [source(`devin`, `swe-1-6-slow`, `swe-1-6-fast`)])).toEqual([`swe-1-6-fast`]);
        expect(suggested(`low`, [source(`devin`, `swe-1-6-slow`)])).toEqual([]);
    });

    test(`every entry follows its line at an effort its model publishes, but a release seated by name`, () => {
        const tiers = { ...CLAUDE, efforts: { "claude-opus-5-6": [`low`, `medium`, `high`], "claude-sonnet-5-6": [`low`, `medium`] } };
        expect(presetPins(`high`, [tiers])).toEqual([{ provider: `claude`, model: `claude-opus-5-6`, latest: true, effort: `medium` }]);
        expect(presetPins(`medium`, [tiers])[0]?.effort).toBe(`medium`);
        expect(presetPins(`low`, [tiers])).toEqual([{ provider: `claude`, model: `claude-haiku-5-5`, latest: true }]);
        expect(ladderPins({ kind: `preset`, preset: `high` }, [tiers])).toEqual([{ provider: `claude`, model: `claude-opus-5-6`, effort: `medium` }]);
        // Kimi's seat is Flash at each preset's own effort, following the Flash line rather than pinned to one release.
        expect(presetPins(`low`, [{ ...KIMI, efforts: { "kimi-k3.2-flash": [`low`, `high`, `max`] } }])).toEqual([
            { provider: `kimi`, model: `kimi-k3.2-flash`, latest: true, effort: `low` },
        ]);
        expect(presetPins(`medium`, [KIMI])).toEqual([{ provider: `kimi`, model: `kimi-k3.2-flash`, latest: true }]);
        expect(presetPins(`high`, [KIMI])).toEqual([{ provider: `kimi`, model: `kimi-k3.2-flash`, latest: true }]);
    });

    test(`Grok runs at xhigh on Medium, after SWE-2 Flash, and at low on Low, before Luna`, () => {
        const grok = { ...GROK, efforts: { "grok-4.7": [`low`, `medium`, `high`, `xhigh`] } };
        const medium = presetPins(`medium`, [GEMINI, DEVIN, grok, CODEX]);
        const low = presetPins(`low`, [DEVIN, GEMINI, grok, CODEX]);
        expect(medium.map((pin) => `${pin.model}:${pin.effort ?? ``}`)).toEqual([`gemini-helium:`, `swe-2-flash-medium:`, `grok-4.7:xhigh`, `gpt-6.1-terra:`]);
        expect(low.map((pin) => `${pin.model}:${pin.effort ?? ``}`)).toEqual([`swe-2-flash-medium:`, `gemini-3.1-flash-lite:`, `grok-4.7:low`, `gpt-6-luna:`]);
    });
});

describe(`which setup a job runs on`, () => {
    const job = `commit-message`;
    test.each<[string, Parameters<typeof rolePins>[0], readonly ModelPin[]]>([
        [`one nobody placed in a saved map, on nothing`, { modelSetups: [], roleSetups: {} }, []],
        [`in a sandbox that never placed any, its suggestion`, { modelSetups: [] }, [{ provider: `claude`, model: `claude-haiku-5-5` }]],
        [`a preset nobody edited, what is connected`, { modelSetups: [], roleSetups: { [job]: `high` } }, [{ provider: `claude`, model: `claude-opus-5-6` }]],
        [`one only renamed, the same`, { modelSetups: [{ id: `high`, name: `Best` }], roleSetups: { [job]: `high` } }, [{ provider: `claude`, model: `claude-opus-5-6` }]],
        [`a written preset, as written`, { modelSetups: [{ id: `low`, pins: [opus, haiku] }], roleSetups: { [job]: `low` } }, [opus, haiku]],
        [
            `an entry on the latest of its line, the newest listed`,
            { modelSetups: [{ id: `setup-1`, pins: [{ ...opus, latest: true }, opus] }], roleSetups: { [job]: `setup-1` } },
            [{ ...opus, model: `claude-opus-5-6` }, opus],
        ],
        [`a setup that is gone, on nothing`, { modelSetups: [], roleSetups: { [job]: `setup-9` } }, []],
        [`one of the owner's with no models, on nothing`, { modelSetups: [{ id: `setup-1`, name: `Later` }], roleSetups: { [job]: `setup-1` } }, []],
    ])(`%s`, (_name, settings, pins) => {
        expect(rolePins(settings, job, [CLAUDE])).toEqual(pins);
    });

    // The daemon reads a job switched off before anything is connected.
    test(`a ladder is empty only where no account could ever fill it`, () => {
        expect(ladderIsEmpty(roleLadder({ modelSetups: [], roleSetups: {} }, job))).toBe(true);
        expect(ladderIsEmpty(roleLadder({ modelSetups: [], roleSetups: { [job]: `low` } }, job))).toBe(false);
    });

    // What the daemon asks before it starts an extension's job unasked (its extensions/problems/unasked-rule.ts).
    test(`the served jobs say which setup each is on now, and nothing for one on none`, () => {
        const served = coreModelRoleEntries().filter((role) => role.id === job || role.id === `loop-iteration`);
        const on = (roleSetups?: Record<string, string>) => withPlacements({ modelSetups: [], roleSetups }, served).map((role) => (`on` in role ? role.on : `none`));
        expect([on(), on({ [job]: `medium` }), on({ [job]: `setup-9` })]).toEqual([
            [`low`, `high`],
            [`medium`, `none`],
            [`none`, `none`],
        ]);
    });
});

test(`per-job lists become setups every job runs exactly as before on`, () => {
    const lists = { "commit-message": [haiku], "session-title": [haiku], "pipeline-fix": [opus], "safety-judge": [] };
    const settings = setupsFromRoleLists(lists);
    for (const [role, pins] of Object.entries(lists)) {
        expect(rolePins(settings, role, [CLAUDE, CODEX]), role).toEqual(pins);
    }
    // One that never had a list, or had an empty one, ran on nothing and is on none.
    expect([roleSetupId(settings, `loop-iteration`), roleSetupId(settings, `safety-judge`)]).toEqual([undefined, undefined]);
});

describe(`a list of models written elsewhere, moved onto a setup`, () => {
    test(`goes onto the stored setup holding exactly that list, else a new one at the lowest free number`, () => {
        const reordered = { effort: `high`, model: `claude-opus-5-5`, provider: `claude` } as ModelPin;
        const modelSetups = [{ id: `setup-1`, name: `Mine`, pins: [haiku] }, { id: `high`, pins: [reordered] }];
        expect(setupForPins({ modelSetups }, [opus], `x-studio`)).toEqual({ id: `high`, modelSetups });
        expect(setupForPins({ modelSetups }, [{ ...opus, effort: `low` }], `x-grow`)).toEqual({
            id: `setup-2`,
            modelSetups: [...modelSetups, { id: `setup-2`, name: `x-grow`, pins: [{ ...opus, effort: `low` }] }],
        });
    });

    test(`finds no room once the settings hold as many setups as they may`, () => {
        const modelSetups = Array.from({ length: MODEL_SETUPS_MAX }, (_, n) => ({ id: `setup-${n + 1}`, name: `S${n}`, pins: [haiku] }));
        expect(setupForPins({ modelSetups }, [opus], `full`)).toBeUndefined();
        expect(setupForPins({ modelSetups }, [haiku], `full`)?.id).toBe(`setup-1`);
    });
});

// A saved map is kept as written, a job left out of it running on nothing: so the first placement writes every job down
// where it ran, or the rest go silently off.
describe(`placing jobs`, () => {
    const known = [
        { id: `commit-message`, setup: `low` as const },
        { id: `pipeline-fix`, setup: `high` as const },
        { id: `pipeline-repair`, setup: `high` as const },
    ];
    const SUGGESTED = { "commit-message": `low`, "pipeline-fix": `high`, "pipeline-repair": `high` };

    test(`moves only the jobs named, taking one off where it names no setup`, () => {
        expect(withJobsPlaced({}, known, [`automation-x-grow`], () => `setup-1`)).toEqual({ ...SUGGESTED, "automation-x-grow": `setup-1` });
        const settings = { roleSetups: { "commit-message": `low`, "pipeline-fix": `medium` } };
        expect(placedJobs(settings, known)).toEqual(settings.roleSetups);
        expect(withJobsPlaced(settings, known, [`pipeline-fix`], () => undefined)).toEqual({ "commit-message": `low` });
    });

    test(`forgets a job whose owner is gone, and has nothing to write for one never placed`, () => {
        const settings = { roleSetups: { "role-x-grow": `high`, "commit-message": `low` } };
        expect(withoutJob(settings, `role-x-grow`)).toEqual({ "commit-message": `low` });
        expect([withoutJob(settings, `role-x-studio`), withoutJob({}, `role-x-grow`)]).toEqual([undefined, undefined]);
    });

    // What an extension may do with a job of its own (POST /settings/model-roles/own): main's CI repair, split from
    // `pipeline-fix`, carried onto the rung its work ran on, or off for an owner who had switched repairs off.
    const FIX = `pipeline-fix`;
    test.each<[string, Record<string, string> | undefined, string | undefined, Record<string, string> | undefined]>([
        [`beside a placed job, where that one is`, { [FIX]: `setup-2` }, FIX, { [FIX]: `setup-2`, "pipeline-repair": `setup-2` }],
        [`beside one on none, on none too`, { "commit-message": `low`, "pipeline-repair": `medium` }, FIX, { "commit-message": `low` }],
        [`already there, nothing to write`, { [FIX]: `high`, "pipeline-repair": `high` }, FIX, undefined],
        [`beside in a sandbox that never placed any, nothing to write`, undefined, FIX, undefined],
        [`off, every other job staying where it ran`, undefined, undefined, { "commit-message": `low`, [FIX]: `high` }],
        [`off a saved map`, { [FIX]: `high`, "pipeline-repair": `high` }, undefined, { [FIX]: `high` }],
        [`already off, nothing to write`, { [FIX]: `high` }, undefined, undefined],
    ])(`an extension arranging its own job: %s`, (_name, roleSetups, beside, next) => {
        expect(withOwnJobPlaced({ roleSetups }, known, `pipeline-repair`, beside)).toEqual(next);
    });
});
