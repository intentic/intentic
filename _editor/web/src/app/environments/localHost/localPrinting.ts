import type { IntenticOsPrinted, IntenticOsPrintOptions, IntenticOsPrinters } from "@intentic/sandbox-contract/schemas/intentic-os-printers";

/* A PAGE PRINTED BY THE BROWSER ON INTENTIC OS (the app's browser/printing.rs): it lays the page out as a PDF, and the sheet
   over it (local/browser/print/) says on what and how. */

/** A sheet of paper as it lies in a printer, in millimetres. */
export interface LocalPrintSheet {
    readonly width: number;
    readonly height: number;
    /** The page lies on its side on it. */
    readonly across: boolean;
    /** The page's backgrounds are printed. */
    readonly ground: boolean;
}

/** What is to be printed of the page in front, until the person said how, or that it is not. */
export interface LocalPrinting {
    readonly id: number;
    readonly title: string;
    /** Another number, and there are other pages to show; at 0 there are none yet. */
    readonly turn: number;
    /** What they were laid out on, the first ones where the page says no other sheet itself. None for a file that is printed as it
     *  is, which is laid out on nothing else. */
    readonly sheet?: LocalPrintSheet;
    /** Others are on their way. */
    readonly laying: boolean;
    /** There is nothing to print: it could not be laid out, or not be fetched. */
    readonly failed: boolean;
}

export interface LocalPrints {
    /** This computer's printers, the preferred one first; none at all where it has no such setting. */
    printers(): Promise<IntenticOsPrinters | undefined>;
    /** The system settings, where one is added. */
    settings(): Promise<void>;
    lay(id: number, sheet: LocalPrintSheet): Promise<void>;
    /** Its pages as they are now, a PDF. */
    pages(id: number): Promise<ArrayBuffer>;
    /** What it became, and it is no more in `LocalBrowserState`. Refused in words for the person, it stays. */
    print(id: number, options: IntenticOsPrintOptions): Promise<IntenticOsPrinted>;
    /** Puts the PDF among the downloads, and it is no more either. */
    save(id: number): Promise<void>;
    end(id: number): Promise<void>;
    /** Takes back what `print` sent, unless it is on paper already. */
    cancel(job: number): Promise<void>;
}
