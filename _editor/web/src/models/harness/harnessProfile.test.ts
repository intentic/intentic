// "Runs as" in the editor's words: what Auto means on each card is the contract's own rule asked of that card alone, an
// endpoint's override is rewritten one answer at a time without losing the rest, and what a profile leaves out is read
// off the contract's table.
import { parseEndpointHarness } from "@intentic/sandbox-contract/models/harness/harness-profile";
import { setLocale } from "@intentic/ui/i18n";
import { choiceLine, choiceOf, harnessFieldOf, profileChips, profileDifferences, profileOf, withEndpointProfile } from "./harnessProfile";

afterEach(async () => {
    await setLocale(`en`);
});

describe(`what Auto means where it is chosen`, () => {
    it(`runs a managed model, and a server on the owner's own machine or network, Lean`, () => {
        const lean = `Auto runs it Lean, like any model on your own hardware: short instructions and core tools only, which small models follow better.`;
        expect(choiceLine(`auto`, { kind: `localmodel` })).toBe(lean);
        expect(choiceLine(`auto`, { kind: `endpoint`, baseUrl: `http://host.docker.internal:11434/v1` })).toBe(lean);
        expect(choiceLine(`auto`, { kind: `endpoint`, baseUrl: `http://192.168.1.20:8080/v1` })).toBe(lean);
    });

    it(`runs a hosted endpoint Standard, saying when a model of it still runs Lean`, () => {
        const line = choiceLine(`auto`, { kind: `endpoint`, baseUrl: `https://api.together.xyz/v1` });
        expect(line).toBe(`Auto runs it Standard, and Lean for a model with a window under 64k or one that fails a tool-call test.`);
        // An address not typed yet is no server on the owner's network.
        expect(choiceLine(`auto`, { kind: `endpoint`, baseUrl: undefined })).toBe(line);
    });

    it(`says what a picked profile drops and why, the same on either card`, () => {
        const lean = `Drops subagents, browsers, most tools and the long instructions: small models follow short instructions and few tools better.`;
        expect(choiceLine(`lean`, { kind: `localmodel` })).toBe(lean);
        expect(choiceLine(`lean`, { kind: `endpoint`, baseUrl: undefined })).toBe(lean);
    });

    it(`says it in the reader's language`, async () => {
        await setLocale(`pl`);
        expect(choiceLine(`auto`, { kind: `localmodel` })).toMatch(/^Auto uruchamia go jako Lekki/u);
    });

    it(`stores nothing for Auto`, () => {
        expect(profileOf(`auto`)).toBeUndefined();
        expect(profileOf(`standard`)).toBe(`standard`);
        expect(choiceOf(undefined)).toBe(`auto`);
    });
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

describe(`which card fields hold a "Runs as" answer`, () => {
    it(`is an endpoint's harness text and a local model's profile, nothing else`, () => {
        expect(harnessFieldOf(`endpoint`, `harness`)).toBe(`endpointHarness`);
        expect(harnessFieldOf(`localmodel`, `profile`)).toBe(`localModelProfile`);
        expect(harnessFieldOf(`endpoint`, `profile`)).toBeUndefined();
        expect(harnessFieldOf(`browser`, `harness`)).toBeUndefined();
    });
});

describe(`how a profile's turns differ from a full one's`, () => {
    it(`is subagents, accounts and most tools for Lean, tool search for Standard, nothing for Full`, () => {
        expect(profileDifferences(`lean`)).toEqual([
            `No subagents or plan mode.`,
            `Only the browsers and accounts its role names.`,
            `Tools: files, the shell and questions; the rest through shell commands.`,
        ]);
        expect(profileDifferences(`standard`)).toEqual([`No tool search: every tool is offered up front.`]);
        expect(profileDifferences(`strong`)).toEqual([]);
    });
});

describe(`what a profile gives a turn, as a role's Runs on tab draws it`, () => {
    const lit = (profile: Parameters<typeof profileChips>[0]): string[] => profileChips(profile).flatMap((chip) => (chip.on ? [chip.word] : []));

    it(`is everything for Full, short instructions and fewer notes for Standard, files and a shell for Lean`, () => {
        expect(lit(`strong`)).toEqual([`Files and shell`, `Every tool`, `Subagents`, `Computers and connections`, `Full instructions`, `Every note`]);
        expect(lit(`standard`)).toEqual([`Files and shell`, `Every tool`, `Subagents`, `Computers and connections`]);
        expect(lit(`lean`)).toEqual([`Files and shell`]);
    });

    it(`keeps every piece in its place, so a pick lights or dims it there`, () => {
        const keys = profileChips(`strong`).map((chip) => chip.key);
        expect(profileChips(`standard`).map((chip) => chip.key)).toEqual(keys);
        expect(profileChips(`lean`).map((chip) => chip.key)).toEqual(keys);
    });
});
