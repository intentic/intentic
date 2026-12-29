import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import type { DecisionAnswer } from "../engines/decision.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { landedFiles } from "../sends/downloads-list.js";
import { placeArrivalsBy } from "../workspace/downloads/landing.js";
import { bench, sure, web } from "./filing.testing.js";

/* A file landing in a real workspace, its folder judged by a model that answers what a test says, and then moved about by a person. */

afterEach(() => placeArrivalsBy(undefined));

describe("a file that arrives", () => {
    test("goes to the folder the model is sure of, and stays on the list with its origin", async () => {
        const { root, land, filing } = await bench({ "FV_12.pdf": sure("money/invoices") });
        expect(await land("FV_12.pdf", web("moj.orange.pl"))).toBe("money/invoices/FV_12.pdf");
        expect(await readFile(join(root, "money/invoices/FV_12.pdf"), "utf8")).toBe("the bytes of FV_12.pdf");
        expect((await landedFiles(root)).files).toEqual([expect.objectContaining({ name: "FV_12.pdf", folder: "money/invoices", from: web("moj.orange.pl") })]);
        expect((await filing.state()).trial).toBeUndefined();
    });

    test("never replaces one of its name there", async () => {
        const { root, land } = await bench({ "2026-10.pdf": sure("money/invoices") });
        expect(await land("2026-10.pdf", web("moj.orange.pl"))).toBe("money/invoices/2026-10 (1).pdf");
        expect(await readFile(join(root, "money/invoices/2026-10.pdf"), "utf8")).toBe("october");
    });

    test("stays in Downloads with a suggestion where the model is fairly sure, and with none below that", async () => {
        const { land, listed } = await bench({ "a.pdf": { choice: "health", probability: 0.6 }, "b.pdf": { choice: "health", probability: 0.3 } });
        await land("a.pdf", web("a.com"));
        await land("b.pdf", web("a.com"));
        expect(await listed()).toEqual(
            expect.arrayContaining([
                { path: "downloads/a.pdf", folder: undefined, suggested: "health", sure: undefined },
                { path: "downloads/b.pdf", folder: undefined, suggested: undefined, sure: undefined },
            ]),
        );
    });

    test("is only suggested for a published folder, and where a contact sent it", async () => {
        const { land, listed } = await bench({ "hero2.png": sure("site/public/images"), "bill.pdf": sure("money/invoices") });
        await land("hero2.png", web("a.com"));
        await land("bill.pdf", { kind: "contact", contact: "c1", name: "Ann" });
        expect((await listed()).map(({ path, suggested, sure: isSure }) => [path, suggested, isSure])).toEqual(
            expect.arrayContaining([
                ["downloads/hero2.png", "site/public/images", undefined],
                ["downloads/bill.pdf", "money/invoices", undefined],
            ]),
        );
    });

    test("is not even suggested for a published folder the model is unsure of", async () => {
        const { land, listed } = await bench({ "family.jpg": { choice: "site/public/images", probability: 0.7 } });
        await land("family.jpg", web("photos.example.com"));
        expect((await listed())[0]?.suggested).toBeUndefined();
    });

    test("is not judged at all while filing is off, or where it is an installer", async () => {
        const off = await bench({ "a.pdf": sure("health") }, { on: false });
        expect(await off.land("a.pdf", web("a.com"))).toBe("downloads/a.pdf");
        expect(off.asked).toEqual([]);
        const on = await bench({ "invoice.exe": sure("money/invoices") });
        expect(await on.land("invoice.exe", web("a.com"))).toBe("downloads/invoice.exe");
        expect(on.asked).toEqual([]);
    });

    test("lands without its answer where that takes too long, and is suggested once it comes", async () => {
        const late = Promise.withResolvers<DecisionAnswer>();
        const { land, listed, settled } = await bench({ "a.pdf": late.promise }, { patienceMs: 20 });
        expect(await land("a.pdf", web("a.com"))).toBe("downloads/a.pdf");
        late.resolve(sure("health"));
        await settled(async () => (await listed())[0]?.suggested !== undefined);
        expect(await listed()).toEqual([{ path: "downloads/a.pdf", folder: undefined, suggested: "health", sure: true }]);
    });

    test("lands in Downloads where the model fails", async () => {
        const failing = Promise.reject<DecisionAnswer>(new Error("no server"));
        failing.catch(() => undefined);
        const { land } = await bench({ "a.pdf": failing });
        expect(await land("a.pdf", web("a.com"))).toBe("downloads/a.pdf");
    });
});

describe("a file somebody moves", () => {
    test("teaches where the next of its kind goes, which no model is asked", async () => {
        const { filing, land, asked } = await bench({});
        await land("FV_11.pdf", web("moj.orange.pl"));
        expect(await filing.file("downloads/FV_11.pdf", "money/invoices")).toMatchObject({ path: "money/invoices/FV_11.pdf", rule: { host: "moj.orange.pl", ext: "pdf", folder: "money/invoices" } });
        expect(await land("FV_12.pdf", web("moj.orange.pl"))).toBe("money/invoices/FV_12.pdf");
        expect(asked).toEqual(["FV_11.pdf"]);
    });

    test("back to Downloads, the next one stays there", async () => {
        const { filing, land } = await bench({ "a.pdf": sure("health"), "b.pdf": sure("health") });
        await land("a.pdf", web("a.com"));
        expect(await filing.file("health/a.pdf", "downloads")).toMatchObject({ path: "downloads/a.pdf", rule: { folder: "downloads" } });
        expect(await land("b.pdf", web("a.com"))).toBe("downloads/b.pdf");
    });

    test("in the file tree is followed, and teaches the same", async () => {
        const { root, filing, land, listed } = await bench({});
        await land("a.pdf", web("a.com"));
        await rename(join(root, "downloads/a.pdf"), join(root, "health/result.pdf"));
        await filing.moved("downloads/a.pdf", "health/result.pdf");
        expect(await listed()).toEqual([{ path: "health/result.pdf", folder: "health", suggested: undefined, sure: undefined }]);
        expect((await filing.state()).rules).toMatchObject([{ host: "a.com", folder: "health" }]);
        await rename(join(root, "health"), join(root, "medical"));
        await filing.moved("health", "medical");
        expect((await listed())[0]?.path).toBe("medical/result.pdf");
        expect((await filing.state()).rules).toMatchObject([{ folder: "medical" }]);
    });

    test("is one that arrived, and goes to a folder of the workspace", async () => {
        const { root, filing, land } = await bench({});
        await land("a.pdf", web("a.com"));
        expect(await filing.file("money/invoices/2026-10.pdf", "health")).toBeUndefined();
        expect(await filing.file("downloads/.gitignore", "health")).toBeUndefined();
        expect(await filing.file("downloads/a.pdf", "nowhere")).toBeUndefined();
        expect(await filing.file("downloads/a.pdf", "../..")).toBeUndefined();
        expect(await pathExists(join(root, "downloads/a.pdf"))).toBe(true);
    });
});

test("a file worked on in its folder is still listed as the one that arrived", async () => {
    const { root, filing, land, listed } = await bench({ "plan.xlsx": sure("money/invoices") });
    await land("plan.xlsx", web("a.com"));
    await writeFile(join(root, "money/invoices/plan.xlsx"), "with a few more rows than it came with");
    expect(await listed()).toMatchObject([{ path: "money/invoices/plan.xlsx", folder: "money/invoices" }]);
    await filing.file("money/invoices/plan.xlsx", "downloads");
    expect((await landedFiles(root)).files).toMatchObject([{ path: "downloads/plan.xlsx", from: web("a.com") }]);
});

test("while this sandbox's own model is downloaded no other judges in its place, and one that stopped coming holds nothing up", async () => {
    const comes = { is: false };
    const { land, asked } = await bench({ "a.pdf": sure("health"), "b.pdf": sure("health") }, { own: "loading", comes });
    expect(await land("a.pdf", web("a.com"))).toBe("downloads/a.pdf");
    expect(asked).toEqual([]);
    comes.is = true;
    expect(await land("b.pdf", web("a.com"))).toBe("health/b.pdf");
});

test("a try-out begun with the press that gets the model starts once the model is here", async () => {
    const comes = { is: false };
    const { filing, land, asked, settled } = await bench({ "a.pdf": sure("money/invoices") }, { on: false, own: "loading", comes });
    await land("a.pdf", web("a.com"));
    await filing.tryOut();
    publishRuntimeChange("local-models");
    expect((await filing.state()).trial).toMatchObject({ state: "running", looked: 0 });
    expect(asked).toEqual([]);
    comes.is = true;
    publishRuntimeChange("local-models");
    await settled(async () => (await filing.state()).trial?.state === "done");
    expect(asked).toEqual(["a.pdf"]);
});

test("the try-out judges what is there and moves none of it until somebody says so", async () => {
    const { root, filing, land, listed, settled } = await bench(
        { "a.pdf": sure("money/invoices"), "b.pdf": { choice: "health", probability: 0.7 }, "hero.png": sure("site/public/images") },
        { on: false },
    );
    for (const name of ["a.pdf", "b.pdf", "c.pdf", "hero.png"]) {
        await land(name, web("a.com"));
    }
    await writeFile(join(root, "downloads/Setup.exe"), "x");
    await filing.tryOut();
    await settled(async () => (await filing.state()).trial?.state === "done");
    expect((await filing.state()).trial).toEqual({ state: "done", of: 5, looked: 5, filed: [{ folder: "money/invoices", count: 1 }], suggested: 2, left: 2 });
    expect((await listed()).every(({ path }) => path?.startsWith("downloads/"))).toBe(true);
    expect(await filing.fileSuggested(() => true)).toBe(1);
    expect(await pathExists(join(root, "money/invoices/a.pdf"))).toBe(true);
    expect((await filing.state()).rules).toEqual([]);
});

describe("a try-out with a provider's model", () => {
    const failing = (): Promise<DecisionAnswer> => {
        const failed = Promise.reject<DecisionAnswer>(new Error("busy"));
        failed.catch(() => undefined);
        return failed;
    };

    test("goes on past a file nobody answered for", async () => {
        const { filing, land, settled } = await bench({ "a.pdf": failing(), "b.pdf": sure("health") }, { on: false, own: "missing" });
        await land("a.pdf", web("a.com"));
        await land("b.pdf", web("a.com"));
        await filing.tryOut();
        await settled(async () => (await filing.state()).trial?.state === "done");
        expect((await filing.state()).trial).toMatchObject({ of: 2, looked: 2, filed: [{ folder: "health", count: 1 }], left: 1 });
    });

    test("stops where no model answers at all, installers aside", async () => {
        const names = ["a.pdf", "b.pdf", "c.pdf", "d.pdf", "e.pdf", "f.pdf", "g.pdf", "h.pdf", "i.pdf"];
        const { filing, land, asked, settled } = await bench(Object.fromEntries(names.map((name) => [name, failing()])), { on: false, own: "missing" });
        for (const name of [...names, "Setup.exe"]) {
            await land(name, web("a.com"));
        }
        await filing.tryOut();
        await settled(async () => (await filing.state()).trial?.state === "failed");
        expect((await filing.state()).trial?.error).toBe("busy");
        expect(asked.length).toBeLessThan(names.length);
    });
});

test("lines and new folders come from the model that writes, and a line somebody wrote is kept", async () => {
    const { root, filing, land } = await bench({}, { reply: "1: Blood tests and prescriptions\n2: Wrong" });
    await filing.setFolder({ path: "money/invoices", line: "Bills I pay" });
    await filing.writeLines();
    const lines = async () => Object.fromEntries((await filing.state()).folders.map(({ path, line }) => [path, line]));
    expect(await lines()).toMatchObject({ "money/invoices": "Bills I pay", health: "Blood tests and prescriptions" });
    await filing.setFolder({ path: "money/invoices", line: "" });
    expect((await lines())["money/invoices"]).toBeUndefined();
    expect(await filing.setFolder({ path: "gone", line: "x" })).toBe(false);

    await land("fr-1.pdf", web("a.com"));
    await land("fr-2.pdf", web("b.com"));
    expect(await filing.makeFolder({ folder: "french", line: "French worksheets", files: ["downloads/fr-1.pdf", "downloads/fr-2.pdf", "downloads/gone.pdf"] })).toBe(2);
    expect((await lines())["french"]).toBe("French worksheets");
    await rm(join(root, "french"), { recursive: true });
    await mkdir(join(root, "french"));
});
