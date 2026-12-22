import { choiceLabel } from "../harness-facts.js";

// A harness's own default read "Default (recommended)" on every card (2026-12-22), with the model only in its description.
describe(`what a harness's own default is called`, () => {
    const listed = [
        { value: `opus`, name: `Opus 5.5`, description: `Opus 5.5 · Best for everyday, complex tasks` },
        { value: `sonnet`, name: `Sonnet 5.5`, description: `Sonnet 5.5 · Efficient for routine tasks` },
    ];
    const called = (description: string | undefined, name = `Default (recommended)`): string => {
        const choice = description === undefined ? { value: `default`, name } : { value: `default`, name, description };
        return choiceLabel(choice, [choice, ...listed]);
    };

    it(`is the model it stands for, a family told as the one release listed under it`, () => {
        expect(called(`Opus`)).toBe(`Opus 5.5 (default)`);
        expect(called(`Opus 5.5 · Most capable for complex work`)).toBe(`Opus 5.5 (default)`);
        expect(called(`Use the default model (currently Sonnet 5.5) · $2/$10 per Mtok`)).toBe(`Sonnet 5.5 (default)`);
        expect(called(`Haiku`)).toBe(`Haiku (default)`);
    });

    it(`stays the harness's own word where it does not say which model that is`, () => {
        expect(called(undefined)).toBe(`Default (recommended)`);
        expect(called(`Whatever your plan makes the best choice`)).toBe(`Default (recommended)`);
        expect(called(`Opus`, `Opus 5.5`)).toBe(`Opus 5.5`);
    });
});
