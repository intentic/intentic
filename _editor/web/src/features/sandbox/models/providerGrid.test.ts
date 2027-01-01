import type { ProviderKey } from "@intentic/sandbox-contract/state/arrival";
import { arrivalTile, freeKeyBeside, keysFoundFor, keyTile, linkArrival, LOCAL_TILE, MODEL_TILES, tilesPerRow, tileTerms } from "./providerGrid";

/* Sandbox ▸ Models' grid: every way in as a peer, opened onto one panel each. */

const only =
    (...connected: string[]) =>
    (provider: string) =>
        connected.includes(provider);

// The chat's "Finish sign-in" landed on a page with nothing open, and the sign-in it pointed at was nowhere in sight.
// With nothing asking, the page still opens a tile: an empty detail pane read as a page that had not finished loading.
test("on arrival the tile whose turn it is opens, else a connected one, else the first", () => {
    expect(arrivalTile({})).toBe(MODEL_TILES[0]!);
    expect(arrivalTile({ connected: `gemini` })).toBe(`gemini`);
    expect(arrivalTile({ needing: `codex`, connected: `gemini` })).toBe(`codex`);
    expect(arrivalTile({ needing: `codex` })).toBe(`codex`);
    expect(arrivalTile({ failed: `kimi`, needing: `codex` })).toBe(`kimi`);
    expect(arrivalTile({ live: `cursor`, failed: `kimi`, needing: `codex` })).toBe(`cursor`);
    expect(arrivalTile({ asked: `claude`, live: `cursor` })).toBe(`claude`);
    expect(arrivalTile({ asked: `endpoint/qwen` })).toBe(LOCAL_TILE);
    // The desktop app's landing names what it found signed in here: that panel's Connect is the one click it came for,
    // ahead of what is already connected, behind anything that needs a person.
    expect(arrivalTile({ found: `codex`, connected: `gemini` })).toBe(`codex`);
    expect(arrivalTile({ needing: `claude`, found: `codex` })).toBe(`claude`);
});

// The chat's Reconnect lands here for a provider that is connected, one account of it needing a new sign-in: the page
// said "Connected" and "Connecting Claude… paste the code" at once, having started a sign-in nobody pressed.
test("a link naming a connected provider opens its tile and leaves the sign-in to the reader's press", () => {
    expect(linkArrival(`claude`, only(`claude`))).toEqual({ tile: `claude`, signIn: false });
    // Nothing of it connected: the link is the request, and asking for the press as well would be asking twice.
    expect(linkArrival(`claude`, only())).toEqual({ tile: `claude`, signIn: true });
    // One the vendor forbids waits for a press beside what the panel says of it.
    expect(linkArrival(`gemini`, only())).toEqual({ tile: `gemini`, signIn: false });
    expect(linkArrival(`endpoint/qwen`, only())).toEqual({ tile: LOCAL_TILE, signIn: false });
    expect(linkArrival(`no-such-provider`, only())).toBeUndefined();
    // A key opens the card it is a row of, and starts no sign-in there: nothing of the key is signed in to.
    const besideOf = (provider: string) => (provider === `endpoint/anthropic` ? (`claude` as const) : undefined);
    expect(linkArrival(`endpoint/anthropic`, only(), besideOf)).toEqual({ tile: `claude`, signIn: false });
    expect(arrivalTile({ connected: `endpoint/anthropic` }, besideOf)).toBe(`claude`);
});

// Google's panel lit the sign-in Google suspends accounts for, over a key it gives out for nothing and allows here.
test("a free key leads only where the sign-in beside it is forbidden and the vendor's key costs nothing", () => {
    expect(freeKeyBeside(`gemini`)?.label).toBe(`Gemini`);
    expect([`claude`, `codex`, `devin`, `deepseek`].map(freeKeyBeside)).toEqual([undefined, undefined, undefined, undefined]);
});

const key = (id: string, overrides: Partial<Pick<ProviderKey, `added` | `applicable` | `provider`>> = {}): ProviderKey => ({
    id,
    provider: `openrouter`,
    label: `OpenRouter`,
    source: `hermes`,
    host: `laptop`,
    hint: `abcd`,
    applicable: true,
    added: false,
    ...overrides,
});

// Find API keys answers on the tiles and in the panels: a vendor's key in the card of the sign-in it is the alternative
// to, as the endpoint it becomes is filed; a gateway's under Local models.
test("a found key is offered under its vendor's sign-in, else under Local models, until this sandbox holds it", () => {
    expect(keyTile({ provider: `anthropic` })).toBe(`claude`);
    expect(keyTile({ provider: `openai` })).toBe(`codex`);
    expect(keyTile({ provider: `openrouter` })).toBe(LOCAL_TILE);
    const keys = [key(`a`, { provider: `anthropic` }), key(`b`), key(`c`, { provider: `anthropic`, added: true })];
    expect(keysFoundFor(keys, `claude`).map((entry) => entry.id)).toEqual([`a`]);
    expect(keysFoundFor(keys, LOCAL_TILE).map((entry) => entry.id)).toEqual([`b`]);
    expect(keysFoundFor(keys, `codex`)).toEqual([]);
});

test.each([`deepseek`, `mistral`] as const)("%s has a key-only tile for links, connected endpoints and keys found on a device", (vendor) => {
    expect(MODEL_TILES.filter((tile) => tile === vendor)).toHaveLength(1);
    expect(linkArrival(vendor, only())).toEqual({ tile: vendor, signIn: false });
    expect(linkArrival(`endpoint/team`, only(), () => vendor)).toEqual({ tile: vendor, signIn: false });
    const found = key(`device-key`, { provider: vendor });
    expect(keysFoundFor([found], vendor)).toEqual([found]);
    expect(keysFoundFor([found], LOCAL_TILE)).toEqual([]);
});

// 2026-12-29: twelve tiles in room for ten were ten and a leftover two.
test("tiles fill their rows evenly, whatever the width has room for", () => {
    expect([4, 6, 12].map((fit) => tilesPerRow(12, fit))).toEqual([4, 6, 12]);
    expect(tilesPerRow(12, 10)).toBe(6);
    expect(tilesPerRow(13, 12)).toBe(7);
    for (let count = 1; count <= 24; count += 1) {
        for (const fit of [4, 6, 12]) {
            const row = tilesPerRow(count, fit);
            expect(row).toBeLessThanOrEqual(fit);
            // As few rows as the width allows: evening them out never adds one.
            expect(Math.ceil(count / row)).toBe(Math.ceil(count / fit));
        }
    }
});

test("a tile that holds nothing says what it takes to connect", () => {
    expect([`claude`, `gemini`, `deepseek`, LOCAL_TILE].map((tile) => tileTerms(tile as (typeof MODEL_TILES)[number]))).toEqual([
        `plan`,
        `free`,
        `key`,
        `free`,
    ]);
});
