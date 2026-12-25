import { HUB_ACCOUNT_PROVIDERS, type HubHolding } from "@intentic/sandbox-contract/schemas/connection-hub";
import { accountTarget, accountWant, hubNote, tileWant } from "./connectionHub";

// What a tile or a provider asks the computer for, and never asks: a sign-in one sandbox renews would be signed out by
// another taking it. And what a row says of where its connection is kept.

it.each([
    [`cli`, `github`, false, { type: `card`, kind: `cli`, connector: `github` }],
    // A connector id the hub would not take as a slug is asked for as the sandbox names it.
    [`cli`, `Google_Ads`, false, { type: `card`, kind: `cli`, connector: `google-ads` }],
    [`cli`, `google-workspace`, true, undefined],
    [`mcp`, `custom`, false, { type: `card`, kind: `mcp` }],
    [`endpoint`, `endpoint`, false, { type: `card`, kind: `endpoint` }],
    [`device`, `linux`, false, undefined],
    [`vpn`, `wireguard`, false, undefined],
])(`a tile of kind %s for %s that renews its sign-in (%p) asks for %p`, (kind, id, renews, want) => {
    expect(tileWant(kind, id, renews)).toEqual(want as ReturnType<typeof tileWant>);
});

it(`asks for the account of a provider whose key does not rotate, and never one each sandbox signs in to itself`, () => {
    expect(HUB_ACCOUNT_PROVIDERS).toEqual([`cursor`, `devin`, `zai`, `meta`]);
    expect(accountWant(`cursor`)).toEqual({ type: `account`, provider: `cursor` });
    expect(accountTarget(`cursor`, `a1`)).toEqual({ type: `account`, provider: `cursor`, id: `a1` });
    for (const provider of [`claude`, `codex`, `grok`, `kimi`, `gemini`]) {
        expect([accountWant(provider), accountTarget(provider, `a1`)]).toEqual([undefined, undefined]);
    }
});

it(`says a save still waiting for a yes first, then where a connection came from, then where it was saved`, () => {
    const held: HubHolding = { target: { type: `card`, id: `github` }, label: `github` };
    const saved = (pending: boolean) => ({ entry: `CONNECTION_GITHUB_AB12`, machine: `rog`, at: 1, pending });
    const from = { entry: `CONNECTION_GITHUB_AB12`, machine: `z440` };
    expect([undefined, held, { ...held, saved: saved(false) }, { ...held, saved: saved(false), from }, { ...held, saved: saved(true), from }].map(hubNote)).toEqual([
        undefined,
        undefined,
        `Saved to rog`,
        `From your computer (z440)`,
        `Waits for your yes on rog`,
    ]);
});
