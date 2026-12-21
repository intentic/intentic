import { Conversation } from "../conversations/session/conversation";
import { clampEffort, effortsFor } from "./effortScale";
import { endpointProviders, type ModelOption, providerModels } from "./providerCatalog";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";

// Nothing here sends a turn; stubbed only so importing Conversation doesn't pull in the daemon client. Any call it
// did make would throw naming its procedure.
jest.doMock("../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc() }));

// Effort scale is a property of the model, not the provider (Kimi K2.7 stops at 'high', K3 at 'max'), so a pick carried
// across models is routinely off-scale. Every read goes through the clamp.
describe(`the effort scale`, () => {
    const values = (options: { value: string }[]): string[] => options.map((option) => option.value);

    beforeEach(() => {
        providerModels.value = {
            ...providerModels.value,
            claude: [{ label: `Opus 5`, value: `claude-opus-5`, efforts: [`low`, `medium`, `high`, `xhigh`, `max`] }],
            kimi: [{ label: `Kimi K3`, value: `kimi-k3`, efforts: [`low`, `high`, `max`] }],
        };
    });

    // Max is removed only for the one pair Anthropic refuses (Claude, thinking off); any other provider or an unset
    // thinking keeps it.
    it(`takes Max away only where the API refuses it: Claude with thinking switched off`, () => {
        expect(values(effortsFor(`claude`, `claude-opus-5`, true))).toContain(`max`);
        // The run-button case: nothing pinned the thinking, so nothing has been turned off.
        expect(values(effortsFor(`claude`, `claude-opus-5`, undefined))).toContain(`max`);
        expect(values(effortsFor(`claude`, `claude-opus-5`, false))).not.toContain(`max`);

        /* Absent and enabled settings use the same offer. */
        expect(effortsFor(`claude`, `claude-opus-5`, undefined)).toEqual(effortsFor(`claude`, `claude-opus-5`, true));
        expect(effortsFor(`claude`, `claude-opus-5`, false)).not.toEqual(effortsFor(`claude`, `claude-opus-5`, undefined));
        // Dropping the top rung must not disturb the rest of the scale.
        expect(values(effortsFor(`claude`, `claude-opus-5`, false))).toEqual([`low`, `medium`, `high`, `xhigh`]);
        // Another vendor's published scale is that vendor's business, thinking setting or not.
        expect(values(effortsFor(`kimi`, `kimi-k3`, false))).toEqual([`low`, `high`, `max`]);
    });

    // An unpublished provider gets the floor tiers, never 'max': that's a rung a provider must claim itself. Claude's
    // floor
    // is the documented exception and keeps it.
    it(`invents no top rung for a provider that has not published one, and keeps Claude's`, () => {
        expect(values(effortsFor(`codex`, `gpt-5-codex`, true))).toEqual([`low`, `medium`, `high`, `xhigh`]);
        expect(values(effortsFor(`grok`, `grok-5`, undefined))).toEqual([`low`, `medium`, `high`, `xhigh`]);
        expect(values(effortsFor(`claude`, `claude-unlisted-model`, undefined))).toEqual([`low`, `medium`, `high`, `xhigh`, `max`]);
    });

    // A Google level goes out only as a variant the OpenCode config declares from the row's published scale; the floor
    // drew a meter on every row with none, beside the per-level rows the picker listed, and moving it changed nothing.
    it(`draws Gemini's meter only where the row publishes a scale`, () => {
        providerModels.value = {
            ...providerModels.value,
            gemini: [
                { label: `Gemini 4 Neon`, value: `gemini-4-neon-xhigh`, efforts: [`low`, `medium`, `high`, `xhigh`] },
                { label: `Gemini 4 Neon (High)`, value: `gemini-4-neon-high`, foldedInto: `gemini-4-neon-xhigh` },
                { label: `Gemini 3.8 Flash`, value: `gemini-3.8-flash` },
            ],
        };
        expect(values(effortsFor(`gemini`, `gemini-4-neon-xhigh`, undefined))).toEqual([`low`, `medium`, `high`, `xhigh`]);
        expect(effortsFor(`gemini`, `gemini-4-neon-high`, undefined)).toEqual([]);
        expect(effortsFor(`gemini`, `gemini-3.8-flash`, undefined)).toEqual([]);
    });

    // Codex's 5.6 line reaches two rungs above the floor (model/list publishes max, and ultra on Sol/Terra/Astra).
    // A published scale is the model's own, so the picker draws every rung of it.
    it(`draws the whole ladder a model publishes, up to Ultra`, () => {
        providerModels.value = {
            ...providerModels.value,
            codex: [{ label: `GPT-5.6-Sol`, value: `gpt-5.6-sol`, efforts: [`low`, `medium`, `high`, `xhigh`, `max`, `ultra`] }],
        };
        expect(effortsFor(`codex`, `gpt-5.6-sol`, undefined).at(-1)).toEqual({ label: `Ultra`, value: `ultra` });
        expect(clampEffort(`ultra`, `codex`, `gpt-5.6-sol`, undefined)).toBe(`ultra`);
        // Ultra is above Max, so a model that stops at Max takes Max rather than the bottom of its own scale.
        expect(clampEffort(`ultra`, `kimi`, `kimi-k3`, undefined)).toBe(`max`);
    });

    // The daemon's live tier list doesn't know this turn's thinking setting, so it needs the same filter as the static
    // fallback.
    it(`filters the daemon's live tier list by thinking too`, () => {
        providerModels.value = { ...providerModels.value, claude: [{ label: `Opus 5`, value: `claude-opus-5`, efforts: [`high`, `xhigh`, `max`] }] };
        expect(values(effortsFor(`claude`, `claude-opus-5`, true))).toEqual([`high`, `xhigh`, `max`]);
        expect(values(effortsFor(`claude`, `claude-opus-5`, false))).toEqual([`high`, `xhigh`]);
    });

    // An ACP agent owns its own reasoning settings; with no scale to offer there is nothing to clamp against.
    it(`offers an ACP provider no scale, and leaves its effort alone`, () => {
        expect(effortsFor(`my-acp-agent`, `whatever`, true)).toEqual([]);
        expect(clampEffort(`xhigh`, `my-acp-agent`, `whatever`, true)).toBe(`xhigh`);
    });

    // A vendor's API key reaches the same models as the sign-in it is sold beside, so it climbs that sign-in's ladder; an
    // endpoint no vendor owns (a gateway, a local server) still offers none.
    describe(`on an API key`, () => {
        afterEach(() => {
            endpointProviders.value = [];
        });

        it(`climbs the ladder of the sign-in it sits beside`, () => {
            endpointProviders.value = [
                { id: `endpoint/anthropic`, label: `anthropic`, kind: `endpoint`, beside: `claude` },
                { id: `endpoint/ollama`, label: `Ollama`, kind: `localmodel` },
            ];

            // The same model's row on Claude's catalog, Max and the thinking-off rule with it.
            expect(values(effortsFor(`endpoint/anthropic`, `claude-opus-5`, undefined))).toEqual([`low`, `medium`, `high`, `xhigh`, `max`]);
            expect(values(effortsFor(`endpoint/anthropic`, `claude-opus-5`, false))).not.toContain(`max`);
            // A model Claude's catalog does not list falls to Claude's floor; the key's own catalog wins where it publishes.
            expect(values(effortsFor(`endpoint/anthropic`, `claude-unlisted-model`, undefined))).toEqual([`low`, `medium`, `high`, `xhigh`, `max`]);
            providerModels.value = { ...providerModels.value, "endpoint/anthropic": [{ label: `Opus 5`, value: `claude-opus-5`, efforts: [`low`, `high`] }] };
            expect(values(effortsFor(`endpoint/anthropic`, `claude-opus-5`, undefined))).toEqual([`low`, `high`]);
            expect(clampEffort(`xhigh`, `endpoint/anthropic`, `claude-opus-5`, undefined)).toBe(`high`);

            expect(effortsFor(`endpoint/ollama`, `qwen3`, undefined)).toEqual([]);
        });
    });

    // An endpoint's Reasoning field, as the daemon stamps it on the catalog row: what the model's template accepts.
    describe(`on an endpoint's Reasoning field`, () => {
        afterEach(() => {
            endpointProviders.value = [];
        });

        const lab = (rows: ModelOption[]): void => {
            providerModels.value = { ...providerModels.value, "endpoint/lab": rows };
        };

        it(`offers the declared tiers, weakest first, and none for a model that omits effort`, () => {
            lab([
                { label: `gpt-oss 20B`, value: `gpt-oss:20b`, reasoning: { mode: `inherit`, allowedEfforts: [`high`, `low`, `medium`] } },
                { label: `Qwen3 32B`, value: `qwen3:32b`, reasoning: { mode: `omit` } },
            ]);
            expect(values(effortsFor(`endpoint/lab`, `gpt-oss:20b`, undefined))).toEqual([`low`, `medium`, `high`]);
            expect(clampEffort(`xhigh`, `endpoint/lab`, `gpt-oss:20b`, undefined)).toBe(`high`);
            expect(effortsFor(`endpoint/lab`, `qwen3:32b`, undefined)).toEqual([]);
        });

        it(`leaves another model on the same endpoint as it was`, () => {
            lab([
                { label: `Qwen3 32B`, value: `qwen3:32b`, reasoning: { mode: `omit` } },
                { label: `Llama 3`, value: `llama3`, efforts: [`low`, `high`] },
            ]);
            expect(values(effortsFor(`endpoint/lab`, `llama3`, undefined))).toEqual([`low`, `high`]);
        });

        it(`keeps a vendor key's inherited ladder where the field lists nothing`, () => {
            endpointProviders.value = [{ id: `endpoint/anthropic`, label: `anthropic`, kind: `endpoint`, beside: `claude` }];
            providerModels.value = {
                ...providerModels.value,
                "endpoint/anthropic": [{ label: `Opus 5`, value: `claude-opus-5`, reasoning: { mode: `inherit`, allowedEfforts: [], templateArgs: { a: 1 } } }],
            };
            expect(values(effortsFor(`endpoint/anthropic`, `claude-opus-5`, undefined))).toEqual([`low`, `medium`, `high`, `xhigh`, `max`]);
        });

        it(`offers no tier the Claude Code loop cannot send, and every declared one on OpenCode`, () => {
            lab([{ label: `gpt-oss 20B`, value: `gpt-oss:20b`, reasoning: { mode: `inherit`, allowedEfforts: [`minimal`, `low`, `ultra`] } }]);
            expect(values(effortsFor(`endpoint/lab`, `gpt-oss:20b`, undefined))).toEqual([`low`]);
            expect(values(effortsFor(`endpoint/lab`, `gpt-oss:20b`, undefined, `opencode`))).toEqual([`minimal`, `low`, `ultra`]);
        });
    });

    it(`offers no tier the Claude Code loop cannot say on any provider it runs`, () => {
        providerModels.value = {
            ...providerModels.value,
            codex: [{ label: `GPT-5.6-Sol`, value: `gpt-5.6-sol`, efforts: [`minimal`, `low`, `high`, `max`, `ultra`] }],
        };
        expect(values(effortsFor(`codex`, `gpt-5.6-sol`, undefined, `claude-code`))).toEqual([`low`, `high`, `max`]);
        expect(values(effortsFor(`codex`, `gpt-5.6-sol`, undefined))).toEqual([`minimal`, `low`, `high`, `max`, `ultra`]);
    });

    it(`sends no effort for a pick cleared with /effort default`, () => {
        const conversation = new Conversation(`c-effort-default`);
        conversation.selection.apply({ kind: `set`, picks: { provider: `kimi`, model: `kimi-k3`, effortPick: `` } });
        expect(conversation.selection.effort.value).toBe(``);
    });

    it(`drops a pick to the strongest tier the model actually offers`, () => {
        // 'xhigh' carried onto Kimi's low/high scale would otherwise light no segment.
        expect(clampEffort(`xhigh`, `kimi`, `kimi-k3`, true)).toBe(`high`);
        expect(clampEffort(`medium`, `kimi`, `kimi-k3`, true)).toBe(`low`);
        // A tier the model publishes rides untouched, top rung included; one below the whole scale takes the weakest.
        expect(clampEffort(`max`, `kimi`, `kimi-k3`, true)).toBe(`max`);
        expect(clampEffort(`low`, `kimi`, `kimi-k3`, true)).toBe(`low`);
        expect(clampEffort(`minimal`, `kimi`, `kimi-k3`, true)).toBe(`low`);
    });

    it(`clamps a conversation's effort at every read, and keeps the pick behind it`, () => {
        const conversation = new Conversation(`c-effort`);
        conversation.selection.apply({ kind: `set`, picks: { provider: `kimi`, model: `kimi-k3`, effortPick: `xhigh` } });
        expect(conversation.selection.effort.value).toBe(`high`);

        // Back on a model whose scale has it, the pick returns: a smaller model borrows it, doesn't ratchet it down.
        conversation.selection.apply({ kind: `set`, picks: { provider: `claude`, model: `claude-opus-5` } });
        expect(conversation.selection.effort.value).toBe(`xhigh`);
    });

    // The catalog arrives after a conversation is seeded, so no setter runs at the moment the scale changes.
    it(`follows a catalog that loads under a seeded conversation`, () => {
        providerModels.value = { ...providerModels.value, kimi: [] };
        const conversation = new Conversation(`c-late-catalog`);
        conversation.selection.apply({ kind: `set`, picks: { provider: `kimi`, model: `kimi-k3`, effortPick: `xhigh` } });
        // Pre-load, the static scale has 'xhigh' and nothing is wrong with the pick.
        expect(conversation.selection.effort.value).toBe(`xhigh`);

        providerModels.value = { ...providerModels.value, kimi: [{ label: `Kimi K3`, value: `kimi-k3`, efforts: [`low`, `high`] }] };
        expect(conversation.selection.effort.value).toBe(`high`);
    });

    // 'max' leaves Claude's scale the moment extended thinking goes off: the API rejects the pair with a 400.
    it(`drops Max when thinking is switched off`, () => {
        const conversation = new Conversation(`c-thinking`);
        conversation.selection.apply({ kind: `set`, picks: { model: `claude-opus-5`, effortPick: `max`, thinking: true } });
        expect(conversation.selection.effort.value).toBe(`max`);
        conversation.selection.apply({ kind: `set`, picks: { thinking: false } });
        expect(conversation.selection.effort.value).toBe(`xhigh`);
    });
});
