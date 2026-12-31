import { charsOfTokens } from "@intentic/base/format";
import { LOCAL_DECISION_WINDOW } from "@intentic/sandbox-contract/models/endpoints/local-decision-models";
import { FILING_CHOICES } from "@intentic/sandbox-contract/schemas/filing";
import { readRoleAnswer, UnusableAnswerError } from "../engines/role-answer.js";
import type { PlaceFolder } from "./folders.js";
import { filingAsk, filingRequest, verdictOf } from "./judge.js";

const folder = (path: string, line?: string, holds: string[] = []): PlaceFolder => ({
    path,
    ...(line === undefined ? {} : { line }),
    holds,
    exts: new Set(holds.map((name) => name.slice(name.lastIndexOf(".") + 1))),
});
const optionsOf = (request: ReturnType<typeof filingRequest>) => request.questions["folder"]!.options;

test("a file is put as its name, its site and its first words, and the folders as what is said of them", () => {
    const request = filingRequest({ name: "document(3).pdf", from: { kind: "web", host: "billing.stripe.com" }, opening: "Invoice number 88" }, [
        folder("money/invoices", "Bills I have to pay.", ["2026-10 electricity.pdf"]),
        folder("new"),
    ]);
    expect(request.state).toBe("FILE: document(3).pdf\nFROM: billing.stripe.com\nIT BEGINS: Invoice number 88");
    expect(optionsOf(request)).toEqual({
        downloads: expect.stringContaining("None of the other folders"),
        "money/invoices": "Bills I have to pay. Holds: 2026-10 electricity.pdf",
        new: null,
    });
});

test("of more folders than the model can read at once, the nearest are asked about", () => {
    const many = Array.from({ length: 80 }, (_, at) => folder(`clients/client-${String(at)}`, `Everything we make for client number ${String(at)}, contracts and drafts`, ["contract-signed-by-both-sides.docx", "brief.docx", "notes.docx"]));
    const request = filingRequest({ name: "Acme bakery logo.svg" }, [...many, folder("clients/acme", "Website of Acme Bakery", ["logo-old.svg"])]);
    const names = Object.keys(optionsOf(request));
    expect(names).toContain("clients/acme");
    expect(names.length).toBeLessThanOrEqual(FILING_CHOICES + 1);
    expect(JSON.stringify(request).length).toBeLessThan(charsOfTokens(LOCAL_DECISION_WINDOW));
});

test.each([
    [{ choice: "money", probability: 0.93 }, { folder: "money", sure: true }],
    [{ choice: "money", probability: 0.62 }, { folder: "money", sure: false }],
    [{ choice: "money", probability: 0.4 }, undefined],
    [{ choice: "downloads", probability: 0.99 }, undefined],
])("%o comes to %o", (answer, verdict) => {
    expect(verdictOf(answer)).toEqual(verdict);
});

describe("a model that writes", () => {
    const ask = filingAsk(
        filingRequest({ name: "FV_12.pdf", from: { kind: "web", host: "moj.orange.pl" } }, [folder("money/invoices", "Bills I have to pay."), folder("health"), folder("work/site")]),
    );

    test("is put the same folders by number, and the file as what was said of it", () => {
        expect(ask.prompt).toMatch(/^0\. None of the other folders/mu);
        expect(ask.prompt).toContain("\n1. money/invoices - Bills I have to pay.\n2. health\n3. work/site\n");
        expect(ask.prompt).toContain("\nFILE: FV_12.pdf\nFROM: moj.orange.pl\n");
    });

    test.each([
        ["1 SURE", { folder: "money/invoices", sure: true }],
        ["**1** sure.", { folder: "money/invoices", sure: true }],
        ["3", { folder: "work/site", sure: false }],
        ["3 surely not", { folder: "work/site", sure: false }],
        ["0", undefined],
        ["0 SURE", undefined],
    ])("answers %o, which comes to %o", (reply, verdict) => {
        expect(readRoleAnswer(ask.answer, reply)).toEqual(verdict);
    });

    test.each(["4 SURE", "money/invoices", "", "12"])("answers %o, which is no answer and goes to the next model", (reply) => {
        expect(() => readRoleAnswer(ask.answer, reply)).toThrow(UnusableAnswerError);
    });

    test("and a decision model that is not sure has answered, so no other is asked", () => {
        expect(ask.decision?.read({ folder: { choice: "health", probability: 0.3 } })).toBeUndefined();
        expect(ask.decision?.read({ folder: { choice: "health", probability: 0.9 } })).toEqual({ folder: "health", sure: true });
        expect(() => ask.decision?.read({})).toThrow(UnusableAnswerError);
    });
});

describe("optional changes in the same filing decision", () => {
    const places = [folder("pictures", "Product photos, WebP at most 1200 px, lowercase, no metadata", ["front.webp"])];
    const ask = filingAsk(filingRequest({ name: "FRONT.png", reformat: true }, places));
    const picked = (choice: string, probability = 0.96) => ({ choice, probability });

    test("only asks applicable questions, with the folder evidence shared", () => {
        expect(Object.keys(filingRequest({ name: "x.png" }, places).questions)).toEqual(["folder"]);
        expect(Object.keys(filingRequest({ name: "x.pdf", reformat: true }, places).questions)).toEqual(["folder", "naming"]);
        expect(Object.keys(ask.decision!.request.questions)).toEqual(["folder", "naming", "format", "width", "metadata"]);
        expect(ask.decision!.request.questions["format"]!.options["webp"]).toBe("Product photos");
    });
    test("each choice needs its own confidence, and a sure folder", () => {
        const choices = { format: picked("webp"), width: picked("1200"), naming: picked("lowercase", 0.81), metadata: picked("strip", 0.4) };
        expect(ask.decision!.read({ folder: picked("pictures"), ...choices })).toEqual({
            folder: "pictures",
            sure: true,
            changes: { format: "webp", width: 1200 },
        });
        expect(ask.decision!.read({ folder: picked("pictures", 0.75), ...choices })).toEqual({ folder: "pictures", sure: false });
        expect(ask.decision!.read({ folder: picked("pictures"), format: picked("tiff"), width: picked("20") })).toEqual({
            folder: "pictures",
            sure: true,
        });
    });
    test("rejects a high-confidence convention from a different destination, and ambiguous examples", () => {
        const request = filingRequest({ name: "x.png", reformat: true }, [
            folder("art", "Art, originals only", ["one.jpg", "two.jpg"]),
            folder("store", "Products", ["green-mug.webp", "blue-jug.webp"]),
            folder("mixed", "Photos", ["one.jpg", "two.png"]),
        ]);
        expect(request.questions["format"]!.options).toEqual({ keep: expect.any(String), webp: "Products" });
        const read = filingAsk(request).decision!.read;
        const choices = { format: picked("webp"), naming: picked("kebab") };
        expect(read({ ...choices, folder: picked("store") })?.changes).toEqual({ format: "webp", naming: "kebab" });
        expect(read({ ...choices, folder: picked("art") })?.changes).toBeUndefined();
        expect(read({ ...choices, folder: picked("mixed") })?.changes).toBeUndefined();
    });
    test("a writing model can only select the same options with independent SUREs", () => {
        expect(readRoleAnswer(ask.answer, "1 SURE\nformat=webp SURE\nwidth=1200\nnaming=../../escape SURE")).toEqual({
            folder: "pictures",
            sure: true,
            changes: { format: "webp" },
        });
        expect(readRoleAnswer(ask.answer, "1 SURE\nformat=jpeg SURE\nformat=png SURE")).toEqual({ folder: "pictures", sure: true });
    });
});
