import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { arriving, arrivalsIn, landDownload, safeFileName } from "./landing.js";

/* What arrives in the workspace's `downloads/`: under a name nothing there has, however many land at once, with where it
   came from written down, in a folder that keeps itself out of the project's history unless the person says otherwise. */

let root = "";
beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "landing-"));
    await mkdir(join(root, "made"));
});
afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

const made = async (words: string): Promise<{ file: string; size: number }> => {
    const file = join(root, "made", String(Math.random()));
    await writeFile(file, words);
    return { file, size: words.length };
};
const web = { kind: "web", host: "example.com" } as const;

test("lands under its own name, or numbered beside one that has it, and each is remembered", async () => {
    const all = await Promise.all(["one", "two", "three"].map(async (words) => landDownload(root, { ...(await made(words)), name: "report.pdf", from: web })));
    expect(all.toSorted()).toEqual(["downloads/report (1).pdf", "downloads/report (2).pdf", "downloads/report.pdf"]);
    expect(new Set(await Promise.all(["report.pdf", "report (1).pdf", "report (2).pdf"].map(async (name) => readFile(join(root, "downloads", name), "utf8"))))).toEqual(new Set(["one", "two", "three"]));
    expect((await arrivalsIn(root)).map(({ name, from }) => [name, from])).toEqual([
        ["report (2).pdf", web],
        ["report (1).pdf", web],
        ["report.pdf", web],
    ]);
    expect(await readdir(join(root, "made"))).toEqual([]);
});

test("the folder ignores itself, one there before the first download too, and not again once the person said otherwise", async () => {
    await mkdir(join(root, "downloads"));
    await landDownload(root, { ...(await made("x")), name: "a.txt", from: web });
    expect((await readFile(join(root, "downloads/.gitignore"), "utf8")).split("\n")).toContain("*");
    await rm(join(root, "downloads/.gitignore"));
    await landDownload(root, { ...(await made("y")), name: "b.txt", from: web });
    expect((await readdir(join(root, "downloads"))).toSorted()).toEqual(["a.txt", "b.txt"]);
});

test.each([
    ["../../.bashrc", "_.._.bashrc"],
    ["  ", "download"],
    ["a\u0000b.txt", "a_b.txt"],
    ["żółć.pdf", "żółć.pdf"],
])("%j is saved as %j", (suggested, saved) => {
    expect(safeFileName(suggested)).toBe(saved);
});

test("what is on its way is listed until it is here, or nothing more of it came for ten minutes", () => {
    const at = 1_800_000_000_000;
    arriving.heard({ id: "one", name: "film.mp4", at, size: 100, received: 10, from: web }, at);
    arriving.heard({ id: "one", name: "film.mp4", at: at + 5000, size: 100, received: 60, from: web }, at + 5000);
    expect(arriving.list(at + 6000)).toEqual([expect.objectContaining({ id: "one", at, received: 60 })]);
    expect(arriving.list(at + 5000 + 10 * 60_000)).toEqual([]);
    arriving.over("one");
    expect(arriving.list(at)).toEqual([]);
});
