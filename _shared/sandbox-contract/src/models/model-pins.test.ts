import { accountGone, followLatest, followsLatest, jobPins, type ModelSource, nearestEffort, openingRung, parsePinned, pinKinds, readyChain, rungAccounts, rungModel, withLatest } from "./model-pins.js";
import type { FleetCapacity } from "./plan-pools.js";
import type { ModelPin } from "../schemas/agent.js";

// Which models a job spends, and in what order: the owner's own list decides and nothing is derived for an empty one.

const pin = (key: string): ModelPin => {
    const at = key.indexOf(`:`);
    return { provider: key.slice(0, at), model: key.slice(at + 1) };
};

const CLAUDE: ModelSource = { provider: `claude`, ready: true, models: [`claude-opus-5`, `claude-sonnet-5`, `claude-haiku-4-5-20251001`] };
const GOOGLE: ModelSource = { provider: `gemini`, ready: true, models: [`gemini-3-flash`, `gemini-3-pro`] };
const CODEX: ModelSource = { provider: `codex`, ready: true, models: [`gpt-5.4-mini`, `gpt-5.6`] };

test("a malformed key is refused rather than half read, and a model id keeps its own colons", () => {
    for (const key of [`claude`, `claude:`, `:claude-haiku-4-5`, ` `]) {
        expect(parsePinned(key)).toBeUndefined();
    }
    expect(parsePinned(`endpoint/ollama:qwen3:32b`)).toEqual({ provider: `endpoint/ollama`, model: `qwen3:32b` });
});

test("a chain is the written list in its order, less the providers not signed in, and nothing is reached for beyond it", () => {
    const [codex, gemini] = [pin(`codex:gpt-5.6`), pin(`gemini:gemini-3-flash`)];
    // An id no catalog lists yet, with run settings: the picker's custom-id escape hatch must run exactly what it names.
    const custom: ModelPin = { provider: `claude`, model: `claude-haiku-9`, effort: `max`, thinking: true, harness: `claude-code` };
    expect(readyChain([CLAUDE, GOOGLE, CODEX], [codex, gemini, custom])).toEqual([codex, gemini, custom]);
    expect(readyChain([CLAUDE, { ...GOOGLE, ready: false }, CODEX], [codex, gemini, custom, custom])).toEqual([codex, custom]);
    expect(readyChain([GOOGLE], [codex])).toEqual([]);
    expect(readyChain([CLAUDE, GOOGLE], [])).toEqual([]);
});

// The rung a chain opens on, read by the daemon's run roles and the editor's job button alike.
test("a chain opens on the first rung no account is spent on, and on its head when every rung is stepped over", () => {
    const chain = [`codex:gpt-6.1-sol`, `claude:claude-opus-5`, `kimi:kimi-k3`].map(pin);
    const spentOn = (...providers: string[]) => (rung: ModelPin): FleetCapacity =>
        providers.includes(rung.provider) ? { kind: `spent`, accounts: 1 } : { kind: `serving`, serving: 1, accounts: 1 };
    expect(openingRung(chain, spentOn())).toBe(chain[0]);
    expect(openingRung(chain, spentOn(`codex`, `claude`))).toBe(chain[2]);
    expect(openingRung(chain, () => undefined)).toBe(chain[0]);
    expect(openingRung(chain, spentOn(), (rung) => rung.provider === `codex`)).toBe(chain[1]);
    expect(openingRung(chain, spentOn(`codex`, `claude`, `kimi`))).toBe(chain[0]);
    expect(openingRung([], spentOn())).toBeUndefined();
    // An agent with no model id asks about its provider's accounts as a whole.
    expect(rungModel({ provider: `cursor`, model: `` })).toBeUndefined();
});

// An entry may name the account that pays (ModelPinSchema `account`).
describe("an entry naming its account", () => {
    const work: ModelPin = { provider: `claude`, model: `claude-opus-5`, account: `work` };
    const anyOpus: ModelPin = { provider: `claude`, model: `claude-opus-5` };
    const codex = pin(`codex:gpt-5.6`);
    const connected = (...accounts: string[]): ModelSource => ({ ...CLAUDE, accounts });

    test("is a rung of its own beside the same model on any account, stepped over once that account is gone", () => {
        expect(readyChain([connected(`work`, `home`)], [work, anyOpus, { ...work, effort: `max` }])).toEqual([work, anyOpus]);
        expect(readyChain([connected(`home`), CODEX], [work, codex])).toEqual([codex]);
        expect([accountGone([connected(`home`)], work), accountGone([connected(`work`)], work)]).toEqual([true, false]);
    });

    test("judges no account where the accounts were not read, or where it names an empty one", () => {
        expect(readyChain([CLAUDE], [work])).toEqual([work]);
        // Which only a hand-edited file holds.
        expect(readyChain([connected()], [{ ...anyOpus, account: `` }])).toHaveLength(1);
    });

    test("is judged spent on its own account alone", () => {
        expect(rungAccounts(anyOpus)).toBeUndefined();
        expect([`work`, `home`].filter((account) => rungAccounts(work)?.(account))).toEqual([`work`]);
    });
});

// An entry may stay on the newest version of its model (ModelPinSchema `latest`), so a release moves the list and not
// its owner.
describe("an entry on the latest of its line", () => {
    const { latest, ...stored } = { provider: `claude`, model: `claude-opus-4-8`, latest: true, account: `work`, effort: `xhigh`, thinking: true } as const;
    const opus: ModelPin = { ...stored, latest };

    test("runs the newest one its provider lists with everything else it names, and goes on following on the page", () => {
        expect(followLatest([opus], [CLAUDE])).toEqual([{ ...stored, model: `claude-opus-5` }]);
        expect(withLatest([opus], [CLAUDE])).toEqual([{ ...opus, model: `claude-opus-5` }]);
    });

    test("carries its effort to the nearest the newer model offers", () => {
        const tiers = (...offered: string[]): ModelSource => ({ ...CLAUDE, efforts: { "claude-opus-5": offered } });
        expect(followLatest([opus], [tiers(`low`, `medium`, `high`)])[0]?.effort).toBe(`high`);
        expect(followLatest([opus], [tiers(`max`)])[0]?.effort).toBe(`max`);
        expect(nearestEffort(`medium`, [`high`, `low`])).toBe(`low`);
    });

    test("runs as stored where its provider lists nothing of the line or was not read, as an entry not following does", () => {
        expect(followLatest([opus], [])).toEqual([stored]);
        expect(followLatest([opus], [{ ...CLAUDE, models: [] }])).toEqual([stored]);
        expect(followLatest([stored], [CLAUDE])).toEqual([stored]);
        expect([followsLatest([stored]), followsLatest([stored, opus])]).toEqual([false, true]);
    });
});

// A setup is shared by jobs that take different kinds of model, so each job reads its own out of it.
describe(`a job and the kinds of model it takes`, () => {
    const LOCAL: ModelSource = { provider: `endpoint/quick`, ready: true, installed: true, models: [], produces: { "/models/d1.gguf": [`decisions`] } };
    const HOSTED: ModelSource = { provider: `endpoint/router`, ready: true, models: [`gpt-6-luna`], produces: { "openai/gpt-6-luna-decisions": [`decisions`] } };
    const HAIKU = pin(`claude:claude-haiku-4-5-20251001`);
    const INSTALLED: ModelPin = { provider: `endpoint/quick`, model: `/models/d1.gguf` };
    const DECIDES: ModelPin = { provider: `endpoint/router`, model: `openai/gpt-6-luna-decisions` };

    test.each([
        [`one that takes decisions asks this sandbox's own decision model first`, `subagent-sizing`, [HAIKU], LOCAL, [INSTALLED, HAIKU]],
        [`and with nothing else connected`, `subagent-sizing`, [], LOCAL, [INSTALLED]],
        // A hosted one is somebody's bill, so it is asked only where the owner put it.
        [`never a hosted one nobody placed`, `subagent-sizing`, [HAIKU], HOSTED, [HAIKU]],
        [`a hosted one where it was placed`, `subagent-sizing`, [HAIKU, DECIDES], HOSTED, [HAIKU, DECIDES]],
        [`a setup that places it keeps its own order`, `subagent-sizing`, [HAIKU, INSTALLED], LOCAL, [HAIKU, INSTALLED]],
        [`every other job steps over it`, `commit-message`, [INSTALLED, HAIKU], LOCAL, [HAIKU]],
        // It rules on words written to mislead it, where a decision model was right 10 times in 16 (2026-12-22).
        [`the safety judge takes none`, `safety-judge`, [HAIKU], LOCAL, [HAIKU]],
    ])(`%s`, (_name, job, pins, source, runs) => {
        expect(jobPins(job, pins, [CLAUDE, source])).toEqual(runs);
    });

    test(`an entry gives back what its server says, text where nothing does, and pictures where its loop draws`, () => {
        expect(pinKinds([CLAUDE, LOCAL], INSTALLED)).toEqual([`decisions`]);
        expect(pinKinds([CLAUDE], HAIKU)).toEqual([`text`]);
        expect(pinKinds([CODEX], pin(`codex:gpt-5.6`))).toEqual([`text`, `image`]);
        // Codex's models under another loop have no picture tool, nor has another provider's model on Codex's.
        expect(pinKinds([CODEX], { ...pin(`codex:gpt-5.6`), harness: `claude-code` })).toEqual([`text`]);
        expect(pinKinds([], { ...pin(`kimi:kimi-k3`), harness: `codex` })).toEqual([`text`]);
    });
});

describe(`a job that stays on this machine`, () => {
    const here = { provider: `endpoint/d1`, ready: true, models: [], installed: true, produces: { "d1-2B": [`decisions`] } } as const;
    const away = { provider: `endpoint/router`, ready: true, models: [], produces: { "gpt-decide": [`decisions`] } } as const;
    const text = { provider: `claude`, ready: true, models: [`haiku`] } as const;
    const elsewhere = { provider: `endpoint/router`, model: `gpt-decide` } as const;

    it(`runs on the sandbox's own decision model, whatever its setup names first`, () => {
        expect(jobPins(`file-downloads`, [elsewhere, { provider: `claude`, model: `haiku` }], [here, away, text])).toEqual([{ provider: `endpoint/d1`, model: `d1-2B` }]);
    });

    it(`has nothing to run on where the sandbox serves none`, () => {
        expect(jobPins(`file-downloads`, [elsewhere, { provider: `claude`, model: `haiku` }], [away, text])).toEqual([]);
    });
});
