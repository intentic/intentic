import { join } from "node:path";
import { diskTree } from "../workspace/disk-tree.testing.js";
import { openingOf } from "./opening.js";

test("the first words of a text, on one line", async () => {
    const root = await diskTree({ incoming: `<html><title>Bill</title>\n\n  Due   ${"x".repeat(900)}` });
    const opening = await openingOf({ file: join(root, "incoming"), name: "bill.html", size: 20 });
    expect(opening).toStartWith("Bill Due xxx");
    expect(opening).toHaveLength(400);
});

test("a document is read by its own tool, one without a name yet under the name it will have", async () => {
    const root = await diskTree({ incoming: "x" });
    const ran: string[][] = [];
    const exec = async (command: string, args: string[]) => {
        ran.push([command, ...args]);
        return { stdout: "Invoice\nnumber 88" };
    };
    expect(await openingOf({ file: join(root, "incoming"), name: "Bill.PDF", size: 1 }, { exec })).toBe("Invoice number 88");
    expect(await openingOf({ file: join(root, "incoming"), name: "Bill.docx", size: 1 }, { exec })).toBe("Invoice number 88");
    expect(ran[0]?.[0]).toBe("pdftotext");
    expect(ran[1]?.at(-1)).toEndWith("file.docx");
});

test("nothing for a picture, a huge file, or one that does not open", async () => {
    const exec = async () => {
        throw new Error("damaged");
    };
    expect(await openingOf({ file: "/nowhere", name: "a.jpg", size: 1 }, { exec })).toBeUndefined();
    expect(await openingOf({ file: "/nowhere", name: "a.pdf", size: 10 ** 9 }, { exec })).toBeUndefined();
    expect(await openingOf({ file: "/nowhere", name: "a.pdf", size: 1 }, { exec })).toBeUndefined();
    expect(await openingOf({ file: "/nowhere", name: "a.txt", size: 1 })).toBeUndefined();
});
