import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { landedFiles } from "../sends/downloads-list.js";
import { arrivalsIn, placeArrivalsBy, restoreArrival } from "../workspace/downloads/landing.js";
import { bench, sure, web } from "./filing.testing.js";
import { planFor } from "./reformat.js";

afterEach(() => placeArrivalsBy(undefined));

const name = "Green Mug.png";
const folder = "health";
const source = web("pictures.test");
const choices = { format: sure("webp"), width: sure("512"), naming: sure("kebab"), metadata: sure("strip") };
const photo = async () =>
    sharp({ create: { width: 1024, height: 768, channels: 4, background: "#12aa0088" } })
        .png()
        .withMetadata()
        .toBuffer();
const ready = async (on = true) => {
    const made = await bench({ [name]: sure(folder) }, { choices, on });
    await made.filing.setFolder({ path: folder, line: "WebP pictures, max width 512 px, kebab-case without metadata" });
    await made.filing.set({ reformat: true });
    return made;
};

test("opt-in, one decision, real resized image, original name and bytes restored after a collision", async () => {
    const { land, root, asked, filing } = await ready();
    const bytes = await photo();
    await writeFile(join(root, "health/green-mug.webp"), "keep");
    expect(await land(name, source, bytes)).toBe("health/green-mug (1).webp");
    expect(asked).toEqual([name]);
    const path = "health/green-mug (1).webp";
    const image = await readFile(join(root, path));
    expect(await sharp(image).metadata()).toMatchObject({ format: "webp", width: 512, height: 384, hasAlpha: true });
    expect((await sharp(image).metadata()).exif).toBeUndefined();
    expect((await landedFiles(root)).files[0]).toMatchObject({ path, original: name, size: image.length });
    await writeFile(join(root, folder, name), "occupied");
    expect(await restoreArrival(root, path)).toBe("health/Green Mug (1).png");
    expect(await readFile(join(root, "health/Green Mug (1).png"))).toEqual(bytes);
    expect(await readFile(join(root, folder, name), "utf8")).toBe("occupied");
    expect(await readdir(join(root, folder))).not.toContain("green-mug (1).webp");
    expect((await arrivalsIn(root))[0]?.original).toBeUndefined();
    expect((await filing.state()).rules).toEqual([]);
});

test("trial shows a plan while filing is off without modifying any file", async () => {
    const { land, root, filing, settled } = await ready(false);
    const bytes = await photo();
    await land(name, source, bytes);
    await filing.tryOut();
    await settled(async () => (await filing.state()).trial?.state === "done");
    expect((await filing.state()).trial?.changes).toEqual([{ before: name, after: "green-mug.webp", folder, width: 512, strip: true }]);
    expect(await readFile(join(root, "downloads", name))).toEqual(bytes);
    expect(await readdir(join(root, folder))).toEqual(["blood.pdf"]);
    expect((await arrivalsIn(root))[0]?.original).toBeUndefined();
});

test("a same-name resize can be undone but an edit of the same size is never overwritten", async () => {
    const { land, filing, root } = await bench({ [name]: sure(folder) }, { choices: { width: sure("512") } });
    await filing.setFolder({ path: folder, line: "Product photos, 512 px" });
    await filing.set({ reformat: true });
    const bytes = await photo();
    const path = "health/Green Mug.png";
    expect(await land(name, source, bytes)).toBe(path);
    const target = join(root, path);
    const resized = await readFile(target);
    expect((await sharp(resized).metadata()).width).toBe(512);
    expect((await sharp(resized).metadata()).exif).toBeInstanceOf(Buffer);
    const edit = Buffer.alloc(resized.length, 7);
    await writeFile(target, edit);
    expect(await restoreArrival(root, path)).toBeUndefined();
    expect(await readFile(target)).toEqual(edit);
    await writeFile(target, resized);
    expect(await restoreArrival(root, path)).toBe(path);
    expect(await readFile(target)).toEqual(bytes);
});

test("no opt-in, no granted filing, or no readable image leaves the original bytes intact", async () => {
    const { land, root, filing } = await bench(
        { [name]: sure(folder), "Broken.png": sure(folder), "logo.png": sure("site/public/images") },
        { choices },
    );
    const bytes = await photo();
    expect(await land(name, source, bytes)).toBe("health/Green Mug.png");
    await filing.setFolder({ path: folder, line: "Product photos, WebP, kebab-case" });
    await filing.set({ reformat: true });
    expect(await land("logo.png", source, bytes)).toBe("downloads/logo.png");
    expect(await land(name, { kind: "contact", contact: "a", name: "A" }, bytes)).toBe("downloads/Green Mug.png");
    expect(await land("Broken.png", source, "not a PNG")).toBe("health/broken.png");
    expect(await readFile(join(root, "health/broken.png"), "utf8")).toBe("not a PNG");
    expect(await readFile(join(root, "health/Green Mug.png"))).toEqual(bytes);
});

test("rename only, date in UTC, normalization and no enlargement or loss of alpha", async () => {
    const { land, filing, root } = await bench({ "Bank Bill.pdf": sure("money/invoices") }, { choices });
    await filing.setFolder({ path: "money/invoices", line: "Bills and invoices, kebab-case" });
    await filing.set({ reformat: true });
    expect(await land("Bank Bill.pdf", source)).toBe("money/invoices/bank-bill.pdf");
    expect((await arrivalsIn(root))[0]?.original).toEqual({ name: "Bank Bill.pdf" });
    expect(await restoreArrival(root, "money/invoices/bank-bill.pdf")).toBe("money/invoices/Bank Bill.pdf");
    expect(planFor("Bank Bill.pdf", 0, { naming: "dated" })).toEqual({ name: "1970-01-01-Bank Bill.pdf" });
    expect(planFor("A__file.pdf", 0, { naming: "normalize" })).toEqual({ name: "A file.pdf" });
    expect(
        planFor("x.png", 0, { format: "jpeg", width: 512 }, { width: 256, format: "png", digest: "", alpha: true, metadata: false }),
    ).toBeUndefined();
});

test("a learned folder wins even when the optional formatting decision is late", async () => {
    const late = Promise.withResolvers<ReturnType<typeof sure>>();
    const { land, filing, root } = await bench({ [name]: late.promise }, { choices, patienceMs: 100 });
    await filing.setFolder({ path: folder, line: "Product photos, WebP, kebab-case" });
    await filing.set({ reformat: true });
    await land("First.png", source);
    await filing.file("downloads/First.png", folder);
    const bytes = await photo();
    expect(await land(name, source, bytes)).toBe("health/Green Mug.png");
    late.resolve(sure(folder));
    expect(await readFile(join(root, folder, name))).toEqual(bytes);
    expect((await arrivalsIn(root))[0]?.original).toBeUndefined();
});

test("a failed conversion lands the unmodified original with its own extension", async () => {
    const { land, root } = await ready();
    // Header and metadata are readable but there is no complete image to encode.
    const bytes = await photo();
    const broken = bytes.subarray(0, bytes.indexOf("IDAT") + 12);
    expect((await sharp(broken).metadata()).width).toBe(1024);
    expect(await land(name, source, broken)).toBe("health/Green Mug.png");
    expect(await readFile(join(root, folder, name))).toEqual(broken);
    expect((await arrivalsIn(root))[0]?.original).toBeUndefined();
});

test.each([
    ["jpeg", "jpg", "jpeg"],
    ["avif", "avif", "heif"],
    ["png", "png", "png"],
] as const)("encodes %s with matching bytes and suffix", async (format, suffix, encoded) => {
    const incoming = "Mug.webp";
    const { land, root, filing } = await bench({ [incoming]: sure(folder) }, { choices: { format: sure(format) } });
    await filing.setFolder({ path: folder, line: `Product photos, ${format}` });
    await filing.set({ reformat: true });
    const input = await sharp({ create: { width: 60, height: 40, channels: 3, background: "blue" } }).webp().toBuffer();
    const path = `health/Mug.${suffix}`;
    expect(await land(incoming, source, input)).toBe(path);
    expect(await sharp(join(root, path)).metadata()).toMatchObject({ format: encoded, width: 60, height: 40 });
    expect(await restoreArrival(root, path)).toBe(`health/${incoming}`);
    expect(await readFile(join(root, folder, incoming))).toEqual(input);
});
