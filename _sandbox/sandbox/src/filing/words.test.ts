import { readRoleAnswer } from "../engines/role-answer.js";
import { linesAsk, newFoldersAsk } from "./words.js";

const place = (path: string, line?: string) => ({ path, ...(line === undefined ? {} : { line }), holds: ["a.pdf"], exts: new Set(["pdf"]) });

test("a line is read back for each folder that had none", () => {
    const ask = linesAsk([place("money/invoices"), place("health", "Results"), place("books")]);
    expect(ask.prompt).toContain("1. money/invoices (a.pdf)\n2. books (a.pdf)");
    expect(readRoleAnswer(ask.answer, "1: **Bills and invoices to pay or keep.**\n2) Books to read\n7: nothing")).toEqual({
        "money/invoices": "Bills and invoices to pay or keep",
        books: "Books to read",
    });
    expect(() => readRoleAnswer(ask.answer, "These all look like papers.")).toThrow("described none of the folders");
});

describe("new folders", () => {
    const files = ["fr-1.pdf", "fr-2.pdf", "cat.gif", "fr-3.pdf"].map((name) => ({ path: `downloads/${name}`, name, site: "duolingo.com" }));
    const read = (reply: string) => readRoleAnswer(newFoldersAsk(files, [place("money")]).answer, reply);

    test("take at least two files each, and a file goes to one of them", () => {
        expect(read("french | French worksheets | 1, 2, 4\nanimals | Cats | 3\nlanguages | More | 4, 1, 3")).toEqual([
            { folder: "french", line: "French worksheets", files: ["downloads/fr-1.pdf", "downloads/fr-2.pdf", "downloads/fr-3.pdf"] },
        ]);
    });

    test("are never one that is there, one outside the workspace, or none", () => {
        expect(read("Money | Bills | 1, 2\n../out | x y | 1, 2\n.hidden | x y | 1, 2\ndownloads | x y | 1, 2")).toEqual([]);
        expect(read("NONE")).toEqual([]);
    });
});
