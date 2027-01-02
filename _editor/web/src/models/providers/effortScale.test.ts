import { Conversation } from "../conversations/session/conversation";
import { clampEffort, effortsFor, thinkingInForce } from "./effortScale";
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

    // A chat's thinking switch once took Max off this list, and with it every new chat's (2026-12-30): what a model offers is
    // its row's word and its loop's, so the composer and a settings page cannot be told two different ladders.
    it(`says what the model's own row says, whoever asks`, () => {
        expect(values(effortsFor(`claude`, `claude-opus-5`))).toEqual([`low`, `medium`, `high`, `xhigh`, `max`]);
        expect(values(effortsFor(`kimi`, `kimi-k3`))).toEqual([`low`, `high`, `max`]);
    });

    it(`thinks at Max and on a model that cannot be told not to, and as the switch stands anywhere else`, () => {
        providerModels.value = {
            ...providerModels.value,
            claude: [{ label: `Opus 5`, value: `claude-opus-5` }, { label: `Opus 5.6`, value: `claude-opus-5-6`, alwaysThinks: true }],
        };
        expect(thinkingInForce(`claude`, `claude-opus-5`, `max`, false)).toBe(true);
        expect(thinkingInForce(`claude`, `claude-opus-5`, `xhigh`, false)).toBe(false);
        expect(thinkingInForce(`claude`, `claude-opus-5`, `xhigh`, undefined)).toBeUndefined();
        expect(thinkingInForce(`claude`, `claude-opus-5-6`, `low`, false)).toBe(true);
    });

    // An unpublished provider gets the floor tiers, never 'max': that's a rung a provider must claim itself. Claude's
    // floor
    // is the documented exception and keeps it.
    it(`invents no top rung for a provider that has not published one, and keeps Claude's`, () => {
        expect(values(effortsFor(`codex`, `gpt-5-codex`))).toEqual([`low`, `medium`, `high`, `xhigh`]);
        expect(values(effortsFor(`grok`, `grok-5`))).toEqual([`low`, `medium`, `high`, `xhigh`]);
        expect(values(effortsFor(`claude`, `claude-unlisted-model`))).toEqual([`low`, `medium`, `high`, `xhigh`, `max`]);
    });

    // A Google or Kimi level goes out only where the model's row publishes a scale; the 4-rung floor drew a meter on
    // Google rows with none, and showed Low/Medium/High/X-High on Kimi before its catalog answered or without `efforts`.
    it(`draws Gemini's and Kimi's meters only where the row publishes a scale`, () => {
        providerModels.value = {
            ...providerModels.value,
            gemini: [
                { label: `Gemini 4 Neon`, value: `gemini-4-neon-xhigh`, efforts: [`low`, `medium`, `high`, `xhigh`] },
                { label: `Gemini 4 Neon (High)`, value: `gemini-4-neon-high`, foldedInto: `gemini-4-neon-xhigh` },
                { label: `Gemini 3.8 Flash`, value: `gemini-3.8-flash` },
            ],
            kimi: [
                { label: `Kimi K3.1 Pro`, value: `kimi-k3.1-pro`, efforts: [`low`, `high`, `max`] },
                { label: `Kimi Unlisted Tiers`, value: `kimi-no-efforts` },
            ],
        };
        expect(values(effortsFor(`gemini`, `gemini-4-neon-xhigh`))).toEqual([`low`, `medium`, `high`, `xhigh`]);
        expect(effortsFor(`gemini`, `gemini-4-neon-high`)).toEqual([]);
        expect(effortsFor(`gemini`, `gemini-3.8-flash`)).toEqual([]);
        expect(values(effortsFor(`kimi`, `kimi-k3.1-pro`))).toEqual([`low`, `high`, `max`]);
        expect(effortsFor(`kimi`, `kimi-no-efforts`)).toEqual([]);
        expect(effortsFor(`kimi`, `kimi-not-loaded-yet`)).toEqual([]);
    });

    // An ACP agent owns its own reasoning settings; with no scale to offer there is nothing to clamp against.
    it(`offers an ACP provider no scale, and leaves its effort alone`, () => {
        expect(effortsFor(`my-acp-agent`, `whatever`)).toEqual([]);
        expect(clampEffort(`xhigh`, `my-acp-agent`, `whatever`)).toBe(`xhigh`);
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
                { id: `endpoint/moonshot`, label: `moonshot`, kind: `endpoint`, beside: `kimi` },
                { id: `endpoint/ollama`, label: `Ollama`, kind: `localmodel` },
            ];

            // The same model's row on Claude's catalog, Max with it.
            expect(values(effortsFor(`endpoint/anthropic`, `claude-opus-5`))).toEqual([`low`, `medium`, `high`, `xhigh`, `max`]);
            // A model Claude's catalog does not list falls to Claude's floor; the key's own catalog wins where it publishes.
            expect(values(effortsFor(`endpoint/anthropic`, `claude-unlisted-model`))).toEqual([`low`, `medium`, `high`, `xhigh`, `max`]);
            providerModels.value = { ...providerModels.value, "endpoint/anthropic": [{ label: `Opus 5`, value: `claude-opus-5`, efforts: [`low`, `high`] }] };
            expect(values(effortsFor(`endpoint/anthropic`, `claude-opus-5`))).toEqual([`low`, `high`]);
            expect(clampEffort(`xhigh`, `endpoint/anthropic`, `claude-opus-5`)).toBe(`high`);
            // A Kimi key inherits no 4-rung floor when neither catalog has published efforts for the model yet.
            expect(effortsFor(`endpoint/moonshot`, `kimi-k3.1-pro`)).toEqual([]);

            expect(effortsFor(`endpoint/ollama`, `qwen3`)).toEqual([]);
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
            expect(values(effortsFor(`endpoint/lab`, `gpt-oss:20b`))).toEqual([`low`, `medium`, `high`]);
            expect(clampEffort(`xhigh`, `endpoint/lab`, `gpt-oss:20b`)).toBe(`high`);
            expect(effortsFor(`endpoint/lab`, `qwen3:32b`)).toEqual([]);
        });

        it(`keeps a vendor key's inherited ladder where the field lists nothing`, () => {
            endpointProviders.value = [{ id: `endpoint/anthropic`, label: `anthropic`, kind: `endpoint`, beside: `claude` }];
            providerModels.value = {
                ...providerModels.value,
                "endpoint/anthropic": [{ label: `Opus 5`, value: `claude-opus-5`, reasoning: { mode: `inherit`, allowedEfforts: [], templateArgs: { a: 1 } } }],
            };
            expect(values(effortsFor(`endpoint/anthropic`, `claude-opus-5`))).toEqual([`low`, `medium`, `high`, `xhigh`, `max`]);
        });

        it(`offers no tier the Claude Code loop cannot send, and every declared one on OpenCode`, () => {
            lab([{ label: `gpt-oss 20B`, value: `gpt-oss:20b`, reasoning: { mode: `inherit`, allowedEfforts: [`minimal`, `low`, `ultra`] } }]);
            expect(values(effortsFor(`endpoint/lab`, `gpt-oss:20b`))).toEqual([`low`]);
            expect(values(effortsFor(`endpoint/lab`, `gpt-oss:20b`, `opencode`))).toEqual([`minimal`, `low`, `ultra`]);
        });
    });

    it(`offers no tier the Claude Code loop cannot say on any provider it runs`, () => {
        providerModels.value = {
            ...providerModels.value,
            codex: [{ label: `GPT-5.6-Sol`, value: `gpt-5.6-sol`, efforts: [`minimal`, `low`, `high`, `max`, `ultra`] }],
        };
        expect(values(effortsFor(`codex`, `gpt-5.6-sol`, `claude-code`))).toEqual([`low`, `high`, `max`]);
        expect(values(effortsFor(`codex`, `gpt-5.6-sol`))).toEqual([`minimal`, `low`, `high`, `max`, `ultra`]);
    });

    it(`drops a pick to the strongest tier the model actually offers`, () => {
        // 'xhigh' carried onto Kimi's low/high scale would otherwise light no segment.
        expect(clampEffort(`xhigh`, `kimi`, `kimi-k3`)).toBe(`high`);
        expect(clampEffort(`medium`, `kimi`, `kimi-k3`)).toBe(`low`);
        // Ultra is above Max, so a model that stops at Max takes Max rather than the bottom of its own scale.
        expect(clampEffort(`ultra`, `kimi`, `kimi-k3`)).toBe(`max`);
        // A tier the model publishes rides untouched, top rung included; one below the whole scale takes the weakest.
        expect(clampEffort(`max`, `kimi`, `kimi-k3`)).toBe(`max`);
        expect(clampEffort(`low`, `kimi`, `kimi-k3`)).toBe(`low`);
        expect(clampEffort(`minimal`, `kimi`, `kimi-k3`)).toBe(`low`);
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
        conversation.selection.apply({ kind: `set`, picks: { provider: `kimi`, model: `kimi-k3.1-pro`, effortPick: `xhigh` } });
        // Pre-load, Kimi publishes no fake 4-rung ladder (Low/Medium/High/X-High).
        expect(effortsFor(`kimi`, `kimi-k3.1-pro`)).toEqual([]);

        providerModels.value = { ...providerModels.value, kimi: [{ label: `Kimi K3.1 Pro`, value: `kimi-k3.1-pro`, efforts: [`low`, `high`, `max`] }] };
        expect(values(effortsFor(`kimi`, `kimi-k3.1-pro`))).toEqual([`low`, `high`, `max`]);
        expect(conversation.selection.effort.value).toBe(`high`);
    });

    // The API refuses Max with thinking off (400), so a chat restored holding both runs, and shows, Max with thinking on.
    it(`thinks at a restored Max, and keeps the switch behind it as it was`, () => {
        const conversation = new Conversation(`c-thinking`);
        conversation.selection.apply({ kind: `set`, picks: { provider: `claude`, model: `claude-opus-5`, effortPick: `max`, thinking: false } });
        expect([conversation.selection.effort.value, conversation.selection.thinking.value]).toEqual([`max`, true]);
        expect(conversation.selection.turnSettings()).toMatchObject({ effort: `max`, thinking: true });
        conversation.selection.apply({ kind: `set`, picks: { effortPick: `xhigh` } });
        expect([conversation.selection.effort.value, conversation.selection.thinking.value]).toEqual([`xhigh`, false]);
    });
});
