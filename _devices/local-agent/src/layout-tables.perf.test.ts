import { createHash } from "node:crypto";
import { fieldLines, footnoteLines, itemLines, pickLines, UNICODE, type Footnote, type Item, type Pen } from "./layout.js";

const digest = (lines: readonly string[]): string => createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16);

test("aligned table layouts read each item name and key once instead of re-measuring on every row", () => {
    let reads = 0;
    const pen: Pen = { colour: true, glyphs: UNICODE, width: 96 };

    const items: Item[] = Array.from({ length: 200 }, (_, i) => {
        const value = i % 5 === 0 ? `沙箱-${i}-😀` : `sandbox-${String(i).padStart(4, "0")}`;
        return {
            tone: i % 3 === 0 ? "warn" : "ok",
            get name() {
                reads += 1;
                return value;
            },
            meta: i % 10 === 0 ? undefined : `running · ${i}m`,
        };
    });

    const tuple = (left: string, right: string): Footnote => {
        const entry: [string, string] = [left, right];
        Object.defineProperty(entry, 0, {
            enumerable: true,
            get() {
                reads += 1;
                return left;
            },
        });
        return entry;
    };

    const fields: Footnote[] = Array.from({ length: 100 }, (_, i) => tuple(i % 4 === 0 ? `名前-${i}` : `Setting-${i}`, `value-${i}`));
    const footnotes: Footnote[] = Array.from({ length: 50 }, (_, i) => tuple(i % 3 === 0 ? `下载-${i}` : `action-${i}`, `intentic-machine cmd-${i}`));
    const picks: Footnote[] = Array.from({ length: 100 }, (_, i) => tuple(i % 4 === 0 ? `😀-${i}` : `option-${i}`, i % 7 === 0 ? "" : `state-${i}`));

    const rendered = [...itemLines(pen, items), ...fieldLines(pen, fields), ...footnoteLines(pen, footnotes), ...pickLines(pen, picks)];
    const measured = reads;

    expect(rendered).toHaveLength(450);
    const result = `${rendered.length} ${digest(rendered)}`;
    if (process.env["INTENTIC_PERF_PROBE"]) {
        process.stdout.write(`PERF local-agent-layout-tables ${measured} ${result}\n`);
    } else {
        expect(measured).toBeLessThanOrEqual(450);
    }
});
