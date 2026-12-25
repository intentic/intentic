// "Runs as" in the editor's words: what Auto means on each card is the contract's own rule asked of that card alone, and an
// endpoint's override is rewritten one answer at a time without losing the rest.
import { parseEndpointHarness } from "@intentic/sandbox-contract/models/harness/harness-profile";
import { choiceLine, profileChips, withEndpointProfile } from "./harnessProfile";

it.each<[string, Parameters<typeof choiceLine>[1]]>([
    [`Lean`, { kind: `localmodel` }],
    [`Lean`, { kind: `endpoint`, baseUrl: `http://host.docker.internal:11434/v1` }],
    [`Lean`, { kind: `endpoint`, baseUrl: `http://192.168.1.20:8080/v1` }],
    [`Standard`, { kind: `endpoint`, baseUrl: `https://api.together.xyz/v1` }],
    // An address not typed yet is no server on the owner's network.
    [`Standard`, { kind: `endpoint`, baseUrl: undefined }],
])(`says Auto runs %s on %j`, (profile, card) => {
    expect(choiceLine(`auto`, card)).toStartWith(`Auto runs it ${profile},`);
});

describe(`an endpoint card's override, one answer at a time`, () => {
    it(`sets the endpoint's own and a model's, and keeps each when the other changes`, () => {
        const endpoint = withEndpointProfile(``, `lean`);
        expect(endpoint).toBe(`{"profile":"lean"}`);
        const both = withEndpointProfile(endpoint, `standard`, `qwen3:32b`);
        expect(parseEndpointHarness(both)).toEqual({ profile: `lean`, models: { "qwen3:32b": `standard` } });
        expect(parseEndpointHarness(withEndpointProfile(both, `strong`))).toEqual({ profile: `strong`, models: { "qwen3:32b": `standard` } });
    });

    it(`clears a model back to the endpoint's, and an override that names nothing to an empty field`, () => {
        const both = `{"profile":"lean","models":{"qwen3:32b":"standard","llama3.2":"strong"}}`;
        expect(parseEndpointHarness(withEndpointProfile(both, undefined, `qwen3:32b`))).toEqual({ profile: `lean`, models: { "llama3.2": `strong` } });
        expect(withEndpointProfile(`{"models":{"qwen3:32b":"standard"}}`, undefined, `qwen3:32b`)).toBe(``);
        expect(withEndpointProfile(`{"profile":"lean"}`, undefined)).toBe(``);
    });

    it(`reads text it cannot parse as no override, which a pick then replaces`, () => {
        expect(withEndpointProfile(`{"profile":"tiny"}`, `lean`)).toBe(`{"profile":"lean"}`);
    });
});

it(`a role's Runs on tab lights everything for Full, less for Standard, files and a shell for Lean, each piece in its place`, () => {
    const lit = (profile: Parameters<typeof profileChips>[0]): string[] => profileChips(profile).flatMap((chip) => (chip.on ? [chip.word] : []));
    expect(lit(`strong`)).toEqual([`Files and shell`, `Every tool`, `Subagents`, `Computers and connections`, `Full instructions`, `Every note`]);
    expect(lit(`standard`)).toEqual([`Files and shell`, `Every tool`, `Subagents`, `Computers and connections`]);
    expect(lit(`lean`)).toEqual([`Files and shell`]);
    const keys = profileChips(`strong`).map((chip) => chip.key);
    expect([profileChips(`standard`), profileChips(`lean`)].map((chips) => chips.map((chip) => chip.key))).toEqual([keys, keys]);
});
