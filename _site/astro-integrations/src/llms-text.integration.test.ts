import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { llmsText } from "@intentic/astro-integrations";
import { unstubbed } from "@intentic/testing";

let root: string;

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "llms-text-"));
});

afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

/** Builds the pages, each a `<head>`'s words and a `<main>`'s, and answers with what was written. */
const built = async (pages: Record<string, { head: string; main: string }>): Promise<(file: string) => Promise<string>> => {
    for (const [pathname, { head, main }] of Object.entries(pages)) {
        await mkdir(join(root, pathname), { recursive: true });
        await writeFile(join(root, pathname, "index.html"), `<html><head>${head}</head><main><p>${main}</p></main></html>`);
    }
    const { hooks } = llmsText({ name: "Sample", summary: "Sample" });
    await hooks["astro:config:done"]?.(unstubbed("Astro config", { config: unstubbed("Astro config.config", { site: "https://example.test" }) }));
    await hooks["astro:build:done"]?.(
        unstubbed("Astro build", {
            dir: pathToFileURL(`${root}/`),
            pages: Object.keys(pages).map((pathname) => ({ pathname })),
            logger: unstubbed("Astro build.logger", { info: jest.fn(), warn: jest.fn() }),
        }),
    );
    return (file) => readFile(join(root, file), "utf8");
};

test.each(["C:\\temp\\notes", 'before\\"after', "first\n---\ninjected: yes"])("a mirror's front matter keeps %j as one quoted scalar", async (value) => {
    const escaped = value.replaceAll('"', "&quot;");
    const read = await built({ "example/": { head: `<title>${escaped}</title><meta name="description" content="${escaped}">`, main: "Body" } });
    expect((await read("example.md")).split("\n").slice(0, 7)).toEqual([
        "---",
        `title: ${JSON.stringify(value)}`,
        `description: ${JSON.stringify(value)}`,
        'url: "https://example.test/example/"',
        "---",
        "",
        "Body",
    ]);
});

test("a mirror links another mirrored page by its mirror, leaves other links as written, and has no page kept from search", async () => {
    const read = await built({
        "example/": { head: "<title>Example</title>", main: 'See <a href="/docs/guide/#setup">the guide</a> and <a href="/private/">private</a>.' },
        "docs/guide/": { head: "<title>Guide</title>", main: 'Back to <a href="/example/">the example</a>.' },
        "private/": { head: '<title>Private</title><meta name="robots" content="noindex">', main: "Secret" },
    });
    expect(await read("example.md")).toContain("[the guide](https://example.test/docs/guide.md#setup) and [private](https://example.test/private/)");
    expect(await read("docs/guide.md")).toContain("[the example](https://example.test/example.md)");
    const everything = await read("llms-full.txt");
    expect(everything).toContain("(https://example.test/docs/guide.md#setup)");
    expect(everything).not.toContain("Secret");
});
