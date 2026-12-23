import type { ModelPin } from "../schemas/agent.js";
import { type ModelSource, readyChain } from "./model-pins.js";
import { endpointProvider } from "./agent-catalog.js";
import type { ModelRole } from "./model-roles.js";
import {
    ladderIsEmpty,
    ladderPins,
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
    withoutJob,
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

// Five sign-ins as a well-connected sandbox has them, the ids those on the owner's own rungs on 2026-12-21 and a neighbour or
// two each: what the suggested lists were drawn up on.
const LIVE = {
    claude: { provider: `claude`, ready: true, models: [`claude-sonnet-5-6`, `claude-opus-5-6`, `claude-fable-5-2`, `claude-haiku-5-5`, `claude-opus-5-5`] },
    codex: { provider: `codex`, ready: true, models: [`gpt-6.3-astra`, `gpt-6.3-sol`, `gpt-6.1-terra`, `gpt-6-luna`] },
    kimi: { provider: `kimi`, ready: true, models: [`kimi-k3.1-pro`, `kimi-k3`, `kimi-k2.6`] },
    gemini: { provider: `gemini`, ready: true, models: [`gemini-4-neon-xhigh`, `gemini-helium`, `gemini-3.8-flash`, `gemini-3.1-flash-lite`] },
    devin: { provider: `devin`, ready: true, models: [`swe-2-flash-medium`, `swe-1-6-slow`] },
} as const satisfies Record<string, ModelSource>;
const EVERYTHING = Object.values(LIVE);

const suggested = (preset: `low` | `medium` | `high`, sources: readonly ModelSource[]): string[] => presetPins(preset, sources).map((pin) => pin.model);

describe(`a preset worked out from what is connected`, () => {
    test(`spends free sign-ins first on the cheap rungs, and the strongest subscriptions first on High`, () => {
        expect(suggested(`low`, EVERYTHING)).toEqual([`swe-1-6-slow`, `gemini-3.1-flash-lite`, `gpt-6-luna`, `claude-haiku-5-5`, `kimi-k2.6`]);
        expect(suggested(`medium`, EVERYTHING)).toEqual([`gemini-helium`, `swe-2-flash-medium`, `gpt-6.1-terra`, `claude-sonnet-5-6`, `kimi-k3.1-pro`]);
        expect(suggested(`high`, EVERYTHING)).toEqual([`claude-opus-5-6`, `gpt-6.3-astra`, `kimi-k3.1-pro`, `gemini-4-neon-xhigh`]);
    });

    test(`falls to a provider's newest model on the rung where its suggested line is not listed`, () => {
        expect(suggested(`high`, [CLAUDE, CODEX, GEMINI])).toEqual([`claude-opus-5`, `gpt-5.6-sol`, `gemini-3-pro`]);
        expect(suggested(`medium`, [CLAUDE, CODEX, GEMINI])).toEqual([`gemini-3-flash`, `gpt-5.6-terra`, `claude-sonnet-5`]);
        expect(suggested(`low`, [CLAUDE, CODEX, GEMINI])).toEqual([`gemini-3-flash-lite`, `gpt-5.6-luna`, `claude-haiku-4-5-20251001`]);
    });

    test(`keeps every entry on the latest of its line, at an effort the model publishes`, () => {
        const tiers = { ...LIVE.claude, efforts: { "claude-opus-5-6": [`low`, `medium`, `high`], "claude-sonnet-5-6": [`low`, `medium`] } };
        expect(presetPins(`high`, [tiers])).toEqual([{ provider: `claude`, model: `claude-opus-5-6`, latest: true, effort: `medium` }]);
        // Held to what it offers, and nothing said where it publishes no tiers.
        expect(presetPins(`medium`, [tiers])).toEqual([{ provider: `claude`, model: `claude-sonnet-5-6`, latest: true, effort: `medium` }]);
        expect(presetPins(`low`, [tiers])).toEqual([{ provider: `claude`, model: `claude-haiku-5-5`, latest: true }]);
        // A run takes the model alone.
        expect(ladderPins({ kind: `preset`, preset: `high` }, [tiers])).toEqual([{ provider: `claude`, model: `claude-opus-5-6`, effort: `medium` }]);
    });

    test(`runs the free models of Medium at the most effort they offer, and Kimi's strongest at the least`, () => {
        const sources: ModelSource[] = [
            { ...LIVE.gemini, efforts: { "gemini-helium": [`minimal`, `low`, `medium`, `high`, `xhigh`] } },
            // Devin publishes no tiers: the level is the one in the id.
            LIVE.devin,
            { ...LIVE.kimi, efforts: { "kimi-k3.1-pro": [`low`, `high`, `max`] } },
        ];
        expect(presetPins(`medium`, sources)).toEqual([
            { provider: `gemini`, model: `gemini-helium`, latest: true, effort: `xhigh` },
            { provider: `devin`, model: `swe-2-flash-medium`, latest: true },
            { provider: `kimi`, model: `kimi-k3.1-pro`, latest: true, effort: `low` },
        ]);
    });

    test(`keeps Kimi K2.6 on Low as that release, and falls to the newest plain Kimi once it is not listed`, () => {
        expect(presetPins(`low`, [LIVE.kimi])).toEqual([{ provider: `kimi`, model: `kimi-k2.6` }]);
        expect(presetPins(`low`, [{ ...LIVE.kimi, models: [`kimi-k3.1-pro`, `kimi-k3`] }])).toEqual([{ provider: `kimi`, model: `kimi-k3`, latest: true }]);
    });

    test(`leaves out a provider that is not connected, a local endpoint, and anything past five`, () => {
        const local: ModelSource = { provider: endpointProvider(`ollama`), ready: true, models: [`qwen-coder`] };
        const grok: ModelSource = { provider: `grok`, ready: true, models: [`grok-5-heavy`] };
        const zai: ModelSource = { provider: `zai`, ready: true, models: [`glm-5`] };
        expect(presetPins(`high`, [{ ...CLAUDE, ready: false }, local, grok, CODEX, GEMINI]).map((pin) => pin.provider)).toEqual([`codex`, `gemini`]);
        expect(suggested(`medium`, [...EVERYTHING, grok, zai])).toEqual(suggested(`medium`, EVERYTHING));
    });

    test(`takes a provider's own model over one it serves from another maker`, () => {
        const google: ModelSource = { provider: `gemini`, ready: true, models: [`claude-opus-4-6-thinking`, `gemini-3-pro`, `gemini-3-flash`] };
        expect(suggested(`high`, [google])[0]).toBe(`gemini-3-pro`);
        // With none of its own on the rung, the borrowed one still serves.
        expect(suggested(`high`, [{ ...google, models: [`claude-opus-4-6-thinking`, `gemini-3-flash`, `gemini-3-flash-lite`] }])[0]).toBe(`claude-opus-4-6-thinking`);
    });

    test(`with free sign-ins alone, High steps down to the everyday models`, () => {
        expect(suggested(`high`, [LIVE.gemini, LIVE.devin])).toEqual([`gemini-4-neon-xhigh`, `gemini-helium`, `swe-2-flash-medium`]);
        // One subscription is enough for High to stay what it says.
        expect(suggested(`high`, [LIVE.gemini, LIVE.devin, LIVE.claude])).toEqual([`claude-opus-5-6`, `gemini-4-neon-xhigh`]);
    });

    test(`never puts a slow model on High or Medium, nor on Low beside a quicker one`, () => {
        expect(suggested(`high`, [LIVE.devin])).toEqual([`swe-2-flash-medium`]);
        expect(suggested(`medium`, [LIVE.devin])).toEqual([`swe-2-flash-medium`]);
        expect(suggested(`low`, [{ ...LIVE.devin, models: [`swe-1-6-slow`, `swe-1-6-fast-slow`, `swe-1-6-fast`] }, CLAUDE])).toEqual([`swe-1-6-fast`, `claude-haiku-4-5-20251001`]);
    });

    test(`leaves Low empty rather than climb to a frontier model, which Medium still does`, () => {
        const opus: ModelSource = { provider: `claude`, ready: true, models: [`claude-opus-5-6`] };
        expect(presetPins(`low`, [opus])).toEqual([]);
        expect(suggested(`medium`, [opus])).toEqual([`claude-opus-5-6`]);
    });

    test(`takes the nearest rung when nothing connected has a model on its own`, () => {
        const zai: ModelSource = { provider: `zai`, ready: true, models: [`glm-5`, `glm-4.6`] };
        expect([suggested(`low`, [zai]), suggested(`medium`, [zai]), suggested(`high`, [zai])]).toEqual([[`glm-5`], [`glm-5`], [`glm-5`]]);
    });

    // 2026-12-21: with no tier word in their ids, Grok 4.7, GLM-5.4 and Muse were suggested for High beside Opus, on
    // benchmark scores below GPT-6.1 Terra's.
    describe(`Grok, Meta and Z.ai`, () => {
        const grok: ModelSource = { provider: `grok`, ready: true, models: [`grok-4.20-multi-agent-0309`, `grok-4.7`, `grok-4.6`] };
        const meta: ModelSource = { provider: `meta`, ready: true, models: [`muse-spark-1.3`, `muse-wonder-1.0`, `muse-ember-1.1`] };
        const zai: ModelSource = { provider: `zai`, ready: true, models: [`glm-5.4`, `glm-5.3`, `glm-5.3-flash`] };
        const behind = [grok, zai, meta];

        test(`stay off High beside a frontier subscription, and close Medium`, () => {
            expect(suggested(`high`, [...behind, LIVE.claude])).toEqual([`claude-opus-5-6`]);
            expect(suggested(`medium`, [...behind, LIVE.claude])).toEqual([`claude-sonnet-5-6`, `muse-wonder-1.0`, `glm-5.4`, `grok-4.7`]);
        });

        test(`are suggested on Low by their cheap lines, which Grok has none of`, () => {
            expect(suggested(`low`, [...behind, LIVE.claude])).toEqual([`muse-ember-1.1`, `claude-haiku-5-5`, `glm-5.3-flash`]);
        });

        test(`still serve every rung where they are all there is`, () => {
            expect(suggested(`high`, behind)).toEqual([`muse-wonder-1.0`, `glm-5.4`, `grok-4.7`]);
            expect([suggested(`low`, [grok]), suggested(`medium`, [grok]), suggested(`high`, [grok])]).toEqual([[`grok-4.7`], [`grok-4.7`], [`grok-4.7`]]);
        });
    });

    test(`is empty while nothing is connected`, () => {
        expect(presetPins(`low`, [])).toEqual([]);
        expect(presetPins(`high`, [])).toEqual([]);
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

    test(`an entry on the latest of its line runs the newest one listed, and one that is not stays where it was put`, () => {
        const settings = { modelSetups: [{ id: `high`, pins: [{ ...opus, latest: true }, opus] }], roleSetups: { "pipeline-fix": `high` } };
        expect(rolePins(settings, `pipeline-fix`, [LIVE.claude])).toEqual([{ ...opus, model: `claude-opus-5-6` }, opus]);
        // Its provider's list unread, it runs the model it was stored with.
        expect(rolePins(settings, `pipeline-fix`, [])).toEqual([opus, opus]);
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
    // What the daemon asks before it starts an extension's job unasked (its extensions/problems/unasked-rule.ts).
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

    test(`forgets a job whose owner is gone, and has nothing to write for one never placed`, () => {
        const settings = { roleSetups: { "role-x-grow": `high`, "commit-message": `low` } };
        expect(withoutJob(settings, `role-x-grow`)).toEqual({ "commit-message": `low` });
        expect(withoutJob(settings, `role-x-studio`)).toBeUndefined();
        expect(withoutJob({}, `role-x-grow`)).toBeUndefined();
    });
});
