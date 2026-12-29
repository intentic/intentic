import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { hookMoment, moduleSentence } from "./hookSet.js";
import { messages } from "./i18n.js";
import { manifest } from "./manifest.js";

await registerExtensionMessages(extensionIdOf(manifest), messages);

// The card's own words come from these: what a yes would let a plugin do, and how much one yes covers.

it(`names a module's powers in one sentence, and never a power its lists do not show`, () => {
    const calls = [`$.http.fetch`, `$.fs.write`, `$.process.spawn`, `$.env.get`, `$.fs.read`, `$.ui.status`];
    const all = moduleSentence({ path: `./register.ts`, hooks: [`tool.call{tool=Bash}`, `prompt.compose`, `session.start`], calls });
    expect(all).toMatch(/starts programs, makes network requests/u);
    expect(moduleSentence({ path: `./register.ts`, hooks: [`ui.render{component=AbovePrompt}`], calls: [`$.ui.status`] })).not.toContain(`:`);
    expect(moduleSentence({ path: `./register.ts`, hooks: [], calls: [], unreadable: `it does not parse` })).toContain(`it does not parse`);
});

it(`says when a project's MCP server starts, by its name`, () => {
    expect(hookMoment({ source: `project`, event: `McpServer`, matcher: `my db`, type: `stdio`, run: `node ./db.js` })).toBe(`When a turn starts: MCP server my db`);
});
