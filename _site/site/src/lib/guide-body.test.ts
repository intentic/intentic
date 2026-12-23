import { expect, test } from "bun:test";
import { guideBody } from "./guide-body";

test("a guide's title and first sentence are the page's, and its links lead to pages", () => {
    const html = '<h1 id="a">Choose a model</h1>\n<p>When one is slow.</p>\n<p>See <a href="roles.md#pick">roles</a> and <a href="https://x.dev/a.md">x</a>.</p>';
    expect(guideBody(html)).toBe('<p>See <a href="/docs/roles/#pick">roles</a> and <a href="https://x.dev/a.md">x</a>.</p>');
});
