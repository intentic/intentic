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
