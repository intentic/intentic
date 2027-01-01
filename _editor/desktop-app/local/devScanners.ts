import { sleep } from "@intentic/base/async";
import type { IntenticOsNearbyScanner, IntenticOsScanner, IntenticOsScanOptions } from "@intentic/sandbox-contract/schemas/intentic-os-scanners";
import { emit } from "@tauri-apps/api/event";
import type { OsLogin, OsScannedPage } from "../src/osSettings";
import { DEV_PASSWORD } from "./devPrinters";

/* THE SCANNERS OF A DEV SERVER'S COMPUTER (devOs.ts): `?scanners=two` (as it is without) has an all-in-one with a feeder, a flat
   one on a cable and a copier that wants a name and the password `harbor`; `none` has none; `many` is the same as `two` with
   pages that lie there already. A page takes some seconds, the feeder has four, and paper gets stuck in the copier. */

export type Scanning = `two` | `none` | `many`;

interface Given {
    readonly seen?: number | null;
    readonly address?: string;
    readonly options?: IntenticOsScanOptions;
    readonly login?: OsLogin | null;
    readonly id?: number | string | null;
    readonly name?: string;
    readonly kind?: `pdf` | `pictures`;
}

const PAGE_MS = 1600;
const PAPERS = [
    { id: `iso_a4_210x297mm`, name: `A4`, width: 210, height: 297 },
    { id: `na_letter_8.5x11in`, name: `Letter`, width: 215.9, height: 279.4 },
    { id: `iso_a5_148x210mm`, name: `A5`, width: 148, height: 210 },
    { id: `om_small-photo_100x150mm`, name: `10 × 15 cm`, width: 100, height: 150 },
];
const COPIER = `https://192.168.1.60:443/eSCL`;
const NEAR: readonly IntenticOsNearbyScanner[] = [
    { address: `sane:genesys:libusb:001:004`, name: `Pier LiDE 110`, connection: `usb` },
    { address: `http://192.168.1.40:80/eSCL`, name: `Harbor OfficeJet 9010`, connection: `network` },
    { address: COPIER, name: `Lagoon MP C2011`, connection: `network` },
];
const bed = (id: IntenticOsScanner[`sources`][number][`id`], dpis: number[]): IntenticOsScanner[`sources`][number] => ({ id, color: true, gray: true, dpis, papers: PAPERS });

/** A page of writing, as a scanner would have it: grey paper, a little crooked. */
const drawn = async ({ width, height }: OsScannedPage, number: number, color: boolean): Promise<ArrayBuffer> => {
    const canvas = document.createElement(`canvas`);
    canvas.width = width;
    canvas.height = height;
    const page = canvas.getContext(`2d`);
    if (page === null) {
        throw new Error(`no page can be drawn here`);
    }
    page.fillStyle = `#f4f2ec`;
    page.fillRect(0, 0, width, height);
    page.rotate(0.004);
    page.fillStyle = color ? `#1f4e79` : `#333333`;
    page.font = `600 ${width / 18}px serif`;
    page.fillText(`Lease of the harbor shed`, width / 9, height / 9);
    page.fillStyle = `#333333`;
    page.font = `${width / 42}px serif`;
    for (let line = 0; line < 26; line += 1) {
        page.fillText(`${number}.${line + 1}  The tenant keeps the slipway clear and the lamps lit at night.`, width / 9, height / 6 + (line * height) / 36);
    }
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, `image/jpeg`, 0.8));
    return blob === null ? new ArrayBuffer(0) : await blob.arrayBuffer();
};

/** What each command of the scanners' answers, over a table of its own. */
export const scannerVerbs = (which: Scanning): Readonly<Record<string, (given: Given) => unknown>> => {
    let last = 0;
    let pages: readonly (OsScannedPage & { readonly color: boolean })[] = [];
    let saved: readonly string[] = [];
    let scanning = false;
    let stopped = false;
    const now = (): object => ({ pages: pages.map(({ color: _color, ...page }) => page), scanning, saved });
    const tell = (): void => void emit(`desktop://os-scanned`, now());
    const put = ({ dpi = 300, color = true, paper }: IntenticOsScanOptions): void => {
        const size = PAPERS.find((each) => each.id === paper) ?? PAPERS[0];
        const dots = (mm = 210): number => Math.round((mm / 25.4) * dpi);
        last += 1;
        pages = [...pages, { id: last, width: dots(size?.width), height: dots(size?.height), dpi, color }];
    };
    if (which === `many`) {
        for (let page = 0; page < 11; page += 1) {
            put({ dpi: 150, color: page % 3 === 0 });
        }
    }
    return {
        os_scanners_look: async ({ seen }) => {
            await sleep(seen === null ? 900 : 20_000);
            return { turn: 1, scanners: which === `none` ? [] : NEAR, looking: true };
        },
        os_scanners_look_end: () => null,
        os_scanners_show: async ({ address, login }) => {
            await sleep(700);
            const near = NEAR.find((each) => each.address === address);
            if (near === undefined) {
                throw new Error(`No scanner answers at ${address ?? ``}.`);
            }
            if (address === COPIER && login?.password !== DEV_PASSWORD) {
                return null;
            }
            const glass = bed(`glass`, [75, 150, 200, 300, 600, 1200]);
            return near.connection === `usb`
                ? { address, name: near.name, source: `glass`, sources: [glass] }
                : { address, name: near.name, source: `feeder`, sources: [glass, bed(`feeder`, [75, 150, 200, 300]), bed(`both-sides`, [75, 150, 200, 300])] };
        },
        os_scanners_scan: async ({ address, options = {} }) => {
            if (saved.length > 0) {
                pages = [];
                saved = [];
            }
            scanning = true;
            stopped = false;
            tell();
            const many = options.source === `glass` ? 1 : 4;
            for (let page = 0; page < many && !stopped; page += 1) {
                await sleep(PAGE_MS);
                if (address === COPIER && page === 2) {
                    scanning = false;
                    tell();
                    return { problem: `jam`, reason: null };
                }
                put(options);
                tell();
            }
            scanning = false;
            tell();
            return { problem: stopped ? `stopped` : null, reason: null };
        },
        os_scanners_stop: () => {
            stopped = true;
            return null;
        },
        os_scanners_table: now,
        os_scanners_page: async ({ id }) => {
            const at = pages.findIndex((page) => page.id === id);
            const page = pages[at];
            if (page === undefined) {
                throw new Error(`That page is not there any more.`);
            }
            return await drawn(page, at + 1, page.color);
        },
        os_scanners_throw: ({ id }) => {
            pages = typeof id === `number` ? pages.filter((page) => page.id !== id) : [];
            saved = pages.length === 0 ? [] : saved;
            tell();
            return null;
        },
        os_scanners_save: async ({ name = ``, kind }) => {
            await sleep(600);
            saved = kind === `pdf` ? [`${name}.pdf`] : pages.length === 1 ? [`${name}.jpg`] : pages.map((_page, at) => `${name} ${at + 1}.jpg`);
            tell();
            return null;
        },
        os_scanners_open: () => null,
    };
};
