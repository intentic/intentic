import "@intentic/testing/dom";
import { markdown, soFar } from "./markdown.js";
import { wordsFor } from "./words.js";

const drawn = (source: string): HTMLElement => {
    const box = document.createElement("div");
    markdown(box, wordsFor("en"))(source);
    return box;
};

test("an answer's Markdown is drawn: lists, a table, code and links", () => {
    const box = drawn("**Two** ways:\n\n1. Docker\n2. SSH\n\n```bash\nintentic up\n```\n\n| Plan | Price |\n| --- | --- |\n| Free | €0 |\n\nSee the [guide](https://intentic.dev/docs).");
    expect(box.querySelector("strong")?.textContent).toBe("Two");
    expect([...box.querySelectorAll("ol > li")].map((item) => item.textContent)).toEqual(["Docker", "SSH"]);
    expect(box.querySelector("pre code")?.textContent).toBe("intentic up");
    expect([...box.querySelectorAll("td")].map((cell) => cell.textContent)).toEqual(["Free", "€0"]);
    expect(box.querySelector("a")?.getAttribute("href")).toBe("https://intentic.dev/docs");
});

test("what somebody writes stays words: no markup of theirs is taken, and no address but the web's is a link", () => {
    const box = drawn('<img src=x onerror="alert(1)"> and [here](javascript:alert(1))');
    expect([box.querySelector("img"), box.querySelector("a")]).toEqual([null, null]);
    expect(box.textContent).toContain('<img src=x onerror="alert(1)">');
});

test.each([
    ["Use **Dock", "Use Dock"],
    ["Run `intentic u", "Run intentic u"],
    ["See the [guide](https://int", "See the guide"],
])("half of %p, still being written, shows no marks of it", (source, text) => {
    expect(drawn(soFar(source)).textContent).toBe(text);
});
