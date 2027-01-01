import type { IntenticOsPaper, IntenticOsPrinter, IntenticOsPrintOptions } from "@intentic/sandbox-contract/schemas/intentic-os-printers";
import type { TypedT } from "@intentic/ui/i18n";
import type { LocalPrintSheet } from "../../../app/environments/localHost";

/* WHAT THE PERSON SAYS OF A PRINT, as numbers and as `ic` takes it. Pure. */

/** Where to, where that is no printer: no printer's id has a colon. */
export const AS_PDF = `:pdf`;

export const MOST_COPIES = 999;

const PAGES = /^[1-9]\d{0,5}(-[1-9]\d{0,5})?(,[1-9]\d{0,5}(-[1-9]\d{0,5})?)*$/u;

/** Which pages, of as many as there are; all with none said. */
export interface PagesSaid {
    /** As `ic` is told. */
    readonly said: string | undefined;
    readonly pages: ReadonlySet<number>;
}

export const allPages = (count: number): PagesSaid => ({ said: undefined, pages: new Set(Array.from({ length: count }, (_, at) => at + 1)) });

/** The pages in what was typed, `1-3, 5`; undefined where it names none of the `count` there are. */
export const pagesIn = (typed: string, count: number): PagesSaid | undefined => {
    // A dash is typed as whichever one is at hand, and a list with spaces, or with one comma more than it needs.
    const said = typed
        .replaceAll(/[‐-―]/gu, `-`)
        .replaceAll(/\s*([-,;])\s*/gu, `$1`)
        .trim()
        .replaceAll(/[\s;]+/gu, `,`)
        .replace(/,+$/u, ``);
    if (!PAGES.test(said)) {
        return undefined;
    }
    const pages = new Set<number>();
    for (const part of said.split(`,`)) {
        const [from = 0, to = from] = part.split(`-`).map(Number);
        if (to < from) {
            return undefined;
        }
        for (let page = from; page <= Math.min(to, count); page += 1) {
            pages.add(page);
        }
    }
    return pages.size === 0 ? undefined : { said, pages };
};

export const sheetsOf = (pages: number, copies: number, isBoth: boolean): number => (isBoth ? Math.ceil(pages / 2) : pages) * copies;

export interface PrintAnswers {
    readonly printer: IntenticOsPrinter;
    readonly copies: number;
    readonly pages: PagesSaid;
    readonly isColor: boolean;
    readonly isBoth: boolean;
    readonly paper: IntenticOsPaper | undefined;
    /** The pages lie on their side. */
    readonly isWide: boolean;
}

/** Only what the printer can do is said of it. */
export const optionsOf = ({ printer, copies, pages, isColor, isBoth, paper, isWide }: PrintAnswers): IntenticOsPrintOptions => ({
    printer: printer.id,
    copies,
    ...(pages.said === undefined ? {} : { pages: pages.said }),
    ...(printer.color ? { color: isColor } : {}),
    // Turned like a book's page whichever way it lies: over the edge at its side.
    ...(printer.twoSided ? { sides: isBoth ? (isWide ? `short` : `long`) : `one` } : {}),
    ...(paper === undefined ? {} : { paper: paper.id }),
});

// A paper's size is told in millimetres, and in inches elsewhere.
const NEAR_MM = 0.6;
const isNear = (one: number, other: number): boolean => Math.abs(one - other) < NEAR_MM;

export const isSameSheet = (one: LocalPrintSheet, other: LocalPrintSheet): boolean =>
    isNear(one.width, other.width) && isNear(one.height, other.height) && one.across === other.across && one.ground === other.ground;

/** What keeps it from printing now, or soon will: what is sent waits, but for the last. The most urgent of them. */
export const troubleOf = (t: TypedT, printer: IntenticOsPrinter): { readonly says: string; readonly waits: boolean; readonly signIn?: true } | undefined => {
    if (printer.state === `away`) {
        return { says: t(`local.browser.print.trouble.away`), waits: true };
    }
    const { problems } = printer;
    if (problems.includes(`sign-in`)) {
        return { says: t(`local.browser.print.trouble.sign-in`), waits: true, signIn: true };
    }
    const named = ([`jam`, `open`, `no-paper`, `ink-out`] as const).find((one) => problems.includes(one));
    if (named !== undefined) {
        return { says: t(`local.browser.print.trouble.${named}`), waits: true };
    }
    if (printer.state === `stopped`) {
        return { says: t(`local.browser.print.trouble.other`), waits: true };
    }
    return problems.includes(`ink-low`) ? { says: t(`local.browser.print.trouble.ink-low`), waits: false } : undefined;
};
