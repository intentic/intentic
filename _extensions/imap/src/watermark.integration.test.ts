import { mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readWatermark, resumePoint, watermarkPath, writeWatermark } from "./watermark.js";

const current = { mailbox: "INBOX", uidValidity: "111", uidNext: 500 };

test.each([
    ["nothing stored", undefined, { lastUid: 499, baselined: true }],
    ["another mailbox generation", { mailbox: "INBOX", uidValidity: "222", lastUid: 400 }, { lastUid: 499, baselined: true }],
    ["another watched folder", { mailbox: "Archive", uidValidity: "111", lastUid: 400 }, { lastUid: 499, baselined: true }],
    ["the same mailbox", { mailbox: "INBOX", uidValidity: "111", lastUid: 400 }, { lastUid: 400, baselined: false }],
])("resumePoint with %s", (_what, stored, point) => {
    expect(resumePoint(stored, current)).toEqual(point);
});

test("watermark roundtrips through its file; missing and corrupt files read as absent, the corrupt ones reported", async () => {
    const root = mkdtempSync(join(tmpdir(), "imap-mark-"));
    const path = watermarkPath(root, "../work");
    expect(dirname(path)).toBe(root);
    const reported: string[] = [];
    const report = (detail: string): void => void reported.push(detail);
    expect(await readWatermark(path, report)).toBeUndefined();
    expect(reported).toEqual([]);

    const mark = { mailbox: "INBOX", uidValidity: "9007199254740993", lastUid: 42 };
    await writeWatermark(path, mark);
    expect(await readWatermark(path, report)).toEqual(mark);

    await writeFile(path, "{not json");
    expect(await readWatermark(path, report)).toBeUndefined();
    await writeFile(path, JSON.stringify({ mailbox: "INBOX", uidValidity: 111, lastUid: 42 }));
    expect(await readWatermark(path, report)).toBeUndefined();
    expect(reported).toEqual([expect.stringMatching(/^not JSON: /), "not a watermark: mailbox, uidValidity or lastUid is missing or mistyped"]);
});

/* A MARK THAT COULD NOT BE READ IS NOT A MISSING ONE: reading it as absent re-baselines, and the baseline is written over
 * it, so every message from the downtime would be skipped without a word. */
test("readWatermark throws on a read that failed rather than reading it as no watermark", async () => {
    const root = mkdtempSync(join(tmpdir(), "imap-mark-"));
    const path = watermarkPath(root, "work");
    await mkdir(path, { recursive: true });
    await expect(readWatermark(path, () => undefined)).rejects.toMatchObject({ code: "EISDIR" });
});
