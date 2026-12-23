import { accountGone, followLatest, followsLatest, jobPins, type ModelSource, modelPinKey, nearestEffort, openingRung, parsePinned, pinKinds, readyChain, rungAccounts, rungModel, withLatest } from "./model-pins.js";
import type { FleetCapacity } from "./plan-pools.js";
import type { ModelPin } from "../schemas/agent.js";

// Which models a job spends, and in what order: the owner's own list decides, nothing is derived for an empty one, and
// there is a fallback rung whenever one is written.

// A pin as settings rows store one; tests focus on order, so most entries carry just provider:model.
const pin = (key: string): ModelPin => {
    const at = key.indexOf(`:`);
    return { provider: key.slice(0, at), model: key.slice(at + 1) };
};

// Catalogs as providers publish them; the resolver never reads them, so a wrong fixture would hide it.
const CLAUDE: ModelSource = { provider: `claude`, ready: true, models: [`claude-opus-5`, `claude-sonnet-5`, `claude-haiku-4-5-20251001`] };
const GOOGLE: ModelSource = { provider: `gemini`, ready: true, models: [`gemini-3-flash`, `gemini-3-flash-lite`, `gemini-3-pro`] };
const CODEX: ModelSource = { provider: `codex`, ready: true, models: [`gpt-5.4-mini`, `gpt-5.6`] };
const KIMI: ModelSource = { provider: `kimi`, ready: true, models: [`kimi-k2.6`, `kimi-k2.7-code`, `kimi-k3`] };

const offline = (source: ModelSource): ModelSource => ({ ...source, ready: false });

// The model that answers when nothing goes wrong: the head of the chain, what every surface reads.
const head = (sources: readonly ModelSource[], pinned: readonly string[]): ModelPin | undefined => readyChain(sources, pinned.map(pin))[0];

test("honours a pinned model verbatim, including an id no catalog lists yet", () => {
    expect(head([CLAUDE, GOOGLE], [`claude:claude-opus-5`])).toEqual({ provider: `claude`, model: `claude-opus-5` });
    // The picker's custom-id escape hatch reaches here too: a lagging catalog still must run the exact id named.
    expect(head([CLAUDE], [`claude:claude-haiku-9`])).toEqual({ provider: `claude`, model: `claude-haiku-9` });
});

test("refuses a malformed key rather than reading half a pin out of it", () => {
    for (const key of [`claude`, `claude:`, `:claude-haiku-4-5`, ` `]) {
        expect(parsePinned(key)).toBeUndefined();
    }
    expect(parsePinned(`claude:claude-haiku-4-5`)).toEqual({ provider: `claude`, model: `claude-haiku-4-5` });
});

test("resolves an unset job to nothing, however many accounts are connected", () => {
    expect(readyChain([CLAUDE, GOOGLE, KIMI], [])).toEqual([]);
    expect(head([CLAUDE, GOOGLE], [])).toBeUndefined();
});

test("carries an entry's run settings through untouched", () => {
    const configured: ModelPin = { provider: `claude`, model: `claude-opus-5`, effort: `max`, thinking: true, harness: `claude-code` };

    expect(readyChain([CLAUDE], [configured])).toEqual([configured]);
});

test("reports nothing when the accounts a job named have all gone", () => {
    expect(head([offline(CLAUDE), GOOGLE], [`claude:claude-haiku-4-5-20251001`])).toBeUndefined();
    expect(head([], [`claude:claude-haiku-4-5`])).toBeUndefined();
});

test("keeps the pinned models in the order they were written", () => {
    expect(readyChain([CLAUDE, GOOGLE, CODEX], [`codex:gpt-5.6`, `gemini:gemini-3-flash`, `claude:claude-haiku-4-5-20251001`].map(pin))).toEqual([
        { provider: `codex`, model: `gpt-5.6` },
        { provider: `gemini`, model: `gemini-3-flash` },
        { provider: `claude`, model: `claude-haiku-4-5-20251001` },
    ]);
});

test("drops a pin whose provider went away and keeps the rest of the order intact", () => {
    expect(readyChain([CLAUDE, offline(GOOGLE), CODEX], [`codex:gpt-5.6`, `gemini:gemini-3-flash`, `claude:claude-haiku-4-5`].map(pin))).toEqual([
        { provider: `codex`, model: `gpt-5.6` },
        { provider: `claude`, model: `claude-haiku-4-5` },
    ]);
});

test("stops at the end of a pinned list rather than reaching for an account the user left out", () => {
    expect(readyChain([CLAUDE, GOOGLE, KIMI], [`claude:claude-haiku-4-5`].map(pin))).toEqual([{ provider: `claude`, model: `claude-haiku-4-5` }]);
});

test("names each model once, however many times the list repeats it", () => {
    // A duplicate pin is a real state (hand-edited lists, one entry reused across jobs), not a bug to collapse.
    expect(readyChain([CLAUDE], [`claude:claude-haiku-4-5`, `claude:claude-haiku-4-5`].map(pin))).toEqual([
        { provider: `claude`, model: `claude-haiku-4-5` },
    ]);
});

// A configured endpoint is a provider like any other here: its picker options come from the same catalog.
const OLLAMA: ModelSource = { provider: `endpoint/ollama`, ready: true, models: [`qwen3-coder`, `gemma3-27b`] };

test("honours a pin on a configured endpoint: the whole id, not the half before its slash", () => {
    expect(head([CLAUDE, OLLAMA], [`endpoint/ollama:qwen3-coder`])).toEqual({ provider: `endpoint/ollama`, model: `qwen3-coder` });
    // parsePinned splits on the first colon; an id with its own colon needs the slash form or parsing breaks.
    expect(modelPinKey({ provider: `endpoint/ollama`, model: `qwen3-coder` })).toBe(`endpoint/ollama:qwen3-coder`);
});

// The rung a chain opens on, read by the daemon's run roles and the editor's job button alike.
describe("openingRung", () => {
    const chain = [`codex:gpt-6.1-sol`, `claude:claude-opus-5`, `kimi:kimi-k3`].map(pin);
    const spent: FleetCapacity = { kind: `spent`, accounts: 1, reopensAt: 5_000, pool: undefined };
    const serving: FleetCapacity = { kind: `serving`, serving: 1, accounts: 1 };
    const capacities = (spentOn: readonly string[]) => (rung: ModelPin): FleetCapacity | undefined => (spentOn.includes(rung.provider) ? spent : serving);

    test("opens on the first rung no account is spent on, stepping over a spent head", () => {
        expect(openingRung(chain, capacities([]))).toBe(chain[0]);
        expect(openingRung(chain, capacities([`codex`]))).toBe(chain[1]);
        expect(openingRung(chain, capacities([`codex`, `claude`]))).toBe(chain[2]);
    });

    test("an unread capacity steps nothing over, and the caller's own reason does", () => {
        expect(openingRung(chain, () => undefined)).toBe(chain[0]);
        expect(openingRung(chain, capacities([]), (rung) => rung.provider === `codex`)).toBe(chain[1]);
    });

    test("opens on the head when every rung is stepped over, and on nothing for an empty chain", () => {
        expect(openingRung(chain, capacities([`codex`, `claude`, `kimi`]))).toBe(chain[0]);
        expect(openingRung([], capacities([]))).toBeUndefined();
    });

    test("an agent with no model id asks about its provider's accounts as a whole", () => {
        expect(rungModel({ provider: `cursor`, model: `` })).toBeUndefined();
        expect(rungModel({ provider: `codex`, model: `gpt-6.1-sol` })).toEqual({ id: `gpt-6.1-sol` });
    });
});

// An entry may name the account that pays (ModelPinSchema `account`): the ladder runs on it while it is connected and
// can serve, and steps over it to the next entry when it is gone or spent, the way a whole provider gone is.
describe("an entry naming its account", () => {
    const work: ModelPin = { provider: `claude`, model: `claude-opus-5`, account: `work` };
    const anyOpus: ModelPin = { provider: `claude`, model: `claude-opus-5` };
    const codex: ModelPin = { provider: `codex`, model: `gpt-5.6` };
    const connected = (...accounts: string[]): ModelSource => ({ ...CLAUDE, accounts });

    test("keeps its account on the rung, and is a rung of its own beside the same model on any account", () => {
        expect(readyChain([connected(`work`, `home`)], [work, anyOpus])).toEqual([work, anyOpus]);
        expect(readyChain([connected(`work`)], [work, { ...work, effort: `max` }])).toEqual([work]);
    });

    test("steps over an account no longer connected, to the next entry", () => {
        expect(readyChain([connected(`home`), CODEX], [work, codex])).toEqual([codex]);
        expect(accountGone([connected(`home`)], work)).toBe(true);
        expect(accountGone([connected(`work`)], work)).toBe(false);
    });

    test("judges no account where the accounts were not read, and an entry naming none by its provider alone", () => {
        expect(readyChain([CLAUDE], [work])).toEqual([work]);
        expect(readyChain([connected()], [anyOpus])).toEqual([anyOpus]);
        // An empty id, which only a hand-edited file holds, names no account.
        expect(readyChain([connected()], [{ ...anyOpus, account: `` }])).toEqual([{ ...anyOpus, account: `` }]);
    });

    test("is judged spent on its own account alone, so a spent named account opens on the next rung", () => {
        expect(rungAccounts(anyOpus)).toBeUndefined();
        const own = rungAccounts(work);
        expect([`work`, `home`].filter((account) => own?.(account) ?? true)).toEqual([`work`]);
        const spentAccounts = new Set([`work`]);
        const capacity = (rung: ModelPin): FleetCapacity => {
            const among = rungAccounts(rung) ?? (() => true);
            const serving = [`work`, `home`].filter((account) => among(account) && !spentAccounts.has(account)).length;
            return serving > 0 ? { kind: `serving`, serving, accounts: 2 } : { kind: `spent`, accounts: 1 };
        };
        expect(openingRung([work, anyOpus, codex], capacity)).toBe(anyOpus);
    });
});

// An entry may stay on the newest version of its model (ModelPinSchema `latest`), so a release moves the list and not
// its owner.
describe("an entry on the latest of its line", () => {
    const opus: ModelPin = { provider: `claude`, model: `claude-opus-4-8`, latest: true, account: `work`, effort: `xhigh`, thinking: true };

    test("runs the newest one its provider lists, with everything else it names", () => {
        expect(followLatest([opus], [CLAUDE])).toEqual([{ provider: `claude`, model: `claude-opus-5`, account: `work`, effort: `xhigh`, thinking: true }]);
        // The page keeps the entry following.
        expect(withLatest([opus], [CLAUDE])).toEqual([{ ...opus, model: `claude-opus-5` }]);
    });

    test("carries its effort to the nearest the newer model offers", () => {
        const tiers = (...offered: string[]): ModelSource => ({ ...CLAUDE, efforts: { "claude-opus-5": offered } });
        expect(followLatest([opus], [tiers(`low`, `medium`, `high`)])[0]?.effort).toBe(`high`);
        expect(followLatest([opus], [tiers(`max`)])[0]?.effort).toBe(`max`);
        expect(nearestEffort(`medium`, [`high`, `low`])).toBe(`low`);
    });

    test("runs as stored where its provider lists nothing of the line, or was not read", () => {
        const { latest: _latest, ...stored } = opus;
        expect(followLatest([opus], [])).toEqual([stored]);
        expect(followLatest([opus], [{ ...CLAUDE, models: [] }])).toEqual([stored]);
    });

    test("leaves every other entry alone", () => {
        const fixed = pin(`claude:claude-opus-4-8`);
        expect(followLatest([fixed], [CLAUDE])).toEqual([fixed]);
        expect([followsLatest([fixed]), followsLatest([fixed, opus])]).toEqual([false, true]);
    });
});

// Which of a setup's models a job is put to. A setup is shared by jobs that take different kinds of model, so each job
// reads its own out of it.
describe(`a job and the kinds of model it takes`, () => {
    const LOCAL: ModelSource = { provider: `endpoint/quick`, ready: true, installed: true, models: [], produces: { "/models/d1.gguf": [`decisions`] } };
    const HOSTED: ModelSource = { provider: `endpoint/router`, ready: true, models: [`gpt-6-luna`], produces: { "openai/gpt-6-luna-decisions": [`decisions`] } };
    const HAIKU = pin(`claude:claude-haiku-4-5-20251001`);
    const INSTALLED: ModelPin = { provider: `endpoint/quick`, model: `/models/d1.gguf` };
    const DECIDES: ModelPin = { provider: `endpoint/router`, model: `openai/gpt-6-luna-decisions` };

    test(`a job that takes decisions asks this sandbox's own decision model before its setup, which nobody has to edit`, () => {
        expect(jobPins(`subagent-sizing`, [HAIKU], [CLAUDE, LOCAL])).toEqual([INSTALLED, HAIKU]);
        // A hosted one is somebody's bill, so it is asked only where the owner put it.
        expect(jobPins(`subagent-sizing`, [HAIKU], [CLAUDE, HOSTED])).toEqual([HAIKU]);
        expect(jobPins(`subagent-sizing`, [HAIKU, DECIDES], [CLAUDE, HOSTED])).toEqual([HAIKU, DECIDES]);
    });

    test(`a setup that places a decision model itself keeps its own order`, () => {
        expect(jobPins(`subagent-sizing`, [HAIKU, INSTALLED], [CLAUDE, LOCAL])).toEqual([HAIKU, INSTALLED]);
    });

    test(`every other job steps over it, and one whose setup has nothing connected still has it`, () => {
        expect(jobPins(`commit-message`, [INSTALLED, HAIKU], [CLAUDE, LOCAL])).toEqual([HAIKU]);
        expect(jobPins(`safety-judge`, [HAIKU], [CLAUDE, LOCAL])).toEqual([HAIKU]);
        expect(jobPins(`subagent-sizing`, [], [LOCAL])).toEqual([INSTALLED]);
    });

    test(`an entry gives back what its server says, text where nothing does, and pictures where its loop draws`, () => {
        expect(pinKinds([CLAUDE, LOCAL], INSTALLED)).toEqual([`decisions`]);
        expect(pinKinds([CLAUDE], HAIKU)).toEqual([`text`]);
        expect(pinKinds([CODEX], pin(`codex:gpt-5.6`))).toEqual([`text`, `image`]);
    });
});
