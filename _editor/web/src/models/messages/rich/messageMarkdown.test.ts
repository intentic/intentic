// Needs jsdom: the pass works on the sanitized DOM, and DOMPurify needs a real document to build it.
import "@intentic/testing/dom";
import { renderMarkdown } from "@intentic/ui/markdown";
import { fileNamed, messageDecorator, outwardLink, picturesNamed, plainLine, shapeOf, writesMarkdown } from "./messageMarkdown";

const render = (source: string, options?: Parameters<typeof messageDecorator>[0]): HTMLElement => {
    const holder = document.createElement(`div`);
    holder.innerHTML = renderMarkdown(source, messageDecorator(options));
    return holder;
};

describe(`a contact's words as markdown`, () => {
    it(`draws what markdown writes`, () => {
        const drawn = render(`## Churn\n\n**Pro** jumped by \`3.7\` points:\n\n- week one\n- week two\n\n| plan | rate |\n|---|---|\n| pro | 9.5% |`);
        expect(drawn.querySelector(`h2`)?.textContent).toBe(`Churn`);
        expect(drawn.querySelector(`strong`)?.textContent).toBe(`Pro`);
        expect(drawn.querySelectorAll(`li`)).toHaveLength(2);
        expect(drawn.querySelectorAll(`td`)).toHaveLength(2);
    });

    it(`keeps nothing of the HTML a message carries but its words`, () => {
        const drawn = render(
            `<div class="fixed inset-0 z-50 md-frontmatter" style="background:url(https://evil.example/beacon)" onclick="x()">over the app</div>\n\n<style>p{display:none}</style>\n\n<section><font color="red">loud</font></section>`,
        );
        const box = drawn.querySelector(`div`);
        expect(box?.getAttribute(`class`)).toBe(`md-frontmatter`);
        expect(box?.hasAttribute(`style`)).toBe(false);
        expect(box?.hasAttribute(`onclick`)).toBe(false);
        expect(drawn.querySelector(`style, section, font`)).toBeNull();
        expect(drawn.textContent).toContain(`loud`);
        expect(drawn.textContent).not.toContain(`display:none`);
    });

    it(`leaves a task list's boxes checked or not, and never pressable`, () => {
        const drawn = render(`- [x] done\n- [ ] open\n\n<input type="text" value="typed">`);
        const boxes = [...drawn.querySelectorAll(`input`)];
        expect(boxes).toHaveLength(2);
        expect(boxes.every((box) => box.disabled && box.type === `checkbox`)).toBe(true);
    });

    it(`fetches no picture: one with an address becomes a link to it`, () => {
        const drawn = render(`![a chart](https://evil.example/pixel.png) and <img src="https://evil.example/2.png"> and ![](data:image/png;base64,AAAA)`);
        expect(drawn.querySelector(`img`)).toBeNull();
        const links = [...drawn.querySelectorAll(`a`)];
        expect(links.map((link) => link.getAttribute(`href`))).toEqual([`https://evil.example/pixel.png`, `https://evil.example/2.png`]);
        expect(links[0]?.textContent).toBe(`a chart`);
        // A picture offered in several sizes names addresses too.
        expect(render(`<picture><source srcset="https://evil.example/a.png 2x"><img src="https://evil.example/b.png" alt="b"></picture>`).querySelector(`source, img`)).toBeNull();
    });

    it(`draws a picture that names one of the message's own files, and waits for its bytes without asking anyone`, () => {
        const urls = new Map<string, string>();
        const picture = (name: string): string | null | undefined => (name === `cohorts.png` ? urls.get(name) : null);
        const waiting = render(`![cohorts](cohorts.png) ![other](other.png)`, { picture });
        const image = waiting.querySelector(`img`);
        expect(image?.getAttribute(`src`)?.startsWith(`data:image/gif`)).toBe(true);
        expect(image?.hasAttribute(`data-md-pending`)).toBe(true);
        expect(image?.getAttribute(`data-message-picture`)).toBe(`cohorts.png`);
        // A file the message does not carry is only its words.
        expect(waiting.querySelectorAll(`img`)).toHaveLength(1);
        expect(waiting.textContent).toContain(`other`);

        urls.set(`cohorts.png`, `blob:here/1`);
        const landed = render(`![cohorts](./cohorts.png)`, { picture }).querySelector(`img`);
        expect(landed?.getAttribute(`src`)).toBe(`blob:here/1`);
        expect(landed?.hasAttribute(`data-md-pending`)).toBe(false);
    });

    it(`opens a link that leaves in its own tab and says its host when the label does not`, () => {
        const drawn = render(`[the report](https://docs.example.com/q3) [https://bank.com](https://bank.com.evil.io/login) <https://www.example.org/a> [mail us](mailto:ops@example.com)`);
        const [report, lie, plain, mail] = [...drawn.querySelectorAll(`a`)];
        expect(report?.getAttribute(`target`)).toBe(`_blank`);
        expect(report?.getAttribute(`rel`)).toBe(`noopener noreferrer nofollow`);
        expect(report?.getAttribute(`title`)).toBe(`https://docs.example.com/q3`);
        expect(report?.nextElementSibling?.textContent).toBe(`docs.example.com`);
        expect(lie?.nextElementSibling?.textContent).toBe(`bank.com.evil.io`);
        // A bare address already says where it goes.
        expect(plain?.nextElementSibling?.className).not.toBe(`md-link-host`);
        expect(mail?.nextElementSibling?.textContent).toBe(`ops@example.com`);
    });

    it(`makes no link of what would resolve here rather than at the sender's`, () => {
        const drawn = render(
            `[the config](src/config.ts) [the board](/s/acme/board) [preview](http://localhost:5173/) [run](javascript:alert(1)) [top](#top) [ours](http://127.0.0.1:8080/x)`,
        );
        expect(drawn.querySelector(`a`)).toBeNull();
        expect(drawn.textContent).toContain(`the config (src/config.ts)`);
        expect(drawn.textContent).toContain(`preview (http://localhost:5173/)`);
        expect(drawn.textContent).not.toContain(`(#top)`);
    });

    it(`leaves room for the bubble's time at the end of a closing paragraph only`, () => {
        const room = (): boolean => true;
        expect(render(`one\n\ntwo`, { room }).querySelector(`p:last-child > span[aria-hidden]`)).not.toBeNull();
        expect(render(`one\n\n- two`, { room }).querySelector(`span[aria-hidden]`)).toBeNull();
        expect(render(`one`).querySelector(`span[aria-hidden]`)).toBeNull();
    });
});

describe(`what a message's words are`, () => {
    it(`draws a person's or an agent's words as markdown, and every other kind's line plain`, () => {
        expect([`message`, `report`, `task.request`, `task.update`].every(writesMarkdown)).toBe(true);
        expect([`contact.request`, `identity.rotated`, `receipt`, `attestation.issued`, `files.changed`].some(writesMarkdown)).toBe(false);
    });

    it(`names a file beside the message, never an address or a folder`, () => {
        expect(fileNamed(`shot.png`)).toBe(`shot.png`);
        expect(fileNamed(`./My%20shot.png?raw=1`)).toBe(`My shot.png`);
        expect([`https://a.example/x.png`, `//a.example/x.png`, `/work/x.png`, `data:image/png;base64,AA`, `#x`, `shots/x.png`, ``].map(fileNamed)).toEqual(
            Array.from({ length: 7 }, () => undefined),
        );
    });

    it(`takes a link out only to the web or a mailbox, off this machine`, () => {
        expect(outwardLink(`https://example.com/a`)?.hostname).toBe(`example.com`);
        expect(outwardLink(`mailto:a@example.com`)?.protocol).toBe(`mailto:`);
        expect([`docs/a.md`, `/s/x`, `//example.com/a`, `javascript:alert(1)`, `intentic://open`, `http://localhost:3000`, `http://app.localhost/x`, `http://[::1]:80/`].map(outwardLink)).toEqual(
            Array.from({ length: 8 }, () => undefined),
        );
    });

    it(`lists the files the words draw as pictures, wherever a block nests them`, () => {
        expect(picturesNamed(`![a](a.png)\n\n- item ![b](./b.png)\n\n| x |\n|---|\n| ![c](c.png) |\n\n![a again](a.png) ![far](https://x.example/d.png)`)).toEqual([`a.png`, `b.png`, `c.png`]);
        expect(picturesNamed(`no pictures`)).toEqual([]);
    });

    it(`tells words a bubble holds from ones that want the column`, () => {
        expect(shapeOf(`Thanks. Can you split it by tier?\n\nAnd send the events.`)).toEqual({ wide: false, endsOnLine: true });
        expect(shapeOf(`- one\n- two`)).toEqual({ wide: false, endsOnLine: false });
        expect(shapeOf(`## Summary\n\ntext`).wide).toBe(true);
        expect(shapeOf(`| a |\n|---|\n| b |`).wide).toBe(true);
        expect(shapeOf("```sh\nls\n```").wide).toBe(true);
    });

    it(`says a message in one plain line`, () => {
        expect(plainLine(`## Summary **Pro** jumped by \`3.7\` points, see [the sheet](https://x.example/s) ![chart](c.png)`)).toBe(`Summary Pro jumped by 3.7 points, see the sheet`);
        expect(plainLine(`- first thing - second thing`)).toBe(`first thing - second thing`);
        expect(plainLine(`| plan | rate | |---|---| | pro | 9.5% |`)).toBe(`plan rate pro 9.5%`);
        expect(plainLine(`Meet 10:00 - 11:00, a | b stays, 2 * 3 * 4 too`)).toBe(`Meet 10:00 - 11:00, a | b stays, 2 * 3 * 4 too`);
    });
});
