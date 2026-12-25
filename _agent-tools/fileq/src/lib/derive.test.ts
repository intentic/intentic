import { SHADOWED_DOCUMENT_EXTENSIONS, STATE_DIR } from "@intentic/constants";
import { documentExtensions } from "./formats.js";
import { ocrPageCap } from "./derivers/pdf.js";
import { ocrCapOf } from "./sidecar.js";
import { isDeriveIgnored } from "./derive.js";

test("machine subtrees, state, the reference shelf and agent worktrees never get a shadow; ordinary documents do", () => {
    const refused = ["node_modules/pkg/manual.pdf", `${STATE_DIR}/local/cache/derived/x.docx`, "refs/other-repo/spec.docx", ".claude/worktrees/fix/docs/a.pdf"];
    const kept = ["docs/spec.docx", "repo/assets/logo.png", "a repo/refs/inner.pdf"];
    expect([...refused, ...kept].filter(isDeriveIgnored)).toEqual(refused);
});

test("FILEQ_OCR_PAGES raises the page cap, nonsense leaves the default, and a rendering's cap is read back off its note", () => {
    const capWith = (value: string): number => {
        process.env["FILEQ_OCR_PAGES"] = value;
        try {
            return ocrPageCap();
        } finally {
            delete process.env["FILEQ_OCR_PAGES"];
        }
    };
    expect(["500", "lots", "-1"].map(capWith)).toEqual([500, 20, 20]);
    expect(ocrCapOf(["scanned: text recognised by OCR", "OCR stops at 20 pages: draw the rest with pdftoppm"])).toBe(20);
    expect(ocrCapOf(["scanned: text recognised by OCR"])).toBeUndefined();
});

test("fileq's document formats are the extensions searches treat as documents", () => {
    expect(documentExtensions()).toEqual([...SHADOWED_DOCUMENT_EXTENSIONS].toSorted());
});
