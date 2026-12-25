import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { messages } from "./i18n";
import { manifest } from "./manifest";
import { destinationOf, isReply, limitOf, postEdit, postsATitle } from "./postText";

await registerExtensionMessages(extensionIdOf(manifest), messages);

describe("limitOf", () => {
    const declared = new Map([
        [`x`, { name: `X`, messageLimit: 280 }],
        [`whatsapp`, { name: `WhatsApp`, messageLimit: 65_536 }],
        [`reddit`, { name: `Reddit` }],
    ]);
    const older = new Map([[`x`, { name: `X` }]]);

    it.each([
        // The limit is the one the platform's own card declares, and no cap for a card without one.
        [`x`, declared, 280],
        [`X`, declared, 280],
        [`whatsapp`, declared, 65_536],
        [`reddit`, declared, undefined],
        [`constructor`, declared, undefined],
        // Once any card declares a limit, a platform none of them names has no cap, whatever the old table said.
        [`bluesky`, declared, undefined],
        // A daemon whose cards declare none (before extension API 2.54.0) is counted by the table it was counted by.
        [`x`, older, 280],
        [`bluesky`, older, 300],
        [`some-new-network`, older, undefined],
        [`constructor`, new Map(), undefined],
    ])("%s", (platform, cards, limit) => {
        expect(limitOf(platform, cards)).toBe(limit);
    });
});

// `title` is the agent's note, not a headline, on a platform with no titles and on any reply.
it.each([
    [`reddit`, `r/webdev`, true, false],
    [`youtube`, undefined, true, false],
    [`x`, undefined, false, false],
    [`discord`, `#releases`, false, false],
    [`reddit`, `https://www.reddit.com/r/ClaudeAI/comments/1vibxas/i_could_never_tell/`, false, true],
])("a post on %s to %s: a headline %p, a reply %p", (platform, target, headline, reply) => {
    expect(postsATitle(platform, target)).toBe(headline);
    expect(isReply(target)).toBe(reply);
});

const REDDIT = `https://www.reddit.com/r/mcp/comments/1abc23`;
it.each([
    [`r/webdev`, `r/webdev`, undefined],
    [`@ada@hachyderm.io`, `@ada@hachyderm.io`, undefined],
    [`${REDDIT}/some_slug`, `r/mcp`, `reply in`],
    [`${REDDIT}/some_slug/?context=3`, `r/mcp`, `reply in`],
    [`https://old.reddit.com/r/webdev/comments/abc/title/`, `r/webdev`, `reply in`],
    // One more URL segment means replying to a comment, not the thread, in both of reddit's permalink shapes.
    [`${REDDIT}/some_slug/kx9y8z7/`, `r/mcp`, `reply to a comment in`],
    [`${REDDIT}/comment/kx9y8z7/`, `r/mcp`, `reply to a comment in`],
    [`https://www.youtube.com/watch?v=abc`, `youtube.com`, `reply on`],
    // Starts with "http" and still isn't a URL: shown as written rather than swallowed.
    [`https://`, `https://`, undefined],
])("the destination of %s", (target, label, verb) => {
    expect(destinationOf(target)).toEqual(verb === undefined ? { label } : { label, verb, href: target });
});

describe("postEdit", () => {
    const reply = { platform: `reddit`, target: `${REDDIT}/slug/`, title: `Reply on r/mcp — why`, content: `as written` };
    const article = { platform: `reddit`, target: `r/webdev`, title: `Ship it on Friday`, content: `as written` };

    // The editor has no box for a reply's note, so saving a title back would post an empty headline.
    it("never touches a title the platform does not publish", () => {
        expect(postEdit(reply, { content: `rewritten`, title: `` })).toEqual({ content: `rewritten` });
        expect(postEdit(reply, { content: `as written`, title: `something else` })).toBeUndefined();
    });

    it("carries a published headline, trimmed, and is no save when nothing changed", () => {
        expect(postEdit(article, { content: `as written`, title: `  Ship it on Monday  ` })).toEqual({ content: `as written`, title: `Ship it on Monday` });
        expect(postEdit(article, { content: `as written`, title: `Ship it on Friday` })).toBeUndefined();
    });
});
