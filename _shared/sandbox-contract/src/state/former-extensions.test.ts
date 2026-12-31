import { RolePowersSchema } from "../schemas/roles.js";
import { ToolCeilingSchema } from "../schemas/tool-ceiling.js";
import { extensionNow, formerIdsOf } from "./former-extensions.js";

/* What an id from before two extensions became one still opens. */

test(`an id reads as the extension it is part of now, and any other as itself`, () => {
    expect(extensionNow(`intentic.operations`)).toBe(`intentic.problems`);
    expect(extensionNow(`intentic.problems`)).toBe(`intentic.problems`);
    expect(extensionNow(`constructor`)).toBe(`constructor`);
    expect(formerIdsOf(`intentic.problems`)).toEqual([`intentic.product-health`, `intentic.operations`]);
    expect(formerIdsOf(`intentic.pipelines`)).toEqual([]);
});

test.each([[`an access`, ToolCeilingSchema], [`a role`, RolePowersSchema]] as const)(`%s that names either keeps the tools of the one they became, once`, (_what, schema) => {
    expect(schema.parse({ extensions: [`intentic.product-health`, `intentic.pipelines`, `intentic.operations`] }).extensions).toEqual([`intentic.problems`, `intentic.pipelines`]);
    expect(schema.parse({ extensions: [] }).extensions).toEqual([]);
    expect(schema.parse({}).extensions).toBeUndefined();
});
