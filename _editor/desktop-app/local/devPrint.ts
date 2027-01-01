import type { InvokeArgs } from "@tauri-apps/api/core";
import type { LocalPrinting, LocalPrintSheet } from "@intentic/web/local-host";
import type { IntenticOsPrinter, IntenticOsPrintOptions } from "@intentic/sandbox-contract/schemas/intentic-os-printers";

/* A PAGE PRINTED, STOOD IN FOR ON A DEV SERVER (src-tauri/src/browser/printing.rs, and `ic os printers` behind it): `?print`
   opens the sheet over the first page as it comes up, and the menu's row over any. `?print=<how>`, several with commas between:
   `none`, `mono`, `paperless`, `signin`, `away`, `low` and `many` are the printers there are; `down` is a system that cannot tell; `long` is a
   page with a long name on many sheets, `pdf` a file that is printed as it is, `locked` one that asks for a password, `broken`
   one no printer reads, `refused` a printer that takes nothing, `unlaid` a page that cannot be laid out, `slow` one that takes three
   seconds to be. */

const query = new URLSearchParams(location.search);
const how = new Set((query.get(`print`) ?? ``).split(`,`));

const A4 = { id: `iso_a4_210x297mm`, name: `A4`, width: 210, height: 297 };
const A5 = { id: `iso_a5_148x210mm`, name: `A5`, width: 148, height: 210 };
const LETTER = { id: `na_letter_8.5x11in`, name: `Letter`, width: 215.9, height: 279.4 };
const PHOTO = { id: `na_index-4x6_4x6in`, name: `10 × 15 cm`, width: 101.6, height: 152.4 };

const OFFICE: IntenticOsPrinter = {
    id: `epson-et-2850`,
    name: `Epson ET-2850`,
    connection: `network`,
    state: `ready`,
    problems: [],
    preferred: true,
    color: true,
    twoSided: true,
    signIn: { user: null },
    papers: [A4, A5, LETTER, PHOTO],
    supplies: [],
    jobs: [],
};
const LASER: IntenticOsPrinter = {
    ...OFFICE,
    id: `brother-hl-l2350dw`,
    name: `Brother HL-L2350DW`,
    color: false,
    papers: [A4, LETTER],
    preferred: false,
};
const MANY: readonly IntenticOsPrinter[] = [
    LASER,
    { ...OFFICE, id: `hp-hall`, name: `HP Color LaserJet Pro MFP M283fdw at the end of the hall on the second floor`, preferred: false },
    {
        ...OFFICE,
        id: `label`,
        name: `Label printer`,
        color: false,
        twoSided: false,
        papers: [{ id: `om_label_62x100mm`, name: `62 × 100 mm`, width: 62, height: 100 }],
        preferred: false,
    },
];

const printers = (): readonly IntenticOsPrinter[] => {
    if (how.has(`none`)) {
        return [];
    }
    const first: IntenticOsPrinter = {
        ...(how.has(`mono`) ? { ...LASER, twoSided: false, papers: [A4], preferred: true } : OFFICE),
        ...(how.has(`paperless`) ? { state: `stopped`, problems: [`no-paper`] } : {}),
        ...(how.has(`signin`) ? { state: `stopped`, problems: [`sign-in`] } : {}),
        ...(how.has(`away`) ? { state: `away` } : {}),
        ...(how.has(`low`) ? { problems: [`ink-low`] } : {}),
    };
    const jobs =
        how.has(`broken`) && printing === undefined ? [{ id: 41, name: TITLE, printing: false, failed: `other` as const, at: Date.now() }] : [];
    return [{ ...first, jobs }, ...(how.has(`many`) ? MANY : [])];
};

/* A PDF as small as one can be written: a title, lines, and a picture's worth of colour on every page. */
const POINTS = 72 / 25.4;
const pdfOf = (title: string, count: number, { width, height, across, ground }: LocalPrintSheet): ArrayBuffer => {
    const [wide, high] = (across ? [height, width] : [width, height]).map((length) => Math.round(length * POINTS)) as [number, number];
    const said = (page: number): string => {
        const lines = Array.from(
            { length: Math.floor((high - 190) / 16) },
            (_, at) => `0 -16 Td (${page}.${at + 1}  What the page says goes on in lines such as this one.) Tj`,
        );
        const back = ground ? `0.93 0.95 1 rg 0 0 ${wide} ${high} re f\n` : ``;
        return `${back}0.15 0.45 0.8 rg 48 ${high - 130} ${wide - 96} 50 re f\n0.95 0.6 0.2 rg ${wide - 120} ${high - 120} 30 30 re f\n0 g BT /F 20 Tf 48 ${high - 64} Td (${title}) Tj ET\nBT /F 10 Tf 48 ${high - 145} Td ${lines.join(` `)} ET`;
    };
    const pages = Array.from({ length: count }, (_, at) => at);
    const objects = [
        `<< /Type /Catalog /Pages 2 0 R >>`,
        `<< /Type /Pages /Count ${count} /Kids [${pages.map((at) => `${4 + at * 2} 0 R`).join(` `)}] >>`,
        `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`,
        ...pages.flatMap((at) => {
            const text = said(at + 1);
            return [
                `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wide} ${high}] /Resources << /Font << /F 3 0 R >> >> /Contents ${5 + at * 2} 0 R >>`,
                `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
            ];
        }),
    ];
    let file = `%PDF-1.4\n`;
    const starts = objects.map((object, at) => {
        const start = file.length;
        file += `${at + 1} 0 obj\n${object}\nendobj\n`;
        return start;
    });
    const table = file.length;
    file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${starts.map((start) => `${String(start).padStart(10, `0`)} 00000 n \n`).join(``)}`;
    // Locked with nothing that opens it.
    const lock = how.has(`locked`)
        ? ` /ID [(a) (a)] /Encrypt << /Filter /Standard /V 1 /R 2 /P -4 /O (${`o`.repeat(32)}) /U (${`u`.repeat(32)}) >>`
        : ``;
    file += `trailer << /Size ${objects.length + 1} /Root 1 0 R${lock} >>\nstartxref\n${table}\n%%EOF`;
    return new TextEncoder().encode(file).buffer;
};

let printing: LocalPrinting | undefined;
let next = 1;
const TITLE = how.has(`long`)
    ? `Quarterly report for the harbour authority, with the tide tables of every pier and the minutes of all meetings`
    : `Bright Harbor: opening hours`;
const LAYS_MS = how.has(`slow`) ? 3_000 : 250;

export const printingSaid = (): { readonly printing?: LocalPrinting; readonly prints: boolean } => ({
    prints: true,
    ...(printing === undefined ? {} : { printing }),
});

/** The page in front is to be printed. */
export const beginPrint = (tell: () => void): void => {
    if (printing !== undefined) {
        return;
    }
    const { id, sheet } = { id: next, sheet: { width: 210, height: 297, across: false, ground: false } };
    next += 1;
    const as: LocalPrinting = {
        id,
        title: TITLE,
        turn: 0,
        laying: true,
        failed: false,
        ...([`pdf`, `locked`, `broken`].some((one) => how.has(one)) ? {} : { sheet }),
    };
    printing = as;
    setTimeout(() => {
        printing = printing?.id === id ? { ...as, laying: false, ...(how.has(`unlaid`) ? { failed: true } : { turn: 1 }) } : printing;
        tell();
    }, LAYS_MS);
    tell();
};
const lay = (sheet: LocalPrintSheet, tell: () => void): void => {
    if (printing === undefined) {
        return;
    }
    printing = { ...printing, laying: true };
    tell();
    setTimeout(() => {
        printing = printing && { ...printing, sheet, laying: false, turn: printing.turn + 1 };
        tell();
    }, LAYS_MS);
};
const end = (tell: () => void): void => {
    printing = undefined;
    tell();
};

export const printVerbs = (args: InvokeArgs | undefined, tell: () => void): Readonly<Record<string, () => unknown>> => {
    // SAFETY: the dev server's own calls, each made by src/browser/browserHost.ts with exactly these fields.
    const given = (args ?? {}) as { readonly sheet: LocalPrintSheet; readonly options: IntenticOsPrintOptions; readonly job: number };
    return {
        browser_printers: () => {
            if (how.has(`down`)) {
                throw new Error(`The printing service is not running.`);
            }
            return { printers: printers() };
        },
        browser_printers_settings: () => console.warn(`dev: System settings would open at Printers`),
        browser_print_lay: () => lay(given.sheet, tell),
        browser_print_pages: () =>
            pdfOf(
                TITLE.replaceAll(/[()]/gu, ``),
                how.has(`long`) ? 14 : 3,
                printing?.sheet ?? { width: 210, height: 297, across: false, ground: false },
            ),
        browser_print: () => {
            console.warn(`dev: ic would print`, given.options);
            if (how.has(`refused`)) {
                throw new Error(`Epson ET-2850 does not take A5.`);
            }
            end(tell);
            return { job: 41, printer: given.options.printer };
        },
        browser_print_save: () => end(tell),
        browser_print_end: () => end(tell),
        browser_print_cancel: () => undefined,
    };
};

/** `?print` has it up as the page comes. */
export const printsAtOnce = query.has(`print`);
