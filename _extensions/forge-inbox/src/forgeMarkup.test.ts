import "@intentic/testing/dom";
import { forgeMarkup, picturesOf } from "./forgeMarkup";

// What a stranger's words come to once the markdown engine has made a document of them and this has gone over it.

const PAGE = `https://github.com/acme/shop-web/issues/212`;
const drawn = (html: string, pictures = false): DocumentFragment => {
    const page = document.createElement(`template`);
    page.innerHTML = html;
    forgeMarkup({ page: PAGE, pictures, pictureWord: `Picture` })(page.content);
    return page.content;
};
const linksOf = (fragment: DocumentFragment): (string | null)[][] => [...fragment.querySelectorAll(`a`)].map((link) => [link.textContent, link.href]);

test(`a document keeps its shape: lists, code, tables, task boxes and folded parts`, () => {
    const box = drawn(
        `<h3>Steps</h3><ol start="2"><li>Add <code>one</code></li></ol><input type="checkbox" checked=""><table><tr><td align="right" data-md-col="number">2</td></tr></table><details open=""><summary>Notes</summary></details><pre data-md-code="0"></pre><div class="md-frontmatter"></div>`,
    );
    const parts = [`h3`, `ol[start="2"] > li > code`, `input[checked][disabled]`, `td[align="right"][data-md-col]`, `details[open] > summary`, `pre[data-md-code="0"]`, `div.md-frontmatter`];
    expect(parts.filter((part) => box.querySelector(part) === null)).toEqual([]);
});

test(`nothing brings a look, a field or an address of its own to the board`, () => {
    const box = drawn(
        `<style>body{display:none}</style><div class="fixed inset-0 md-x" style="position:fixed" id="app" name="x">Hello</div><dialog open="">Approved</dialog><button>Merge</button><input type="password"><svg></svg><video src="https://spy.example/v"></video><table background="https://spy.example/y"><tr><td>1</td></tr></table><img srcset="https://spy.example/z 2x" src="https://img.example/a.png">`,
        true,
    );
    expect(box.querySelectorAll(`style, dialog, button, input, svg, video, [class], [style], [id], [name], [background], [srcset]`)).toHaveLength(0);
    expect(box.textContent).toBe(`Hello1`);
});

test(`a link leaves for the forge it was written on, in a tab of its own; one that goes nowhere is its words`, () => {
    const box = drawn(`<a href="../blob/main/a.md">docs</a> <a href="https://example.com">out</a> <a href="/acme">top</a> <a href="ftp://x/y">bad</a> <a>none</a>`);
    expect(linksOf(box)).toEqual([
        [`docs`, `https://github.com/acme/shop-web/blob/main/a.md`],
        [`out`, `https://example.com/`],
        [`top`, `https://github.com/acme`],
    ]);
    expect(box.querySelectorAll(`a[target="_blank"][rel="noopener noreferrer nofollow"]`)).toHaveLength(3);
    expect(box.textContent).toBe(`docs out top bad none`);
});

test(`a stranger's picture is a link to it, never fetched; one from somebody who writes to the repository is drawn`, () => {
    const html = `<img src="https://img.example/a.png" alt="The NaN"><img src="https://img.example/b.png"><a href="https://ci.example"><img src="https://img.example/c.svg" alt="build"></a>`;
    const strange = drawn(html);
    expect(strange.querySelectorAll(`img`)).toHaveLength(0);
    expect(linksOf(strange)).toEqual([
        [`Picture: The NaN`, `https://img.example/a.png`],
        [`Picture`, `https://img.example/b.png`],
        [`build`, `https://ci.example/`],
    ]);
    expect(drawn(html, true).querySelectorAll(`img[referrerpolicy="no-referrer"]`)).toHaveLength(3);
    expect([{ own: true }, { own: false, association: `MEMBER` }, { own: false, association: `CONTRIBUTOR` }, { own: false }].map((by) => picturesOf(by))).toEqual([true, true, false, false]);
});
