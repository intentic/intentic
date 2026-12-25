// Pins that access.ts treats an endpoint as ready by existing, and accessKnown as gating both reads landing before either
// is trusted.
import { resetSandboxScope } from "@intentic/extension-api";
import { loopsOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { setDaemonRoutes } from "../../client/sandbox/useDaemonRoutes";
import { accessKnown, anyProviderReady, firstReadyProvider, loopSignedOut, providerReady, providerReadyOn, runningHarness, subscriptionProviderOn } from "./access";
import { noteHarnessAccountsRead, noteHarnessRefused } from "./computer/computerHarnesses";
import { accountsLoaded, providerAccounts, translatorAccounts } from "./providerAccounts";
import { acpProviders, endpointProviders, endpointsLoaded, nativeReady, perProvider } from "./providerCatalog";
import { advertisedLoops } from "./offeredLoops";

const OLLAMA = `endpoint/ollama`;

// Nothing connected, no capabilities: every test states the part of the picture it's about.
beforeEach(() => {
    providerAccounts.value = perProvider(() => []);
    translatorAccounts.value = { codex: [], grok: [], kimi: [], gemini: [] };
    acpProviders.value = [];
    endpointProviders.value = [];
    accountsLoaded.value = false;
    endpointsLoaded.value = false;
});

it(`counts a configured endpoint as ready: it carries its own credential`, () => {
    expect(providerReady(OLLAMA)).toBe(false);

    endpointProviders.value = [{ id: OLLAMA, label: `ollama`, kind: `endpoint` }];

    expect(providerReady(OLLAMA)).toBe(true);
    expect(providerReadyOn(OLLAMA, `claude-code`)).toBe(true);
    expect(providerReadyOn(OLLAMA, `native`)).toBe(true);
});

// A sandbox whose one model takes decisions has nothing a chat can run on, and says so rather than opening a chat on it.
it(`counts weights that only take decisions as connected, and as nothing a chat can run on`, () => {
    endpointProviders.value = [{ id: OLLAMA, label: `d1`, kind: `localmodel`, produces: [`decisions`] }];

    expect(providerReady(OLLAMA)).toBe(true);
    expect(providerReadyOn(OLLAMA, `native`)).toBe(false);
    expect(anyProviderReady()).toBe(false);
});

// Two independent reads: accounts return in one hop, endpoints take a capability read and a catalog fetch.
it(`withholds the whole access picture until the slower half has landed too`, () => {
    expect(accessKnown.value).toBe(false);

    accountsLoaded.value = true;
    expect(accessKnown.value).toBe(false);

    endpointsLoaded.value = true;
    expect(accessKnown.value).toBe(true);
});

// The ladder both the seed for a new conversation and the watcher that repoints an open one fall down. They used to
// hold two different ones (the seed stopped at the native list), so a chat opened on a sandbox whose only model was an API
// key was born on an unrunnable provider and only moved once some unrelated read changed. That gap is what flashed
// "connect a model" over a chat that could in fact send.
it(`falls to a connected account first, then to a vendor's API key, and never to a local model by itself`, () => {
    expect(firstReadyProvider()).toBeUndefined();

    endpointProviders.value = [{ id: OLLAMA, label: `Ollama`, kind: `localmodel` }];
    expect(firstReadyProvider()).toBeUndefined();

    endpointProviders.value = [...endpointProviders.value, { id: `endpoint/gemini`, label: `Gemini`, kind: `endpoint` }];
    expect(firstReadyProvider()).toBe(`endpoint/gemini`);

    providerAccounts.value = { ...providerAccounts.value, claude: [{ id: `acc-1`, label: `ada@acme.dev`, connectedAt: 0 }] };
    expect(firstReadyProvider()).toBe(`claude`);
});

// A provider whose own CLI loop signs in through a door of its own (Kimi CLI, Grok Build) is ready per loop: the CLI's
// sign-ins serve its loop alone, and the translator's subscription the Claude Code loop.
describe(`a provider with a CLI loop of its own`, () => {
    beforeEach(() => {
        advertisedLoops.value = { kimi: [`claude-code`, `vendor`], grok: [`opencode`, `claude-code`, `vendor`] };
    });
    afterEach(() => {
        advertisedLoops.value = undefined;
    });

    it(`is ready on the CLI's loop only with the CLI's own sign-in, and under Claude Code only with the subscription`, () => {
        providerAccounts.value = { ...perProvider(() => []), kimi: [{ id: `k1`, label: `Kimi CLI`, connectedAt: 1, variant: `kimi-cli` }] };
        expect(providerReadyOn(`kimi`, `vendor`)).toBe(true);
        expect(providerReadyOn(`kimi`, `native`)).toBe(false);

        translatorAccounts.value = { codex: [], grok: [], kimi: [{ name: `kimi-1`, label: `Kimi Code session` }], gemini: [] };
        providerAccounts.value = perProvider(() => []);
        expect(providerReadyOn(`kimi`, `native`)).toBe(true);
        expect(providerReadyOn(`kimi`, `vendor`)).toBe(false);
    });
});

describe(`the loop a provider with a sign-in per loop runs on`, () => {
    const signedIn = (state: { readonly door?: string | undefined; readonly subscribed?: boolean }): void => {
        providerAccounts.value = { ...perProvider(() => []), grok: `door` in state ? [{ id: `g1`, label: `Grok`, connectedAt: 1, ...(state.door === undefined ? {} : { variant: state.door }) }] : [] };
        translatorAccounts.value = { codex: [], kimi: [], gemini: [], grok: state.subscribed === true ? [{ name: `x`, label: `SuperGrok` }] : [] };
    };
    beforeEach(() => {
        advertisedLoops.value = { grok: loopsOf(`grok`), codex: loopsOf(`codex`) };
    });
    afterEach(() => {
        advertisedLoops.value = undefined;
    });

    it(`is the one signed in, whichever of Grok's three sign-ins that is, and can be sent on`, () => {
        signedIn({ door: `grok-build` });
        expect(runningHarness(`grok`, `native`)).toBe(`vendor`);
        signedIn({ subscribed: true });
        expect(runningHarness(`grok`, `native`)).toBe(`claude-code`);
        // Signed out of Grok Build and in under Claude Code: the chat that ran on Grok Build goes on.
        expect(runningHarness(`grok`, `vendor`)).toBe(`claude-code`);
        signedIn({ door: undefined });
        expect(runningHarness(`grok`, `native`)).toBe(`native`);
        expect(providerReadyOn(`grok`, runningHarness(`grok`, `vendor`))).toBe(true);
    });

    it(`stays the one picked with nothing signed in, and for a provider whose one sign-in serves them all`, () => {
        signedIn({});
        expect(runningHarness(`grok`, `codex`)).toBe(`codex`);
        expect(providerReadyOn(`grok`, runningHarness(`grok`, `native`))).toBe(false);
        expect(runningHarness(`codex`, `claude-code`)).toBe(`claude-code`);
    });

    it(`names a loop as signed out only beside one that is signed in`, () => {
        signedIn({ door: `grok-build` });
        expect(loopsOf(`grok`).filter((loop) => loopSignedOut(`grok`, loop))).toEqual([`opencode`, `claude-code`, `codex`]);
        signedIn({});
        expect(loopsOf(`grok`).some((loop) => loopSignedOut(`grok`, loop))).toBe(false);
        expect(loopsOf(`codex`).some((loop) => loopSignedOut(`codex`, loop))).toBe(false);
    });
});

it(`uses subscriptions on every advertised translator loop, keeping native xAI and vendor CLI doors separate`, () => {
    advertisedLoops.value = Object.fromEntries([`codex`, `gemini`, `kimi`, `grok`].map((provider) => [provider, loopsOf(provider)]));
    translatorAccounts.value = {
        codex: [{ name: `c`, label: `ChatGPT` }], gemini: [{ name: `g`, label: `Google` }],
        kimi: [{ name: `k`, label: `Kimi` }], grok: [{ name: `x`, label: `SuperGrok` }],
    };
    expect(loopsOf(`codex`).map((loop) => providerReadyOn(`codex`, loop))).toEqual([true, true, true]);
    expect(providerReadyOn(`gemini`, `native`)).toBe(true);
    const kimiLoops = [`native`, `codex`, `opencode`, `vendor`] as const;
    expect(kimiLoops.map((loop) => providerReadyOn(`kimi`, loop))).toEqual([true, true, true, false]);
    expect([providerReadyOn(`grok`, `native`), providerReadyOn(`grok`, `claude-code`), providerReadyOn(`grok`, `codex`), providerReadyOn(`grok`, `vendor`)]).toEqual([false, true, true, false]);
    advertisedLoops.value = undefined;
});

// On this computer (local/agents/) there is no translator: Codex, Gemini CLI and Kimi Code sign in natively into
// `providerAccounts`, while `nativeReady` names every installed binary including ones that are signed out.
describe(`coding agents running on this computer`, () => {
    beforeEach(() => {
        setDaemonRoutes([`agent.run`, `agents.list`, `providers.list`], undefined, `folder`);
    });
    afterEach(() => {
        setDaemonRoutes(undefined);
        resetSandboxScope();
    });

    it(`treats signed-in Codex and Gemini harnesses as ready without a translator subscription`, () => {
        expect(accessKnown.value).toBe(false);
        advertisedLoops.value = { claude: [`native`], codex: [`native`], gemini: [`native`], kimi: [`native`] };
        expect(accessKnown.value).toBe(true);

        nativeReady.value = [`claude`, `codex`, `gemini`];
        providerAccounts.value = {
            ...perProvider(() => []),
            codex: [{ id: `this-computer`, label: `Codex`, connectedAt: 1 }],
            gemini: [{ id: `this-computer`, label: `Gemini CLI`, connectedAt: 1 }],
        };
        noteHarnessAccountsRead(`claude`);
        noteHarnessAccountsRead(`codex`);
        noteHarnessAccountsRead(`gemini`);

        expect(subscriptionProviderOn(`codex`, `native`)).toBeUndefined();
        expect(subscriptionProviderOn(`gemini`, `native`)).toBeUndefined();
        expect([providerReady(`codex`), providerReadyOn(`codex`, `native`)]).toEqual([true, true]);
        expect([providerReady(`gemini`), providerReadyOn(`gemini`, `native`)]).toEqual([true, true]);
        // Installed but signed out (empty accounts read) is not ready, even though `nativeReady` names it.
        expect([providerReady(`claude`), providerReadyOn(`claude`, `native`)]).toEqual([false, false]);
        // Not installed (`setUp`) is not ready.
        expect([providerReady(`kimi`), providerReadyOn(`kimi`, `native`)]).toEqual([false, false]);
        expect(anyProviderReady()).toBe(true);
        expect(firstReadyProvider()).toBe(`codex`);

        // A sign-in refusal or needsReauth takes the harness back out of ready.
        noteHarnessRefused(`codex`, true);
        expect([providerReady(`codex`), providerReadyOn(`codex`, `native`)]).toEqual([false, false]);
        expect(firstReadyProvider()).toBe(`gemini`);
    });

    it(`reaches an ACP-only harness like OpenCode when no native harness is ready`, () => {
        advertisedLoops.value = { claude: [`native`], opencode: [`native`] };
        acpProviders.value = [{ id: `opencode`, label: `OpenCode` }];

        expect([providerReady(`opencode`), providerReadyOn(`opencode`, `native`)]).toEqual([true, true]);
        expect(anyProviderReady()).toBe(true);
        expect(firstReadyProvider()).toBe(`opencode`);
    });
});
