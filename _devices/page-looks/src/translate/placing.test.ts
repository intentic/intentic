import "@intentic/testing/dom";
import { linesOf, piecesOf, type Told } from "./lines.js";
import { read } from "./marks.js";
import { Placed } from "./placing.js";

const told: Told = { to: `en`, from: `de` };

const placed = (html: string, made: string): { readonly box: HTMLElement; readonly line: Placed } => {
    document.body.innerHTML = `<p>${html}</p>`;
    const line = [...linesOf(document.body, told)].find((one) => one !== undefined)!;
    return { box: document.querySelector(`p`)!, line: new Placed(line, read(made), piecesOf(line, told).elements, told) };
};

afterEach(() => {
    document.body.innerHTML = ``;
});

test(`links and stress go with their words, the same ones as before, and back`, () => {
    const html = `Der <a href="/b">Bundestag</a> hat das <b>Gesetz</b> <i><a href="/c">angenommen</a></i>.`;
    document.body.innerHTML = `<p>${html}</p>`;
    const [link, law] = document.querySelectorAll(`a, b`);
    const line = [...linesOf(document.body, told)].find((one) => one !== undefined)!;
    const { elements } = piecesOf(line, told);
    const heard = jest.fn();
    link!.addEventListener(`click`, heard);
    const made = new Placed(line, read(`The <i x="0">Bundestag</i> has <i x="2"><i x="3">passed</i></i> the <i x="1">law</i>.`), elements, told);
    const box = document.querySelector(`p`)!;
    expect(box.innerHTML).toBe(`The <a href="/b">Bundestag</a> has <i><a href="/c">passed</a></i> the <b>law</b>.`);
    expect([...box.querySelectorAll(`a, b`)][0]).toBe(link!);
    expect(box.querySelector(`b`)).toBe(law as HTMLElement);
    link!.dispatchEvent(new Event(`click`));
    expect(heard).toHaveBeenCalledTimes(1);
    made.undo();
    expect(box.innerHTML).toBe(html);
    expect(box.childNodes).toHaveLength(7);
});

test(`what came is text and nothing else`, () => {
    const { box } = placed(`Guten <b>Tag</b>`, `&lt;img src=x onerror=alert(1)&gt; <i x="0"><script>alert(2)</script></i>`);
    expect(box.querySelectorAll(`*`)).toHaveLength(1);
    expect(box.textContent).toBe(`<img src=x onerror=alert(1)> <script>alert(2)</script>`);
});

test(`a link whose words went nowhere, or are there twice, is there once and has words`, () => {
    const lost = placed(`Das <a href="/a">Haus</a> brennt`, `Fire!`);
    expect(lost.box.innerHTML).toBe(`Fire!<a href="/a">Haus</a>`);
    lost.line.undo();
    expect(lost.box.innerHTML).toBe(`Das <a href="/a">Haus</a> brennt`);
    const twice = placed(`Er <a href="/a">sagte ab</a> heute`, `He <i x="0">called</i> it <i x="0">off</i> today`);
    expect(twice.box.innerHTML).toBe(`He <a href="/a">called</a> it off today`);
    // An element in the second half that is nowhere else is kept, with the first.
    const nested = placed(`<b>a <u>b</u></b> und mehr`, `<i x="0">x</i> and <i x="0"><i x="1">y</i></i>`);
    expect(nested.box.innerHTML).toBe(`<b>x <u>y</u></b> and `);
});

test(`the number of a note stays as it is, right at its word, and what is raised with letters is translated`, () => {
    const html = `Er wurde 1885<sup><a href="#1"><i>[</i>3<i>]</i></a></sup> erbaut.`;
    const { box, line } = placed(html, `It was built in 1885 <i x="0">[ 3 ]</i>.`);
    expect(box.innerHTML).toBe(`It was built in 1885<sup><a href="#1"><i>[</i>3<i>]</i></a></sup>.`);
    line.undo();
    expect(box.innerHTML).toBe(html);
    expect(placed(`Der 2<sup>te</sup> Weg`, `The 2 <i x="0">nd</i> way`).box.innerHTML).toBe(`The 2<sup>nd</sup> way`);
    // One that stands apart goes on doing so.
    expect(placed(`Siehe <sup>1</sup> oben`, `See <i x="0">1</i> above`).box.innerHTML).toBe(`See <sup>1</sup> above`);
});

// As the real models leave them.
test.each([
    [
        `Der Befehl <code>git push</code> überschreibt alles.`,
        `The command <img x="0">overwrites everything.`,
        `The command <code>git push</code> overwrites everything.`,
    ],
    [`Es gibt <code>null</code> zurück.`, `It returns<img x="0">.`, `It returns <code>null</code>.`],
    [`Der Befehl <code>ls</code> zeigt es.`, `コマンド<img x="0">は表示します。`, `コマンド<code>ls</code>は表示します。`],
    [
        `灯台は<i lang="en">lighthouse</i>）施設`,
        `A lighthouse is <i x="0">lighthouse</i>a facility`,
        `A lighthouse is <i lang="en">lighthouse</i> a facility`,
    ],
    [`<svg></svg>Speichern`, `<img x="0">Save`, `<svg></svg>Save`],
    [`Zu <a href="/h">Häfen</a>; sie`, `To <i x="0"></i>harbours; they`, `To <a href="/h">harbours</a>; they`],
    [`Zu <a href="/h">Häfen</a> hin`, `<i x="0"></i>港へ`, `<a href="/h">Häfen</a>港へ`],
    [`Von <b translate="no">Los GmbH</b> hier`, `From <i x="0">Lots</i> <i x="0">Ltd</i>here`, `From <b translate="no">Los GmbH</b> here`],
    [`Von <b translate="no">Los GmbH</b> hier`, `From <i x="0"></i>Los GmbH here`, `From <b translate="no">Los GmbH</b> here`],
])(`%s: what has no words stands apart, and a word lost right behind its link is the link's`, (html, made, is) => {
    expect(placed(html, made).box.innerHTML).toBe(is);
});

test(`code keeps what it says, whatever became of it, and a mark of an element that is not there is none`, () => {
    const { box } = placed(`Mit <code>npm i</code> geht es`, `It works with <i x="0">NPM I</i><i x="9">!</i>`);
    expect(box.innerHTML).toBe(`It works with <code>npm i</code>`);
});

test(`what the page keeps its place by stays where it was`, () => {
    const { box, line } = placed(`<!--a-->Guten <b>Tag</b><!--c--> allen<!--d-->`, `<i x="0">Hello</i> everyone`);
    expect(box.innerHTML).toBe(`<!--a--><b>Hello</b><!--c--> everyone<!--d-->`);
    line.undo();
    expect(box.innerHTML).toBe(`<!--a-->Guten <b>Tag</b><!--c--> allen<!--d-->`);
});

test(`what the page wrote since is not undone`, () => {
    const { box, line } = placed(`Guten <b>Tag</b> allen`, `Hello <i x="0">day</i> all`);
    box.querySelector(`b`)!.firstChild!.nodeValue = `Abend`;
    box.append(`!`);
    line.undo();
    expect(box.innerHTML).toBe(`Guten <b>Abend</b> allen!`);
});
