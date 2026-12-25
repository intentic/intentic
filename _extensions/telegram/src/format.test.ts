import { toTelegramHtml } from "./format.js";

// An agent's Markdown as Telegram's HTML: Telegram refuses a message whose tags do not balance, or that carries a stray one.
test.each([
    [
        "**Fixed**: the _guard_ in `a < b && c` was ~~wrong~~ backwards, see [the PR](https://github.com/x/y/pull/1).",
        '<b>Fixed</b>: the <i>guard</i> in <code>a &lt; b &amp;&amp; c</code> was <s>wrong</s> backwards, see <a href="https://github.com/x/y/pull/1">the PR</a>.',
    ],
    ["set max_retry_count to 2*3*4", "set max_retry_count to 2*3*4"],
    ["Run:\n```ts\nconst a = 1 < 2 && **b**;\n```\nThen done.", 'Run:\n<pre><code class="language-ts">const a = 1 &lt; 2 &amp;&amp; **b**;</code></pre>\nThen done.'],
    ["```\nplain\n```", "<pre>plain</pre>"],
    ["## What changed\n- the guard\n  - nested\n> first\n> second\nafter", "<b>What changed</b>\n• the guard\n  • nested\n<blockquote>first\nsecond</blockquote>\nafter"],
    ["<script>alert(1)</script> & <b>", "&lt;script&gt;alert(1)&lt;/script&gt; &amp; &lt;b&gt;"],
])("%s", (markdown, html) => {
    expect(toTelegramHtml(markdown)).toBe(html);
});
