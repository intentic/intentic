import "@intentic/testing/dom";
import { linesOf, markOf, piecesOf, type Told } from "./lines.js";
import { written } from "./marks.js";

const told: Told = { to: `en`, from: `de` };

/** Each line of `html` as it is sent. */
const lines = (html: string, whose = told): string[] => {
    document.body.innerHTML = html;
    return [...linesOf(document.body, whose)].flatMap((line) => {
        if (line === undefined) {
            return [];
        }
        const { pieces, elements } = piecesOf(line, whose);
        return [written(pieces, (of) => markOf(elements[of]!, whose)).trim()];
    });
};

afterEach(() => {
    document.body.innerHTML = ``;
});

test(`a paragraph is one line, with marks for the links and the stress in it`, () => {
    expect(lines(`<p>Der <a href="/b">Bundestag</a> hat\n   <b>gestern</b> <!-- x -->beschlossen.</p><p>Und dann?</p>`)).toEqual([
        `Der <i x="0">Bundestag</i> hat <i x="1">gestern</i> beschlossen.`,
        `Und dann?`,
    ]);
});

test(`a menu's links and the parts of a card are lines of their own, and words split over several are one`, () => {
    expect(lines(`<nav><a>Politik</a> <a>Sport</a> | <a><span>Kultur</span></a></nav>`)).toEqual([`Politik`, `Sport`, `Kultur`]);
    expect(lines(`<a><span style="display:block">Wohnen</span><span style="display:block">Ein Gesetz</span></a>`)).toEqual([`Wohnen`, `Ein Gesetz`]);
    expect(lines(`<div><span>Danke </span><a>@anna</a><span> für den Hinweis</span></div>`)).toEqual([
        `<i x="0">Danke </i><i x="1">@anna</i><i x="2"> für den Hinweis</i>`,
    ]);
    expect(lines(`Erste Zeile<br>zweite Zeile<br><br><p>Absatz</p>`)).toEqual([`Erste Zeile`, `zweite Zeile`, `Absatz`]);
});

test(`code, what is typed and what is not to be translated stay, and a name among words is read with them`, () => {
    expect(lines(`<p>Mit <code>npm i</code> geht es <span translate="no">Los GmbH</span>.</p>`)).toEqual([
        `Mit <img x="0"> geht es <i x="1">Los GmbH</i>.`,
    ]);
    expect(
        lines(
            `<pre>let a</pre><script>var b</script><style>a{}</style><textarea>Text hier</textarea><div contenteditable>Mein Text</div><p class="notranslate">Marke</p>`,
        ),
    ).toEqual([]);
    expect(lines(`<p>Bild <img src="a.png"> hier</p>`)).toEqual([`Bild <img x="0"> hier`]);
});

test(`a part in another language is left where the page says its own truly`, () => {
    const html = `<p lang="fr">Bonjour tout le monde</p><p lang="en">Hello there</p><p lang="de-AT">Guten Tag</p>`;
    expect(lines(html)).toEqual([`Guten Tag`]);
    expect(lines(html, { to: `en`, from: undefined })).toEqual([`Bonjour tout le monde`, `Guten Tag`]);
});

test(`words under an open shadow root are found`, () => {
    document.body.innerHTML = `<my-card></my-card>`;
    const root = document.querySelector(`my-card`)!.attachShadow({ mode: `open` });
    root.innerHTML = `<p>Im Schatten</p>`;
    const found = [...linesOf(document.body, told)].flatMap((line) => line?.nodes.map((node) => node.textContent) ?? []);
    expect(found).toEqual([`Im Schatten`]);
});
