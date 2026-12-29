import { DOWNLOADS_FOLDER } from "../workspace/downloads/landing.js";
import { freshFiling, type StoredFiling } from "./filing-store.js";
import { folderRenamed, learned, ruleFor, ruleKeyOf } from "./rules.js";

const web = (host: string) => ({ kind: "web", host }) as const;
const bill = ruleKeyOf(web("moj.orange.pl"), "FV_2026_12.pdf")!;
const id = () => "r1";

describe("what a file is remembered by", () => {
    test("its site and its extension", () => {
        expect(ruleKeyOf(web("www.Orange.pl"), "a.PDF")).toEqual({ host: "orange.pl", ext: "pdf" });
    });

    test.each(["mail.google.com", "web.whatsapp.com", "github.com", "bucket.s3.amazonaws.com", "127.0.0.1", "192.168.1.4:8080"])("nothing on %s, which serves everybody's files", (host) => {
        expect(ruleKeyOf(web(host), "a.pdf")).toBeUndefined();
    });

    test("nothing for an installer, or for a file no site gave", () => {
        expect(ruleKeyOf(web("vendor.com"), "Setup.exe")).toBeUndefined();
        expect(ruleKeyOf({ kind: "computer", name: "laptop" }, "a.pdf")).toBeUndefined();
        expect(ruleKeyOf(undefined, "a.pdf")).toBeUndefined();
    });
});

describe("what a move teaches", () => {
    const after = (...moves: { at: number; to: string; filed?: boolean }[]): StoredFiling =>
        moves.reduce((held, { filed = false, ...move }) => learned(held, { key: bill, ...move, filed }, id).held, freshFiling());

    test("the next of its kind goes the same way", () => {
        expect(ruleFor(after({ at: 1, to: "money/invoices" }).rules, bill)).toMatchObject({ folder: "money/invoices", host: "moj.orange.pl", ext: "pdf" });
    });

    test("the same file moved again corrects it", () => {
        const held = after({ at: 1, to: "money/taxes" }, { at: 1, to: "money/invoices" });
        expect(ruleFor(held.rules, bill)?.folder).toBe("money/invoices");
        expect(held.mixed).toEqual([]);
    });

    test("another file sent elsewhere says the site tells nothing, for good", () => {
        const held = after({ at: 1, to: "money/invoices" }, { at: 2, to: "clients/acme" }, { at: 3, to: "money/invoices" });
        expect(held.rules).toEqual([]);
        expect(held.mixed).toEqual(["moj.orange.pl pdf"]);
    });

    test("somebody's own move taken back takes its rule with it", () => {
        const held = after({ at: 1, to: "money/invoices" }, { at: 1, to: DOWNLOADS_FOLDER });
        expect(held.rules).toEqual([]);
        expect(held.mixed).toEqual([]);
    });

    test("a file the sandbox filed, put back, keeps the next one in Downloads", () => {
        expect(ruleFor(after({ at: 1, to: DOWNLOADS_FOLDER, filed: true }).rules, bill)?.folder).toBe(DOWNLOADS_FOLDER);
    });
});

test("a renamed folder takes its line and its rules along", () => {
    const held: StoredFiling = { ...freshFiling(), folders: { "money/invoices": { line: "Bills" }, health: { line: "Results" } }, rules: [{ id: "r1", ...bill, folder: "money/invoices", of: 1 }] };
    const next = folderRenamed(held, "money", "finance");
    expect(Object.keys(next.folders)).toEqual(["finance/invoices", "health"]);
    expect(next.rules[0]?.folder).toBe("finance/invoices");
    expect(folderRenamed(held, "mon", "x")).toBe(held);
});
