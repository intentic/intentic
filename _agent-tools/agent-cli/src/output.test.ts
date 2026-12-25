import { estimateTokens } from "@intentic/base/format";
import { clip } from "./output.js";

const numbered = (count: number) => `${Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n")}\n`;

// What came before the trailer, and the trailer itself.
const split = (clipped: string) => {
    const at = clipped.lastIndexOf("\n[cut ");
    const trailer = clipped.slice(at + 1);
    const printed = clipped.slice(0, at);
    // A cut inside a line is ended on screen by a newline the markdown does not have there.
    return { body: trailer.includes("characters into line") ? printed.slice(0, -1) : printed, trailer };
};

test("a body exactly at the budget is returned untouched; one token less cuts it", () => {
    const markdown = numbered(30);
    const exact = estimateTokens(markdown);
    expect(clip(markdown, exact, { file: "/out/doc.md", firstLine: 1 })).toBe(markdown);
    expect(clip(markdown, exact - 1, { file: "/out/doc.md", firstLine: 1 })).toContain("\n[cut at line ");
});

test("a cut stops on a line boundary and names the line the rest starts on, in the saved file's numbering", () => {
    const markdown = numbered(200);
    // Five lines of front matter above the body: the body's line 1 is the file's line 6.
    const saved = `---\nurl: x\ntitle: "y"\nsource: network\n---\n${markdown}`;
    const { body, trailer } = split(clip(markdown, 20, { file: "/out/doc.md", firstLine: 6 }));
    expect(body).toMatch(/^(line \d+\n)+$/);
    expect(estimateTokens(body)).toBeLessThanOrEqual(20);
    // The line Read shows at the resume number is the first line that was not printed.
    const resume = Number(/from line (\d+),/.exec(trailer)?.[1]);
    expect(saved.split("\n")[resume - 1]).toBe(`line ${body.trimEnd().split("\n").length + 1}`);
    expect(trailer).toBe(
        `[cut at line ${resume} of 205, ~${estimateTokens(markdown.slice(body.length)).toLocaleString("en-US")} of ` +
            `${estimateTokens(markdown).toLocaleString("en-US")} tokens left: continue with Read /out/doc.md from line ${resume}, or raise --budget]\n`,
    );
});

// Each of these has no line boundary worth stopping on, and came back empty or as a bare title when the cut looked for one.
test.each([
    { what: "one line longer than the budget", markdown: "lorem ipsum dolor sit amet ".repeat(400), at: "line 4 of 4", onWord: true },
    { what: "a title above one long paragraph", markdown: `# Title\n${"lorem ipsum dolor sit amet ".repeat(400)}\nlast\n`, at: "line 5 of 6", onWord: true },
    { what: "a single word no budget holds", markdown: "QWxhZGRpbjpvcGVuIHNlc2FtZQ".repeat(400), at: "line 4 of 4", onWord: false },
])("$what is cut inside the line", ({ markdown, at, onWord }) => {
    const { body, trailer } = split(clip(markdown, 50, { file: "/out/page.md", firstLine: 4 }));
    expect(markdown.startsWith(body)).toBe(true);
    expect(body.length).toBeGreaterThan(20);
    expect(estimateTokens(body)).toBeLessThanOrEqual(50);
    expect(/\s/.test(markdown.charAt(body.length))).toBe(onWord);
    expect(trailer).toContain(`characters into ${at},`);
});

test("with no file saved, the continuation is the command that prints it whole from the next line", () => {
    const { body, trailer } = split(clip(numbered(100), 10, { command: "fileq read --plain '/tmp/a b.docx'" }));
    const resume = body.trimEnd().split("\n").length + 1;
    expect(trailer).toContain(`continue with \`fileq read --plain '/tmp/a b.docx' | tail -n +${resume}\`, or raise --budget]`);
});

test("a zero budget still names where the whole thing is, from its first line", () => {
    const clipped = clip("# Long\n\nbody\n", 0, { file: "/out/x.md", firstLine: 7 });
    expect(clipped).toStartWith("\n[cut at line 7 of 9, ");
    expect(clipped).toContain("continue with Read /out/x.md from line 7,");
});
