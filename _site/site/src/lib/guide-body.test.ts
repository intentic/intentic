import { expect, test } from "bun:test";
import { guideBody } from "./guide-body";

test("a guide's title and first sentence are the page's, and its links lead to pages", () => {
    const html = '<h1 id="a">Choose a model</h1>\n<p>When one is slow.</p>\n<p>See <a href="roles.md#pick">roles</a> and <a href="https://x.dev/a.md">x</a>.</p>';
    expect(guideBody(html)).toBe('<p>See <a href="/docs/roles/#pick">roles</a> and <a href="https://x.dev/a.md">x</a>.</p>');
});

test("what follows the first sentence stays on the page", () => {
    expect(guideBody("<h1>Fix a sandbox</h1>\n<p>Get it running again. Your files stay. All of them.</p>\n<h2>Check</h2>")).toBe("<p>Your files stay. All of them.</p>\n<h2>Check</h2>");
});

test("a link to a file of the repository leads to it on GitHub", () => {
    expect(guideBody('<h1>Build</h1>\n<p>It builds.</p>\n<p>See <a href="../../_hosts/os/README.md#games">the system</a>.</p>')).toBe(
        '<p>See <a href="https://github.com/intentic/intentic/blob/main/_hosts/os/README.md#games">the system</a>.</p>',
    );
});
