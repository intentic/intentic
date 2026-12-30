import Markdown from "@intentic/ui/markdown-view";
import { type App, createApp, h } from "vue";
import { followSection } from "./sections";

let app: App | undefined;

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

it(`follows a link to a section inside its own text, and keeps the browser from putting its name over the key`, () => {
    const first = `[a](#whats-next) [b](#einf%C3%BChrung) [c](#mark) [d](#nowhere) [e](other.md)\n\n# Einführung\n\n<a name="mark"></a>\n\n## What's next?`;
    const element = document.body.appendChild(document.createElement(`div`));
    app = createApp(() => h(`main`, { onClick: followSection }, [h(Markdown, { source: `## What's next?` }), h(Markdown, { source: first })]));
    app.mount(element);
    const scrolled: (Element | null | undefined)[] = [];
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) {
        scrolled.push(this);
    };
    const [, text] = element.querySelectorAll(`.md-prose`);
    const left = [...(text?.querySelectorAll(`a[href]`) ?? [])].filter((link) => link.dispatchEvent(new MouseEvent(`click`, { bubbles: true, cancelable: true })));
    expect(left.map((link) => link.getAttribute(`href`))).toEqual([`other.md`]);
    expect(scrolled).toEqual([text?.querySelector(`h2`), text?.querySelector(`h1`), text?.querySelector(`a[name]`)]);
});
