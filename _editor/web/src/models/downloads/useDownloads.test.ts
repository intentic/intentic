import type { DownloadedFile } from "@intentic/sandbox-contract/schemas/sends";
import { downloadLine } from "./useDownloads";

// What stands under a file's name in the list of what arrived.

const NOW = 1_800_000_000_000;
const file = (over: Partial<DownloadedFile>): DownloadedFile => ({ id: `f`, name: `orders.csv`, at: NOW - 120_000, state: `here`, ...over });

it(`says how far one on its way is, and off which site`, () => {
    const from = { kind: `web`, host: `data.example.com` } as const;
    expect(downloadLine(file({ state: `arriving`, received: 1024 ** 2, size: 4 * 1024 ** 2, from }), NOW)).toBe(
        `1.0 MB of 4.0 MB · data.example.com`,
    );
    expect(downloadLine(file({ state: `arriving`, received: 1024 ** 2 }), NOW)).toBe(`1.0 MB so far`);
});

it(`says what stopped one that failed, or else where it was coming from`, () => {
    const from = { kind: `computer`, name: `ada-laptop` } as const;
    expect(downloadLine(file({ state: `failed`, error: `The disk is full.`, from }), NOW)).toBe(`Failed · The disk is full.`);
    expect(downloadLine(file({ state: `failed`, from }), NOW)).toBe(`Failed · ada-laptop`);
});

it(`says the size, when it came and from whom of one that is here, and leaves out what nobody knows`, () => {
    expect(downloadLine(file({ size: 2048, from: { kind: `contact`, contact: `c-desk`, name: `research-desk` } }), NOW)).toBe(
        `2.0 KB · 2m ago · research-desk`,
    );
    expect(downloadLine(file({ from: { kind: `sandbox` } }), NOW)).toBe(`2m ago`);
    expect(downloadLine(file({ size: 2048, folder: `money/invoices` }), NOW)).toBe(`2m ago`);
    expect(downloadLine(file({ size: 2048, onPc: true, from: { kind: `web`, host: `bank.example` } }), NOW)).toBe(`On the PC · 2m ago · bank.example`);
});
