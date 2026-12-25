import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import { ARTIFACTS_DIR, artifactPathOf } from "./artifacts-dir.js";
import { FILE_REF, fileMentions, fileOfHref, isExternalHref, mentionKey, namesFile, parseRef } from "./file-mentions.js";

describe("fileMentions", () => {
    test("collects link targets, whole inline code and paths in prose, each once", () => {
        const said = [
            "The plan is [cut-over.md](blood-port/cut-over.md:12) and `upstream-reports.md`.",
            "Fixed in src/foo.ts:42, see `src/foo.ts` and ![shot](a/shots/a.png).",
        ].join("\n");
        expect(fileMentions(said)).toEqual([
            "blood-port/cut-over.md",
            "a/shots/a.png",
            "upstream-reports.md",
            "src/foo.ts",
        ]);
    });

    test("takes a folder and a name with spaces only as whole inline code", () => {
        expect(fileMentions(`In \`${ARTIFACTS_DIR}blood-port/\` and \`reports/My plan.pdf\`.`)).toEqual([
            `${ARTIFACTS_DIR}blood-port`,
            "reports/My plan.pdf",
        ]);
        expect(fileMentions("Moved to reports/ and My plan.pdf.")).toEqual([]);
    });

    test("reads an escaped or angle-bracketed target back as the file's own name", () => {
        expect(fileMentions("[a](reports/My%20plan.pdf) [b](<reports/Your plan.pdf>) [c](reports/a(1).md)")).toEqual([
            "reports/My plan.pdf",
            "reports/Your plan.pdf",
            "reports/a(1).md",
        ]);
    });

    test("finds the path inside a command, and the command names nothing itself", () => {
        expect(fileMentions("Run `cat a/b.md`.")).toContain("a/b.md");
    });

    test("leaves out fenced code, a fence in a list and an unclosed one included", () => {
        expect(fileMentions("```\nsrc/a.ts\n```\nthen src/b.ts")).toEqual(["src/b.ts"]);
        expect(fileMentions("- ~~~sh\n  cat src/a.ts\n  ~~~\n")).toEqual([]);
        expect(fileMentions("src/b.ts\n````md\n```\nsrc/a.ts\n```\n")).toEqual(["src/b.ts"]);
    });

    test("leaves out addresses", () => {
        expect(fileMentions("[x](https://example.com/a/b.md), https://example.com/a/b.md, [y](#part) and mail a@b.co")).toEqual([]);
    });

    // A table row quoted as code stopped the disk clean-up that looks every mention up (2026-12-25).
    test("leaves out what no file can be called: a name past 255 bytes, or one holding a NUL", () => {
        const row = `| reports/ | ${"what it found, ".repeat(60)}|`;
        const long = "x".repeat(256);
        expect(fileMentions(`\`${row}\` [a](a/b%00.md) [b](${long}/c.md) a/${long}.md and a/b.md`)).toEqual(["a/b.md"]);
    });
});

describe("a link's target", () => {
    test("loses the schemes that only mean something inside the container", () => {
        for (const href of ["file:///work/a.md", "file://localhost/work/a.md", "file:/work/a.md", "sandbox:/work/a.md"]) {
            expect(fileOfHref(href)).toBe("/work/a.md");
            expect(isExternalHref(href)).toBe(false);
        }
    });

    test("is no file when it is an address of its own", () => {
        for (const href of ["https://example.com/a.md", "mailto:a@b.co", "//host/a.md", "file://nas/share/a.md"]) {
            expect(fileOfHref(href)).toBeUndefined();
            expect(isExternalHref(href)).toBe(true);
        }
        expect(fileOfHref("#part")).toBeUndefined();
    });

    test("keeps a stray percent sign", () => {
        expect(fileOfHref("reports/100%.md")).toBe("reports/100%.md");
    });
});

describe("namesFile", () => {
    test("is a path, a bare name with an extension, or a bare folder closed by a slash", () => {
        for (const code of ["a/b", "a/b.md:12", "shot.png", " shot.png ", "reports/"]) {
            expect(namesFile(code)).toBe(true);
        }
        for (const code of ["useChat", "two words.md", "https://example.com/a", "4.5", ""]) {
            expect(namesFile(code)).toBe(false);
        }
    });

    test("counts a name's length in bytes, each folder on its own", () => {
        expect(namesFile(`${"x".repeat(255)}/${"ż".repeat(127)}`)).toBe(true);
        expect(namesFile(`a/${"ż".repeat(128)}`)).toBe(false);
    });
});

test("mentionKey drops the line, the closing slash and the spaces around", () => {
    expect(["a/b.md:12:3", "a/b.md#L4-L9", "a/b/", " a/b ", "/"].map(mentionKey)).toEqual(["a/b.md", "a/b.md", "a/b", "a/b", "/"]);
});

describe("artifactPathOf", () => {
    const report = `${ARTIFACTS_DIR}blood-port/cut-over.md`;

    test("is the same path from every copy's root", () => {
        for (const written of [report, `./${report}`, `${WORKSPACE_ROOT}/${report}`, `${HISTORY_ROOT}/worktrees/agent-7/${report}`]) {
            expect(artifactPathOf(written)).toBe(report);
        }
        expect(artifactPathOf(`${ARTIFACTS_DIR}blood-port/`)).toBe(`${ARTIFACTS_DIR}blood-port`);
    });

    test("is nothing for a path that does not spell the folder out, or leaves it", () => {
        for (const written of [
            "blood-port/cut-over.md",
            ARTIFACTS_DIR,
            `repo/${report}`,
            `${ARTIFACTS_DIR}../secrets/auth`,
            `${ARTIFACTS_DIR.slice(0, -1)}-old/a.md`,
        ]) {
            expect(artifactPathOf(written)).toBeUndefined();
        }
    });
});

describe("parseRef", () => {
    test("splits colon and paren line[:col] tails to the 1-based line", () => {
        expect(parseRef("src/foo.ts:12:3")).toEqual({ path: "src/foo.ts", line: 12 });
        expect(parseRef("src/foo.ts:9")).toEqual({ path: "src/foo.ts", line: 9 });
        expect(parseRef("src/foo.ts(12,4)")).toEqual({ path: "src/foo.ts", line: 12 });
        expect(parseRef("src/foo.ts")).toEqual({ path: "src/foo.ts" });
    });

    test("reads a #L anchor, range and all", () => {
        for (const written of ["src/foo.ts#L12", "src/foo.ts#L12-L20", "src/foo.ts#L12-20"]) {
            expect(parseRef(written)).toEqual({ path: "src/foo.ts", line: 12 });
        }
    });
});

// Shared by the terminal's link addon and chat's markdown linkifier: too loose and ordinary prose sprouts dead links.
describe("FILE_REF", () => {
    const matchOf = (text: string): string | undefined => FILE_REF.exec(text)?.[0];

    test("matches the reference forms tools and agents emit", () => {
        expect(matchOf("see src/foo.ts for details")).toBe("src/foo.ts");
        expect(matchOf("at ./src/foo.ts:42")).toBe("./src/foo.ts:42");
        expect(matchOf("/work/src/foo.ts:12:3")).toBe("/work/src/foo.ts:12:3");
        expect(matchOf("src/foo.ts(12,4)")).toBe("src/foo.ts(12,4)");
        expect(matchOf("dist/archive.7z")).toBe("dist/archive.7z");
    });

    test("needs a directory segment and an extension with a letter, so ordinary words are never links", () => {
        for (const text of [
            "run package.json through it",
            "import from @intentic/ui",
            "the and/or case",
            "ratio 3/4.5",
            "see v1.2/3.4 for details",
            "scores 10/9.5 overall",
        ]) {
            expect(matchOf(text)).toBeUndefined();
        }
    });

    test("does not start mid-token inside a URL: the URL linker owns that", () => {
        expect(matchOf("https://example.com/foo.ts")).toBeUndefined();
    });
});
