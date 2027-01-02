// What a reader takes away from a shared conversation: every format is written from the same entries, so what one of them
// must not lose or leak is checked on real output.
import type { SharePayload, TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { turnsOf } from "@intentic/web/models/conversations/transcript/transcript";
import { strFromU8, unzipSync } from "fflate";
import { registerViewerCatalog } from "../../i18n";
import { sharedPictures } from "../pictures";
import { recordOf } from "../record";
import { articleOf, type SavedConversation } from "./article";
import { askedLine, askedTurns, entriesOf } from "./entries";
import { fileStem, zipped } from "./files";
import { conversationMarkdown } from "./markdown";
import { dataAddress, pageInside, webPageOf } from "./page";
import { plainMarkdown, withHeadingsFrom } from "./words";
import { wordDocumentOf } from "./word";

void registerViewerCatalog();

const PNG = new Uint8Array([137, 80, 78, 71]);
const pictures = sharedPictures(new Map([[`files/3-after.png`, { url: `blob:viewer/3`, type: `image/png`, bytes: PNG }]]));

const savedOf = (messages: readonly TranscriptRow[], steps = false): SavedConversation => {
    const payload: SharePayload = { title: `Fix the build`, sharedAt: 1786372320000, detail: `everything`, read: true, messages: [...messages] };
    const turns = turnsOf(recordOf(payload));
    return { title: payload.title, facts: `2 messages`, entries: entriesOf(turns, { pictures, steps }), asked: askedTurns(turns).map((turn) => askedLine(turn, pictures)) };
};
const markdownOf = (messages: readonly TranscriptRow[], steps = false, beside?: (path: string) => string | undefined): string =>
    conversationMarkdown(savedOf(messages, steps), { beside, called: (path) => pictures.called?.(path) ?? path });
const articleFrom = (messages: readonly TranscriptRow[], steps = false): HTMLElement =>
    articleOf(savedOf(messages, steps), { picture: (path) => pictures.picture(path, `view`)?.url, called: (path) => pictures.called?.(path) ?? path });

const WORK: TranscriptRow = {
    role: `assistant`,
    text: `Fixed.`,
    thinking: `The key misses the version.`,
    tools: [
        { id: `t1`, name: `Read`, category: `read`, status: `completed`, target: `ci.yml`, content: [{ type: `text`, text: `1: secret-looking file text` }] },
        { id: `t2`, name: `Edit`, category: `edit`, status: `completed`, target: `ci.yml`, content: [{ type: `diff`, path: `ci.yml`, oldText: `key: a`, newText: `key: b` }] },
        { id: `t3`, name: `Bash`, category: `execute`, status: `completed`, target: `pnpm test`, content: [{ type: `text`, text: `\u001B[32mok\u001B[0m\n${`line\n`.repeat(200)}` }] },
    ],
};

describe(`Markdown`, () => {
    it(`names who spoke, quotes a prompt line for line, and keeps an answer's headings under its speaker`, () => {
        const text = markdownOf([
            { role: `user`, text: `why\nis it slow?` },
            { role: `assistant`, text: `# Cause\n\nThe cache.\n\nFix\n---\n\nOne line.` },
        ]);
        expect(text).toBe(
            `# Fix the build\n\n2 messages\n\n## User\n\n> why  \n> is it slow?\n\n## Agent\n\n### Cause\n\nThe cache.\n\n#### Fix\n\nOne line.\n`,
        );
    });

    // A prompt is whatever somebody pasted, and an answer may have been stopped in the middle of its code.
    it(`lets no half of a code block swallow what follows it`, () => {
        const text = markdownOf([
            { role: `user`, text: `look:\n\`\`\`\nhalf` },
            { role: `assistant`, text: `Like this:\n\n\`\`\`ts\nconst a = 1;` },
            { role: `user`, text: `thanks for that` },
        ]);
        expect(text).toContain(`> \`\`\`\n> half\n\n## Agent`);
        expect(text).toContain(`const a = 1;\n\`\`\`\n\n## User\n\n> thanks for that`);
    });

    it(`leaves the steps out with the page's, and says each in a line with only what is worth opening under it`, () => {
        const rows: readonly TranscriptRow[] = [{ role: `user`, text: `fix it please` }, WORK];
        expect(markdownOf(rows)).not.toContain(`ci.yml`);
        const text = markdownOf(rows, true);
        expect(text).toContain(`**Thinking**\n\nThe key misses the version.`);
        // What it read is the line alone.
        expect(text).toContain(`**Read** · \`ci.yml\``);
        expect(text).not.toContain(`secret-looking`);
        expect(text).toContain(`\`\`\`diff\n-key: a\n+key: b\n\`\`\``);
        // A terminal's colours are noise on paper, and its output is cut to a screenful.
        expect(text).toContain(`\`\`\`sh\npnpm test\n\`\`\`\n\n\`\`\`text\nok\n`);
        expect(text.split(`\n`).filter((line) => line === `line`)).toHaveLength(59);
        expect(text).toContain(`… 141 more lines`);
    });

    it(`points at a picture that comes along, and names one that cannot`, () => {
        const rows: readonly TranscriptRow[] = [{ role: `user`, text: `see`, attachments: [`files/3-after.png`, `files/9-gone.png`] }];
        expect(markdownOf(rows, false, (path) => path)).toContain(`> ![after](files/3-after.png)`);
        expect(markdownOf(rows)).toContain(`> *Picture: after*`);
        expect(markdownOf(rows)).not.toContain(`gone`);
    });

    it(`writes the app's own figures out as what they say`, () => {
        expect(plainMarkdown(`Sizes:\n\n\`\`\`bars\n{"title":"KB","items":[{"label":"web","value":1200},{"label":"ui","value":8,"display":"8 KB"}]}\n\`\`\``)).toBe(
            `Sizes:\n\n| KB | |\n| --- | ---: |\n| web | 1,200 |\n| ui | 8 KB |`,
        );
        expect(plainMarkdown(`\`\`\`dag\n{"nodes":[{"id":"a","label":"Build"},{"id":"b","label":"Ship"}],"edges":[{"from":"a","to":"b"}]}\n\`\`\``)).toBe(`- Build → Ship`);
        expect(plainMarkdown(`\`\`\`mermaid\ngraph LR; a-->b\n\`\`\``)).toBe(`\`\`\`mermaid\ngraph LR; a-->b\n\`\`\``);
    });

    it(`moves headings down only as far as they need to go`, () => {
        expect(withHeadingsFrom(`### Already low\n\n#### Lower`, 3)).toBe(`### Already low\n\n#### Lower`);
        expect(withHeadingsFrom(`## Two\n\n\`\`\`sh\n# a comment\n\`\`\``, 3)).toBe(`### Two\n\n\`\`\`sh\n# a comment\n\`\`\``);
    });
});

describe(`the article`, () => {
    it(`lists what was asked once there is enough of it, each leading to its place`, () => {
        const ask = (count: number): HTMLElement => articleFrom(Array.from({ length: count }, (_, index) => ({ role: `user`, text: `question ${index + 1}` })));
        expect(ask(3).querySelector(`nav`)).toBeNull();
        const long = ask(4);
        expect([...long.querySelectorAll(`nav a`)].map((link) => link.getAttribute(`href`))).toEqual([`#q1`, `#q2`, `#q3`, `#q4`]);
        expect(long.querySelector(`#q4`)?.textContent).toContain(`question 4`);
    });

    // It is opened away from the page that read it, and may be passed on.
    it(`carries no markup that acts and nothing that fetches`, () => {
        const article = articleFrom([
            { role: `user`, text: `<img src=x onerror=alert(1)>` },
            { role: `assistant`, text: `<script>alert(1)</script>\n\n[run](javascript:alert(1)) [docs](https://example.com) ![chart](https://tracker.test/p.png) [b](#b)` },
        ]);
        expect(article.querySelector(`script`)).toBeNull();
        expect(article.querySelector(`img`)).toBeNull();
        expect([...article.querySelectorAll(`a`)].map((link) => link.getAttribute(`href`))).toEqual([`https://example.com`]);
        expect(article.querySelector(`.user`)?.textContent).toContain(`<img src=x onerror=alert(1)>`);
        expect(article.textContent).toContain(`chart`);
    });

    it(`holds a code block as code, without the button it has on the page`, () => {
        const article = articleFrom([{ role: `assistant`, text: `\`\`\`ts\nconst a = "<b>";\n\`\`\`` }]);
        expect(article.querySelector(`pre > code`)?.textContent).toBe(`const a = "<b>";`);
        expect(article.querySelector(`pre`)?.dataset[`lang`]).toBe(`ts`);
        expect(article.querySelector(`button`)).toBeNull();
    });
});

describe(`the web page`, () => {
    it(`runs no script unless the agent's own pages are in it, and never reaches the network`, () => {
        const bare = webPageOf(articleFrom([{ role: `user`, text: `hello there` }]), `A </title><script>`);
        expect(bare).toContain(`<title>A &lt;/title&gt;&lt;script&gt;</title>`);
        expect(bare).not.toContain(`script-src`);
        expect(bare).not.toContain(`<script>`);
        const article = articleFrom([{ role: `user`, text: `hello there` }]);
        article.append(pageInside(`<script>draw()</script>`, `Chart`, 215));
        const paged = webPageOf(article, `Chart`);
        expect(paged).toContain(`default-src 'none'`);
        expect(paged).toContain(`sandbox="allow-scripts"`);
        expect(paged).not.toContain(`allow-same-origin`);
        expect(paged).toContain(`height: 215px`);
    });

    // Its own colours win; what it took from the chat it was shown in would stand on this page as a box.
    it(`stands an agent's page on its own background, unless that page says otherwise`, () => {
        const markup = pageInside(`<!doctype html><html><head><style>:where(:root){--background:#f4efe7}</style></head></html>`, `Chart`, 215).getAttribute(`srcdoc`) ?? ``;
        expect(markup.startsWith(`<!doctype html><html><head><style>:root { --background: #fff;`)).toBe(true);
        expect(markup).toContain(`print-color-adjust: exact`);
    });

    it(`holds its pictures`, () => {
        expect(dataAddress(PNG, `image/png`)).toBe(`data:image/png;base64,iVBORw==`);
    });
});

describe(`the Word document`, () => {
    const documentOf = (messages: readonly TranscriptRow[], steps = false): Readonly<Record<string, string>> => {
        const drawn = new Map([[`files/3-after.png`, { type: `png`, bytes: PNG, width: 1200, height: 800 } as const]]);
        const parts = unzipSync(wordDocumentOf(articleFrom(messages, steps), `Fix & build`, drawn));
        return Object.fromEntries(Object.entries(parts).map(([name, bytes]) => [name, strFromU8(bytes)]));
    };

    it(`is whole: every part is XML, and every part it names is there`, () => {
        const parts = documentOf([{ role: `user`, text: `a \u0007 bell & <tag>`, attachments: [`files/3-after.png`] }, WORK], true);
        for (const [name, text] of Object.entries(parts)) {
            if (!name.endsWith(`.png`)) {
                expect([name, new DOMParser().parseFromString(text, `application/xml`).querySelector(`parsererror`)]).toEqual([name, null]);
            }
        }
        expect(parts[`word/document.xml`]).toContain(`a  bell &amp; &lt;tag&gt;`);
        expect(parts[`word/_rels/document.xml.rels`]).toContain(`Target="media/picture1.png"`);
        expect(Object.keys(parts)).toContain(`word/media/picture1.png`);
        expect(parts[`[Content_Types].xml`]).toContain(`Extension="png"`);
        // 1200 by 800 pixels, brought down to the column and kept in shape.
        expect(parts[`word/document.xml`]).toContain(`<wp:extent cx="5760000" cy="3840000"/>`);
    });

    it(`has headings, lists that each count from their own start, tables and links of Word's own`, () => {
        const parts = documentOf([{ role: `assistant`, text: `## Plan\n\n1. one\n2. two\n\nthen\n\n5. five\n\n- dot\n\n| a | b |\n| --- | ---: |\n| x | 1 |\n\n[docs](https://example.com/?a=1&b=2)` }]);
        const text = parts[`word/document.xml`] ?? ``;
        expect(text).toContain(`<w:pStyle w:val="Heading2"/>`);
        expect(text.match(/<w:numId w:val="\d+"\/>/gu)).toEqual([`<w:numId w:val="1"/>`, `<w:numId w:val="1"/>`, `<w:numId w:val="2"/>`, `<w:numId w:val="3"/>`]);
        expect(parts[`word/numbering.xml`]).toContain(`<w:num w:numId="2"><w:abstractNumId w:val="2"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="5"/>`);
        expect(text).toContain(`<w:tbl>`);
        expect(text).toContain(`<w:jc w:val="right"/>`);
        expect(parts[`word/_rels/document.xml.rels`]).toContain(`Target="https://example.com/?a=1&amp;b=2" TargetMode="External"`);
    });

    it(`keeps the lines of a prompt and of code`, () => {
        const text = documentOf([
            { role: `user`, text: `first\nsecond` },
            { role: `assistant`, text: `\`\`\`\none\n\ttwo\n\`\`\`` },
        ])[`word/document.xml`];
        expect(text).toContain(`first</w:t><w:br/><w:t xml:space="preserve">second`);
        expect(text).toContain(`one</w:t><w:br/><w:tab/><w:t xml:space="preserve">two`);
    });
});

describe(`a file's name`, () => {
    it(`is the title, without what a system refuses in one`, () => {
        expect(fileStem(`Fix: a/b "now"?\n`, `Conversation`)).toBe(`Fix a b now`);
        expect(fileStem(`  ..  `, `Conversation`)).toBe(`Conversation`);
        expect(fileStem(`👩‍💻`.repeat(60), `Conversation`).length).toBeLessThan(200);
        expect([...fileStem(`ż`.repeat(200), `Conversation`)]).toHaveLength(80);
    });

    it(`stands in the archive beside the files it points at`, () => {
        expect(Object.keys(unzipSync(zipped([{ name: `a.md`, bytes: PNG }, { name: `files/3-after.png`, bytes: PNG }])))).toEqual([`a.md`, `files/3-after.png`]);
    });
});
