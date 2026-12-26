import { loopsOf } from "./agent-catalog.js";
import { MINTED_PROVIDERS, type MintedVariant, mintedVariant, mintedVariants, nativeProvidersIn, PROVIDER_SPECS, type ProviderSpec, providerSpec } from "./provider-specs.js";

// Walks the spec table itself, so a provider added or removed carries its assertions with it.

test("a provider's id is its own, and cannot be mistaken for an endpoint or a pinned selection", () => {
    const ids = PROVIDER_SPECS.map((spec) => spec.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((id) => !/^[a-z0-9-]+$/.test(id))).toEqual([]);
});

test.each(PROVIDER_SPECS.map((spec): [string, ProviderSpec] => [spec.id, spec]))("%s offers its own default loop, and no two loops on one runtime", (_id, { loops }) => {
    expect(loops.offered[loops.default]).not.toBeUndefined();
    // Two loops on one runtime would be a choice whose positions run the same thing.
    const runtimes = Object.values(loops.offered).map((offer) => offer.capabilities.runtime);
    expect(new Set(runtimes).size).toBe(runtimes.length);
});

const ESTATES = MINTED_PROVIDERS.flatMap((id) => (mintedVariants(id) ?? []).map((variant): [string, MintedVariant] => [id, variant]));

test.each(ESTATES)("%s's estates each send a turn to the host that minted its key", (id, variant) => {
    // A turn base is what the Claude Code loop needs, so it is published exactly where that loop is offered.
    expect(variant.anthropicBase !== undefined).toBe(loopsOf(id).includes("claude-code"));
    expect(new URL(variant.anthropicBase ?? variant.catalogBase).host).toBe(new URL(variant.catalogBase).host);
    // The harness appends its own version segment.
    expect(variant.anthropicBase ?? "").not.toMatch(/\/v\d+$/);
    expect(mintedVariant(id, variant.id)).toEqual(variant);
});

test("a sign-in naming no estate gets the first; one naming an unknown estate gets none, since it would mint on one and dial another", () => {
    expect(mintedVariant("zai")?.id).toBe("zai");
    expect(mintedVariant("zai", "no-such-estate")).toBeUndefined();
});

test("an id that is not a provider resolves to nothing", () => {
    for (const id of ["", "some-installed-agent", "endpoint/ollama", "META"]) {
        expect(providerSpec(id), id).toBeUndefined();
        expect(mintedVariant(id), id).toBeUndefined();
    }
});

// The desktop app's `?found=claude,codex`: what it found signed in on the computer, read back as providers.
test("a list of ids names known providers once each, in its own order, dropping the rest", () => {
    expect(nativeProvidersIn(" codex , ,nope,endpoint/x,claude,codex")).toEqual(["codex", "claude"]);
    // A repeated query key, as a router hands it back, and a bare `?found`.
    expect(nativeProvidersIn(["codex", null, "cursor"])).toEqual(["codex", "cursor"]);
    expect(nativeProvidersIn(null)).toEqual([]);
    expect(nativeProvidersIn(undefined)).toEqual([]);
});
