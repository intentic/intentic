import { readdir, readFile, rename, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { pathExists } from "@intentic/base/fs";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { diskTree } from "../../workspace/disk-tree.testing.js";
import { landedFiles } from "../../sends/downloads-list.js";
import { placeArrivalsBy } from "../../workspace/downloads/landing.js";
import type { DecisionAnswer } from "../../engines/decision.js";
import { bench, sure, web } from "../filing.testing.js";
import { ARRIVED_NOTE, FILED_NOTE, type PcArrival, type PcFiled, type PcFiledNote, readFiled } from "./pc-notes.js";

/* The Downloads of a PC and the sandbox it came with, each saying to the other what a real folder holds: the test is the
   browser, which writes down what it downloaded and what was pressed. */

let stops: (() => void)[] = [];
afterEach(() => {
    placeArrivalsBy(undefined);
    stops.forEach((stop) => stop());
    stops = [];
});

const pc = async (answers: Readonly<Record<string, DecisionAnswer>>, options: Parameters<typeof bench>[1] = {}) => {
    const made = await bench(answers, options);
    const dir = await diskTree({});
    let noted: PcArrival[] = [];
    const say = async (files: PcArrival[]): Promise<void> => {
        noted = files;
        await writeFile(join(dir, `${ARRIVED_NOTE}.next`), JSON.stringify({ files }));
        await rename(join(dir, `${ARRIVED_NOTE}.next`), join(dir, ARRIVED_NOTE));
    };
    const press = (name: string, to: string): Promise<void> => say(noted.map((one) => (one.name === name ? { ...one, to } : one)));
    const until = (check: (note: PcFiledNote) => boolean): Promise<PcFiledNote> =>
        waitFor(
            async () => {
                const note = await readFiled(dir);
                expect(check(note)).toBe(true);
                return note;
            },
            { ...SETTLES, interval: 5 },
        );
    const record = (note: PcFiledNote, name: string): PcFiled | undefined => note.files.find((one) => one.name === name);
    made.filing.pcAt(dir);
    stops.push(() => made.filing.pcAt(undefined));
    return { ...made, dir, say, press, until, record };
};
const arrival = (name: string, at = 1_000): PcArrival => ({ name, at, from: "moj.orange.pl", page: "Twoje faktury" });

describe("what the PC downloads", () => {
    test("goes to its folder in the workspace as it lands, and the browser is told where", async () => {
        const { root, dir, say, until, record } = await pc({ "FV_12.pdf": sure("money/invoices") });
        await writeFile(join(dir, "FV_12.pdf"), "bytes");
        await say([arrival("FV_12.pdf")]);
        expect(record(await until(({ files }) => files.length === 1), "FV_12.pdf")).toEqual({ name: "FV_12.pdf", at: 1_000, path: "money/invoices/FV_12.pdf" });
        expect(await readFile(join(root, "money/invoices/FV_12.pdf"), "utf8")).toBe("bytes");
        expect((await readdir(dir)).toSorted()).toEqual([ARRIVED_NOTE, FILED_NOTE]);
        expect((await landedFiles(root)).files).toEqual([expect.objectContaining({ folder: "money/invoices", from: web("moj.orange.pl"), at: 1_000 })]);
    });

    test("stays on the PC with a suggestion the browser shows, and moves when its reader presses it", async () => {
        const { root, dir, filing, say, press, until, record } = await pc({ "a.pdf": { choice: "health", probability: 0.6 } });
        await writeFile(join(dir, "a.pdf"), "bytes");
        await say([arrival("a.pdf")]);
        expect(record(await until(({ files }) => files.length === 1), "a.pdf")).toEqual({ name: "a.pdf", at: 1_000, suggested: "health" });
        expect(await filing.pcFiles()).toEqual([expect.objectContaining({ id: "pc:1000/a.pdf", suggested: "health", from: web("moj.orange.pl") })]);
        await press("a.pdf", "health");
        expect(record(await until(({ files }) => files[0]?.path !== undefined), "a.pdf")).toEqual({ name: "a.pdf", at: 1_000, path: "health/a.pdf", to: "health" });
        expect(await pathExists(join(root, "health/a.pdf"))).toBe(true);
        expect((await filing.state()).rules).toEqual([expect.objectContaining({ host: "moj.orange.pl", ext: "pdf", folder: "health" })]);
    });

    test("a reformatted PC download opens by its new path and Put back returns the original PNG bytes", async () => {
        const name = "Red Mug.png";
        const { root, dir, filing, say, press, until, asked } = await pc(
            { [name]: sure("health") },
            { choices: { format: sure("webp"), naming: sure("kebab") } },
        );
        await filing.setFolder({ path: "health", line: "Product photos, WebP, kebab-case" });
        await filing.set({ reformat: true });
        const bytes = await sharp({ create: { width: 20, height: 20, channels: 3, background: "red" } })
            .png()
            .toBuffer();
        await writeFile(join(dir, name), bytes);
        await say([arrival(name)]);
        const path = "health/red-mug.webp";
        await until(({ files }) => files[0]?.path === path);
        expect((await sharp(join(root, path)).metadata()).format).toBe("webp");
        expect(await pathExists(join(dir, name))).toBe(false);
        await press(name, "downloads");
        await until(({ files }) => files[0]?.to === "downloads" && files[0].path === undefined);
        expect(await readFile(join(dir, name))).toEqual(bytes);
        expect(await pathExists(join(root, path))).toBe(false);
        expect((await filing.state()).rules).toEqual([expect.objectContaining({ ext: "png", folder: "downloads" })]);
        expect(asked).toEqual([name]);
    });

    test("comes back when its reader says so, and the next one stays", async () => {
        const { root, dir, say, press, until, record, asked } = await pc({ "FV_12.pdf": sure("money/invoices"), "FV_13.pdf": sure("money/invoices") });
        await writeFile(join(dir, "FV_12.pdf"), "bytes");
        await say([arrival("FV_12.pdf")]);
        await until(({ files }) => files[0]?.path !== undefined);
        await press("FV_12.pdf", "downloads");
        expect(record(await until(({ files }) => files[0]?.to === "downloads"), "FV_12.pdf")).toEqual({ name: "FV_12.pdf", at: 1_000, to: "downloads" });
        expect(await readFile(join(dir, "FV_12.pdf"), "utf8")).toBe("bytes");
        expect(await pathExists(join(root, "money/invoices/FV_12.pdf"))).toBe(false);
        await writeFile(join(dir, "FV_13.pdf"), "bytes");
        await say([arrival("FV_13.pdf", 2_000), { ...arrival("FV_12.pdf"), to: "downloads" }]);
        expect(record(await until(({ files }) => files.length === 2), "FV_13.pdf")).toEqual({ name: "FV_13.pdf", at: 2_000 });
        expect(asked).toEqual(["FV_12.pdf"]);
    });

    test("is followed when it is moved on inside the workspace, and a press already seen to is not done again", async () => {
        const { dir, filing, say, press, until, root } = await pc({ "a.pdf": { choice: "health", probability: 0.6 } });
        await writeFile(join(dir, "a.pdf"), "bytes");
        await say([arrival("a.pdf")]);
        await until(({ files }) => files.length === 1);
        await press("a.pdf", "health");
        await until(({ files }) => files[0]?.path === "health/a.pdf");
        await filing.file("health/a.pdf", "money/invoices");
        await until(({ files }) => files[0]?.path === "money/invoices/a.pdf");
        await say([arrival("b.pdf", 2_000), { ...arrival("a.pdf"), to: "health" }]);
        await until(({ files }) => files.length === 2);
        expect(await pathExists(join(root, "money/invoices/a.pdf"))).toBe(true);
    });

    test("is left where it is when it is nobody's to move: a link, an old one, or while filing is off", async () => {
        const { dir, say, until, asked, filing } = await pc({ "link.pdf": sure("health"), "a.pdf": sure("health") }, { on: false });
        await writeFile(join(dir, "secret"), "s");
        await symlink(join(dir, "secret"), join(dir, "link.pdf"));
        await writeFile(join(dir, "a.pdf"), "bytes");
        await say([arrival("a.pdf"), arrival("link.pdf"), arrival("gone.pdf"), arrival("../secret")]);
        const note = await until(({ files }) => files.length === 4);
        expect(note).toEqual({ filing: "off", files: ["a.pdf", "link.pdf", "gone.pdf", "../secret"].map((name) => ({ name, at: 1_000 })) });
        // Seen by its reader by now, so turning it on moves nothing.
        await filing.set({ on: true });
        await until(({ filing: is }) => is === "on");
        expect(await pathExists(join(dir, "a.pdf"))).toBe(true);
        expect(asked).toEqual([]);
        expect((await filing.pcFiles()).map(({ name }) => name)).toEqual(["a.pdf"]);
    });

    test("is offered to be filed once there are a few, and the try-out looks at those too", async () => {
        const names = ["a.pdf", "b.pdf", "c.pdf", "d.pdf", "e.pdf"];
        const { dir, say, until, filing, settled } = await pc({ "a.pdf": sure("health"), "b.pdf": { choice: "health", probability: 0.6 } }, { on: false });
        for (const name of names) {
            await writeFile(join(dir, name), name);
            await utimes(join(dir, name), 1, 1);
        }
        await say(names.map((name, nth) => arrival(name, nth)));
        await until(({ filing: is }) => is === "offer");
        await filing.tryOut();
        await settled(async () => (await filing.state()).trial?.state === "done");
        expect((await filing.state()).trial).toMatchObject({ of: 5, filed: [{ folder: "health", count: 1 }], suggested: 1, left: 3 });
        expect(await filing.fileSuggested(() => true)).toBe(1);
        expect((await until(({ files }) => files.some(({ path }) => path !== undefined))).files.filter(({ path }) => path !== undefined)).toEqual([{ name: "a.pdf", at: 0, path: "health/a.pdf" }]);
        await filing.set({ dismissed: true });
        await until(({ filing: is }) => is === "off");
    });
});
