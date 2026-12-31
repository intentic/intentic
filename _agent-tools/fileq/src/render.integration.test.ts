// `fileq render` end to end in a temp workspace: real pdftoppm (or mutool) drawing real PNGs, and a stand-in LibreOffice
// whose only job is to prove the conversion's command line and output pickup. Driven through the same `run(app, …)`
// seam cli.ts calls.
import { STATE_DIR } from "@intentic/constants";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureCli, type CliOutcome } from "@intentic/agent-cli/testing";
import { requires } from "@intentic/testing/requires";
import { imageSize } from "image-size";
import { app } from "./app.js";
import { onPath } from "./lib/tools.js";
import { deckBytes, pdfPagesBytes, pngBytes } from "./testing.js";

let root: string;
const originalPath = process.env["PATH"] ?? "";

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "fileq-render-"));
    process.env["WORKSPACE_ROOT"] = root;
});
afterAll(() => {
    delete process.env["WORKSPACE_ROOT"];
    rmSync(root, { recursive: true, force: true });
});
afterEach(() => {
    process.env["PATH"] = originalPath;
});

const put = (name: string, bytes: Uint8Array | string): string => {
    writeFileSync(join(root, name), bytes);
    return join(root, name);
};
const render = (...args: string[]): Promise<CliOutcome> => captureCli(app, ["render", ...args]);
const pagesPdf = (count: number): Uint8Array =>
    pdfPagesBytes(Array.from({ length: count }, (_, index) => ({ content: `BT /F1 24 Tf 72 700 Td (Page ${index + 1}) Tj ET` })));
const RENDERED = `${STATE_DIR}/local/cache/rendered`;
const drawnAt = (relPath: string, image: string): string => join(root, RENDERED, relPath, image);
// The long side of a drawn page.
const heightOf = (path: string): number | undefined => imageSize(new Uint8Array(readFileSync(path))).height;

const raster = requires(onPath("pdftoppm") || onPath("mutool"), "pdftoppm (poppler-utils) or mutool on PATH");

test.skipIf(!raster.runs)(raster.title("draws into the workspace's own ignored folder, answers an unchanged document from there, and clears pages a changed one lost"), async () => {
    const path = put("memo.pdf", pagesPdf(3));
    const pages = [1, 2, 3].map((page) => drawnAt("memo.pdf", `page-${page}.png`));
    expect(await render(path)).toMatchObject({ exitCode: 0, out: `fileq: memo.pdf · pdf · 3 pages · drew pages 1-3 · rendered\n${pages.join("\n")}\n` });
    expect(heightOf(pages[0] ?? "")).toBe(1600);
    expect(readFileSync(join(root, RENDERED, ".gitignore"), "utf8")).toEndWith("\n*\n");
    expect((await render(path, "--pages", "2")).out).toBe(`fileq: memo.pdf · pdf · 3 pages · drew page 2 · unchanged since the last render\n${pages[1]}\n`);
    writeFileSync(path, pagesPdf(1));
    expect((await render(path)).out).toContain("1 page · drew page 1 · rendered");
    expect(pages.map((page) => existsSync(page))).toEqual([true, false, false]);
});

test.skipIf(!raster.runs)(raster.title("--pages, --out and --size shape what is drawn and where; a long document stops at twenty pages and says so"), async () => {
    const path = put("long.pdf", pagesPdf(22));
    const out = join(root, "shots");
    expect(await render(path, "--pages", "2,4", "--out", out, "--size", "400")).toMatchObject({
        exitCode: 0,
        out: `fileq: long.pdf · pdf · 22 pages · drew pages 2, 4 · rendered\n${join(out, "page-2.png")}\n${join(out, "page-4.png")}\n`,
    });
    expect(heightOf(join(out, "page-4.png"))).toBe(400);
    expect(existsSync(join(out, ".fileq-render.json"))).toBe(false);
    expect(await render(path, "--pages", "50-60")).toMatchObject({ exitCode: 2, out: expect.stringContaining("the document has 22 pages; --pages names none of them") });
    const capped = (await render(path, "--size", "100")).out;
    expect(capped).toContain("note: drew the first 20 of 22 pages: pass --pages 21-22 for the rest\n");
    expect(capped.match(/\.png$/gm)).toHaveLength(20);
});

// A folder of stand-in programs, by name.
const programs = (name: string, scripts: Readonly<Record<string, string>>): string => {
    const bin = join(root, name);
    mkdirSync(bin);
    for (const [program, script] of Object.entries(scripts)) {
        writeFileSync(join(bin, program), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    }
    return bin;
};

test("what cannot be drawn says why and what to install: no rasterizer, no LibreOffice, a picture, a conversion that wrote nothing", async () => {
    const [pdf, docx] = [put("plain.pdf", pagesPdf(1)), put("broken.docx", "not really a document")];
    process.env["PATH"] = "/nonexistent";
    expect(await render(pdf)).toMatchObject({ exitCode: 2, out: expect.stringMatching(/^fileq: error: missing_tool: .*neither is here\nfileq: next: install one/) });
    process.env["PATH"] = programs("sandbox-bin", { environment: "exit 0" });
    expect((await render(pdf)).out).toContain("\nfileq: next: run `environment propose office --pack");
    process.env["PATH"] = programs("raster-only", { pdftoppm: "exit 1" });
    expect(await render(docx)).toMatchObject({ exitCode: 2, out: expect.stringContaining("rendering a docx needs LibreOffice (soffice) on PATH") });
    process.env["PATH"] = programs("silent", { pdftoppm: "exit 1", soffice: "echo 'Error: source file could not be loaded'" });
    expect(await render(docx)).toMatchObject({ exitCode: 1, out: expect.stringContaining("LibreOffice wrote no PDF (it said: Error: source file could not be loaded)") });
    process.env["PATH"] = originalPath;
    expect(await render(put("photo.png", pngBytes()))).toMatchObject({ exitCode: 1, out: expect.stringContaining("an image is already pixels") });
});

test.skipIf(!raster.runs)(raster.title("a deck converts through LibreOffice with hidden slides kept and its own profile, and counts in slides"), async () => {
    // Records its arguments and "converts" by copying a prepared PDF to where LibreOffice would write it, named after
    // the source. The rasterizer after it is the real one.
    const converted = put("converted.pdf", pagesPdf(2));
    const bin = programs("office", {
        soffice: `printf "%s\\n" "$@" > '${join(root, "args.txt")}'
out=""; prev=""; last=""
for arg in "$@"; do if [ "$prev" = "--outdir" ]; then out="$arg"; fi; prev="$arg"; last="$arg"; done
stem=$(basename "$last"); mkdir -p "$out" && cp '${converted}' "$out/\${stem%.*}.pdf"`,
    });
    process.env["PATH"] = `${bin}:${originalPath}`;
    const path = put("talk.pptx", deckBytes({ slides: [{ drawings: [] }, { drawings: [], hidden: true }] }));
    const { out, exitCode } = await render(path, "--pages", "1");
    expect(exitCode).toBe(0);
    expect(out).toContain("fileq: talk.pptx · pptx · 2 slides · drew slide 1 · rendered\n");
    expect(out).toContain(drawnAt("talk.pptx", "slide-1.png"));
    const args = readFileSync(join(root, "args.txt"), "utf8");
    expect(args).toMatch(/^-env:UserInstallation=file:\/\/.*\/profile$/m);
    expect(args).toContain('--convert-to\npdf:impress_pdf_Export:{"ExportHiddenSlides":{"type":"boolean","value":"true"}}\n');
    expect(args).toEndWith(`${path}\n`);
    // Asking for another slide of the same unchanged deck reuses the cached PDF instead of re-running LibreOffice.
    rmSync(join(root, "args.txt"));
    const second = await render(path, "--pages", "2");
    expect(second.exitCode).toBe(0);
    expect(second.out).toContain(drawnAt("talk.pptx", "slide-2.png"));
    expect(existsSync(join(root, "args.txt"))).toBe(false);
});
