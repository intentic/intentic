import { drillMention, fileMention, mentionQueryAt, parseMentionToken, replaceMention } from "./useMentions";

// The caret stands at `|`.
const at = (marked: string): [string, number] => [marked.replace(`|`, ``), marked.indexOf(`|`)];

it.each([
    [`fix @src/ap|`, { start: 4, query: `src/ap` }],
    [`@re|`, { start: 0, query: `re` }],
    [`fix @|`, { start: 4, query: `` }],
    [`run @model:son|`, { start: 4, query: `model:son` }],
    // Mid-word, or a token the caret has left.
    [`mail me@example.com|`, undefined],
    [`fix @src/app.ts now|`, undefined],
    [`no mention here|`, undefined],
])(`finds the token at the caret of %s`, (marked, mention) => {
    expect(mentionQueryAt(...at(marked))).toEqual(mention);
});

// Only an exact keyword before a colon drills; `persona:` is what fingers remember for a role.
it.each([
    [`role:`, `role`, ``],
    [`model:son`, `model`, `son`],
    [`persona:in`, `role`, `in`],
    [`roles`, undefined, `roles`],
    [`Model:x`, undefined, `Model:x`],
    [`scope/pkg:test:`, undefined, `scope/pkg:test:`],
] as const)(`reads %s as kind %s, searching "%s"`, (token, kind, query) => {
    expect(parseMentionToken(token)).toEqual({ kind, query });
});

it.each([
    [`fix @ap| please`, fileMention(`src/app.ts`), `fix @src/app.ts | please`],
    [`@|`, drillMention(`model`), `@model:|`],
    // A picked setting leaves no text, nor the space it would double.
    [`fix @int| please`, ``, `fix |please`],
    [`@int|`, ``, `|`],
    [`fix @int|`, ``, `fix |`],
    [`@int| please`, ``, `|please`],
])(`rewrites %s with "%s"`, (marked, replacement, result) => {
    const [text, caret] = at(marked);
    const [after, moved] = at(result);
    expect(replaceMention(text, mentionQueryAt(text, caret)!, caret, replacement)).toEqual({ text: after, caret: moved });
});
