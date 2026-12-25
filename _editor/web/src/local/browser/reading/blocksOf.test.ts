import "@intentic/testing/dom";
import { addressOf, blocksOf } from "./blocksOf";
import type { Block } from "./readingDoc";

const AT = `https://harbour.example/tides/today`;
const blocks = (html: string): readonly Block[] => blocksOf(new DOMParser().parseFromString(html, `text/html`).body, AT);

it(`takes words, marks and links, and writes addresses out in full`, () => {
    expect(blocks(`<p>High   water <b>at <i>six</i></b>, <a href="../ports#north">see</a>.</p>`)).toEqual([
        {
            kind: `paragraph`,
            of: [
                `High water `,
                { kind: `strong`, of: [`at `] },
                { kind: `strong`, of: [{ kind: `em`, of: [`six`] }] },
                `, `,
                { kind: `link`, url: `https://harbour.example/ports#north`, of: [`see`] },
                `.`,
            ],
        },
    ]);
});

it(`brings in nothing of a site's that runs, and no address that does`, () => {
    const made = blocks(
        `<p onclick="x()">Read<script>x()</script><style>p{}</style> <a href="javascript:x()">this</a></p><button>Buy</button><img src="javascript:x()"><iframe src="data:text/html,x"></iframe>`,
    );
    expect(made).toEqual([{ kind: `paragraph`, of: [`Read this`] }]);
    expect([`javascript:x()`, `data:text/html,x`, `file:///etc/passwd`, `intentic://open`].map((url) => addressOf(url, AT))).toEqual([undefined, undefined, undefined, undefined]);
});

it(`ends a paragraph at a part that stands apart, and at two breaks in a row`, () => {
    const lines = blocks(`one<br>still one<br><br>two<div>three</div>four`).map((block) => (block.kind === `paragraph` ? block.of : block.kind));
    expect(lines).toEqual([[`one`, { kind: `break` }, `still one`], [`two`], [`three`], [`four`]]);
});

it(`keeps lists in lists, their numbers, quotes and lines between`, () => {
    expect(blocks(`<ol start="3"><li>a<ul><li>b</li></ul></li><li></li></ol><blockquote><p>q</p></blockquote><hr>`)).toEqual([
        {
            kind: `list`,
            ordered: true,
            start: 3,
            items: [
                [
                    { kind: `paragraph`, of: [`a`] },
                    { kind: `list`, ordered: false, start: 1, items: [[{ kind: `paragraph`, of: [`b`] }]] },
                ],
            ],
        },
        { kind: `quote`, of: [{ kind: `paragraph`, of: [`q`] }] },
        { kind: `rule` },
    ]);
});

it(`keeps code as it was written, with the language its site names`, () => {
    expect(blocks(`<pre class="highlight"><code class="language-JS">const a = 1;\n  b();\n</code></pre>`)).toEqual([{ kind: `code`, text: `const a = 1;\n  b();`, lang: `js` }]);
});

it(`takes the largest of a picture's sizes, one a script would have brought in, and none too small to see`, () => {
    const pictures = blocks(
        `<figure><img srcset="/s.png 300w, /l.png 900w" alt="The quay"><figcaption>At <b>noon</b></figcaption></figure><img data-src="/late.png" width="640" height="480"><img src="/count.gif" width="1" height="1">`,
    );
    expect(pictures).toEqual([
        { kind: `picture`, picture: { url: `https://harbour.example/l.png`, alt: `The quay` }, caption: [`At `, { kind: `strong`, of: [`noon`] }] },
        { kind: `picture`, picture: { url: `https://harbour.example/late.png`, alt: ``, width: 640, height: 480 }, caption: [] },
    ]);
});

it(`leaves a picture as low as a line in it`, () => {
    expect(blocks(`<p>so <img src="/x.svg" alt="x²" height="18"> is</p>`)).toEqual([
        { kind: `paragraph`, of: [`so `, { kind: `glyph`, url: `https://harbour.example/x.svg`, alt: `x²`, height: 18 }, ` is`] },
    ]);
});

it(`reads a table as one, and one that only lays its page out as what is in it`, () => {
    expect(blocks(`<table><thead><tr><th>Port</th><th>Time</th></tr></thead><tr><td>North</td><td><a href="/n">06:12</a></td></tr></table>`)).toEqual([
        { kind: `table`, head: [[`Port`], [`Time`]], rows: [[[`North`], [{ kind: `link`, url: `https://harbour.example/n`, of: [`06:12`] }]]] },
    ]);
    expect(blocks(`<table><tr><td><h2>Port</h2></td><td>North</td></tr></table>`).map(({ kind }) => kind)).toEqual([`heading`, `paragraph`]);
});

it(`says of a film where it is watched`, () => {
    expect(blocks(`<iframe src="https://www.youtube.com/embed/abc-1?rel=0" title="A day"></iframe>`)).toEqual([
        { kind: `media`, url: `https://www.youtube.com/watch?v=abc-1`, title: `A day` },
    ]);
});

it(`remembers what a link names each part by`, () => {
    expect(blocks(`<h2 id="datum"><a name="old"></a>The datum</h2>`)).toEqual([{ kind: `heading`, level: 2, of: [`The datum`], ids: [`datum`] }]);
});
