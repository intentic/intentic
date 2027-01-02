import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { grantWith } from "../device-testing.js";
import { editTextFile, readTextFile, writeTextFile } from "./files.js";

test("reading, editing and overwriting large LF and CRLF files avoids full-file line splits and double stat calls", async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "machine-file-decode-")));
    const lfPath = join(dir, "lf.txt");
    const crlfPath = join(dir, "crlf.txt");
    const lfBody = `${Array.from({ length: 15_000 }, (_, i) => `line-${i} value`).join("\n")}\n`;
    const crlfBody = `${Array.from({ length: 15_000 }, (_, i) => `row-${i} value`).join("\r\n")}\r\n`;
    fs.writeFileSync(lfPath, lfBody, "utf8");
    fs.writeFileSync(crlfPath, crlfBody, "utf8");

    const scopes = grantWith(["write"], { roots: dir });
    const revOf = (note: string): string => /Revision ([0-9a-f]{16})\b/.exec(note)?.[1] ?? "";

    const statSpy = jest.spyOn(fsp, "stat");
    const splitSpy = jest.spyOn(String.prototype, "split");
    try {
        const lfRead = await readTextFile(lfPath, {}, scopes);
        const crlfRead = await readTextFile(crlfPath, {}, scopes);
        const lfEdit = await editTextFile(
            lfPath,
            { oldString: "line-100 value", newString: "line-100 updated", revision: revOf(lfRead.note) },
            scopes,
        );
        const crlfWrite = await writeTextFile(crlfPath, crlfRead.text.replace("row-100 value", "row-100 updated"), revOf(crlfRead.note), scopes);
        const lfAgain = await editTextFile(lfPath, { oldString: "line-200 value", newString: "line-200 updated", revision: revOf(lfEdit) }, scopes);

        const targetStats = statSpy.mock.calls.filter(([target]) => target === lfPath || target === crlfPath).length;
        const newlineSplits = splitSpy.mock.calls.filter(([sep]) => Object.is(sep, "\n")).length;
        const measured = targetStats + newlineSplits;

        expect(lfRead.note).toContain("All 15000 lines.");
        expect(crlfRead.note).toContain("All 15000 lines.");
        expect(crlfRead.note).toContain("CRLF");
        expect(crlfWrite).toContain("CRLF");
        expect(lfAgain).toContain("Edited ");
        expect(fs.readFileSync(crlfPath, "utf8")).toContain("row-100 updated\r\n");

        const result = `${revOf(lfRead.note)}/${revOf(crlfRead.note)}/${revOf(lfAgain)}/${revOf(crlfWrite)}`;
        if (process.env["INTENTIC_PERF_PROBE"]) {
            process.stdout.write(`PERF machine-file-decode ${measured} ${result}\n`);
        } else {
            expect(measured).toBeLessThanOrEqual(5);
        }
    } finally {
        statSpy.mockRestore();
        splitSpy.mockRestore();
        fs.rmSync(dir, { force: true, recursive: true });
    }
});
