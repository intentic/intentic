import type { ComputerPlace } from "@intentic/sandbox-contract/schemas/computer-files";
import { SUPPLIER_LETTER_DOCX } from "../../../fixture/desk";
import { HANDOVER_DOCX } from "../../../fixture/document";
import { mediaBytes } from "../../workspace/walkthrough";
import { pdfOf, productShot, screenshot } from "./contents";

// WHAT ADA KEEPS ON HER COMPUTERS (fixture/devices.ts): the PC's Windows side and its distro, and the studio's Mac, each
// the home folder a machine's agent would list. Ada's own files, with the shop's among them: what a person goes looking
// for on the computer they are not at.

type Bytes = Uint8Array<ArrayBuffer>;
/** A file's words, its bytes or how they are made with about how large they are, or its size alone where nothing here draws it. */
type Body = string | Bytes | number | { readonly size: number; readonly make: () => Promise<Bytes | undefined> };

export interface HomeFile {
    /** From the home folder down, with `/`. */
    readonly path: string;
    readonly daysAgo: number;
    readonly body: Body;
}

export interface DemoHome {
    readonly root: string;
    readonly separator: `\\` | `/`;
    readonly places: readonly (readonly [ComputerPlace[`kind`], string])[];
    readonly files: readonly HomeFile[];
    /** Kept from every caller, as the machine's protected places are: listed, and not opened. */
    readonly closed: readonly string[];
    /** What this system's own file manager leaves out besides the names that start with a dot. */
    readonly hidden: readonly string[];
}

const file = (path: string, daysAgo: number, body: Body): HomeFile => ({ path, daysAgo, body });

const invoice = (number: string, client: string, date: string, item: string, total: string): Bytes =>
    pdfOf(`Invoice ${number}`, [
        `Acme Shop`,
        `Billed to: ${client}`,
        `Date: ${date}`,
        ``,
        item,
        ``,
        `Total due: EUR ${total}`,
        `Payable within 14 days.`,
    ]);

const CARRIERS = `carrier,service,zone,up to kg,price EUR\nDHL,Paket,DE,5,4.90\nDHL,Paket,EU,5,13.90\nDPD,Classic,DE,5,4.55\nDPD,Classic,EU,5,11.20\nUPS,Standard,EU,5,12.75\nUPS,Express,EU,2,24.30\n`;
const PAYOUTS = `payout,arrives,gross EUR,fees EUR,net EUR\npo_1118,2026-11-04,4210.00,118.92,4091.08\npo_1121,2026-11-11,3894.50,109.77,3784.73\npo_1125,2026-11-18,5120.20,144.31,4975.89\npo_1130,2026-11-25,7702.80,216.03,7486.77\n`;
const PACKING = `# Packing for the Christmas market\n\n- [x] 24 mugs, blue\n- [x] 12 jugs, blue and sand\n- [ ] Card reader and its charger\n- [ ] Tissue paper, two rolls\n- [ ] Change: 150 in coins\n\nStall 14, by the fountain. Setup from **07:30**.\n`;
const SETUP_LOG = Array.from(
    { length: 240 },
    (_, index) =>
        `2026-12-19T09:${String(Math.floor(index / 60)).padStart(2, `0`)}:${String(index % 60).padStart(2, `0`)}Z  ${index % 37 === 0 ? `WARN` : `INFO`}  step ${index + 1} of 240 finished`,
).join(`\n`);

const WALKTHROUGH = `web/public/media/checkout-walkthrough.webm`;

const WINDOWS: DemoHome = {
    root: `C:\\Users\\ada`,
    separator: `\\`,
    places: [
        [`home`, ``],
        [`desktop`, `Desktop`],
        [`documents`, `Documents`],
        [`downloads`, `Downloads`],
        [`pictures`, `Pictures`],
        [`videos`, `Videos`],
    ],
    closed: [`.ssh`, `AppData`],
    hidden: [`AppData`, `NTUSER.DAT`],
    files: [
        file(`.gitconfig`, 210, `[user]\n\tname = Ada\n`),
        file(`.ssh/config`, 300, ``),
        file(`AppData/Local/state`, 1, ``),
        file(`NTUSER.DAT`, 0, 6_291_456),
        file(`Desktop/Christmas market.md`, 3, PACKING),
        file(`Desktop/Screenshot 2026-12-20 101512.png`, 8, {
            size: 48_210,
            make: screenshot(`Checkout – Acme Shop`, [
                `Your card was declined.`,
                `Try another card, or pay by bank transfer.`,
                `Order total: €86.00`,
            ]),
        }),
        file(`Desktop/Figma.lnk`, 160, 2_310),
        file(`Documents/Carrier rates 2027.csv`, 12, CARRIERS),
        file(`Documents/Supplier letter.docx`, 41, SUPPLIER_LETTER_DOCX),
        file(`Documents/Checkout handover.docx`, 9, HANDOVER_DOCX),
        file(
            `Documents/Contracts/Studio lease 2025.pdf`,
            420,
            pdfOf(`Studio lease`, [
                `Between Acme Shop and Hafen Immobilien.`,
                `Term: 1 March 2025 to 28 February 2028.`,
                `Monthly rent: EUR 1,240, heating included.`,
            ]),
        ),
        file(
            `Documents/Contracts/DHL business terms.pdf`,
            260,
            pdfOf(`Business customer terms`, [`Collection on working days before 16:00.`, `Parcels up to 31.5 kg.`]),
        ),
        file(
            `Documents/Invoices/2026/Invoice 1039.pdf`,
            34,
            invoice(`1039`, `Cafe Morgenrot`, `24 November 2026`, `36 x cappuccino cup, sand`, `684.00`),
        ),
        file(
            `Documents/Invoices/2026/Invoice 1041.pdf`,
            19,
            invoice(`1041`, `Hotel am Kanal`, `9 December 2026`, `80 x breakfast plate, white`, `1,920.00`),
        ),
        file(`Documents/Invoices/2026/Invoice 1042.pdf`, 6, invoice(`1042`, `Atelier Nord`, `22 December 2026`, `12 x blue jug, 1 l`, `468.00`)),
        file(
            `Downloads/invoice-kiln-repair.pdf`,
            4,
            pdfOf(`Kiln repair`, [`Ofenbau Peters`, `Two heating elements replaced, one door seal.`, `Labour: 3 h`, ``, `Total: EUR 412.00`]),
        ),
        file(`Downloads/stripe-payouts-november.csv`, 26, PAYOUTS),
        file(`Downloads/acme-brand-assets.zip`, 57, 18_874_368),
        file(`Downloads/node-v24.12.0-x64.msi`, 15, 31_457_280),
        file(`Downloads/blue-jug-final.jpg`, 22, { size: 58_400, make: productShot(`#2b5f9e`, `#efe6d8`) }),
        file(`Downloads/setup.log`, 9, SETUP_LOG),
        file(`Pictures/Autumn shoot/blue-jug-01.jpg`, 64, { size: 58_400, make: productShot(`#2b5f9e`, `#efe6d8`) }),
        file(`Pictures/Autumn shoot/blue-jug-02.jpg`, 64, { size: 57_120, make: productShot(`#23507f`, `#dfe5e4`) }),
        file(`Pictures/Autumn shoot/sand-jug-01.jpg`, 63, { size: 55_900, make: productShot(`#c2a377`, `#ece9e2`) }),
        file(`Pictures/Autumn shoot/green-jug-01.jpg`, 63, { size: 56_730, make: productShot(`#4b7f63`, `#f1e9dc`) }),
        file(
            `Pictures/logo-old.svg`,
            700,
            `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><circle cx="60" cy="60" r="54" fill="#c2410c"/><path d="M60 26 90 92H30Z" fill="#fff"/></svg>\n`,
        ),
        file(`Videos/Checkout walkthrough.webm`, 11, { size: 612_000, make: () => mediaBytes(WALKTHROUGH) }),
        file(`intentic/docs-site/README.md`, 2, `# docs-site\n\nThe shop's help pages, built with Astro.\n\n\`\`\`sh\npnpm dev\n\`\`\`\n`),
        file(
            `intentic/docs-site/package.json`,
            2,
            `{\n    "name": "docs-site",\n    "private": true,\n    "scripts": { "dev": "astro dev", "build": "astro build" }\n}\n`,
        ),
    ],
};

const ARCH: DemoHome = {
    // allow(route-literal): a folder on Ada's own computer, not a page of the app
    root: `/home/ada`,
    separator: `/`,
    places: [
        [`home`, ``],
        [`downloads`, `Downloads`],
    ],
    closed: [`.ssh`],
    hidden: [],
    files: [
        file(`.zshrc`, 90, `export EDITOR=nvim\n`),
        file(`.ssh/config`, 300, ``),
        file(`Downloads/orders-dump-2026-12-18.sql.gz`, 10, 44_040_192),
        file(`intentic/acme-shop/README.md`, 1, `# acme-shop\n\nThe web shop and its API.\n`),
        file(`intentic/acme-shop/docker-compose.yml`, 30, `services:\n    redis:\n        image: redis:8\n        ports: ["6379:6379"]\n`),
        file(`intentic/billing-api/README.md`, 48, `# billing-api\n`),
        file(`notes/invoice-numbering.md`, 75, `# Invoice numbering\n\nOne sequence a year, never reused, a cancelled one kept with its number.\n`),
        file(`notes/todo.txt`, 0, `renew the certificate for shop.acme.dev\nask Priya about refunds\n`),
    ],
};

const MAC: DemoHome = {
    root: `/Users/ada`,
    separator: `/`,
    places: [
        [`home`, ``],
        [`desktop`, `Desktop`],
        [`documents`, `Documents`],
        [`pictures`, `Pictures`],
    ],
    closed: [`.ssh`, `Library`],
    hidden: [`Library`],
    files: [
        file(`.ssh/config`, 300, ``),
        file(`Library/state`, 1, ``),
        file(
            `Desktop/Stall layout.svg`,
            5,
            `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 140"><rect width="240" height="140" fill="#f5f0e8"/><rect x="20" y="20" width="200" height="30" fill="#c2a377"/><rect x="20" y="90" width="90" height="30" fill="#2b5f9e"/><rect x="130" y="90" width="90" height="30" fill="#4b7f63"/></svg>\n`,
        ),
        file(
            `Documents/Glaze recipes.md`,
            120,
            `# Glazes\n\n| Glaze | Cone | Cobalt |\n| --- | --- | --- |\n| Harbour blue | 6 | 1.5 % |\n| Sand | 6 | 0 |\n`,
        ),
        file(`Documents/Invoice template.docx`, 200, SUPPLIER_LETTER_DOCX),
        file(`Pictures/Studio/kiln-opening.jpg`, 17, { size: 57_600, make: productShot(`#8a5a44`, `#e9dfd2`) }),
    ],
};

/** By the connection each is asked through. */
export const HOMES: ReadonlyMap<string, DemoHome> = new Map([
    [`ada-pc`, WINDOWS],
    [`ada-pc::wsl:archlinux`, ARCH],
    [`studio-mac`, MAC],
]);
