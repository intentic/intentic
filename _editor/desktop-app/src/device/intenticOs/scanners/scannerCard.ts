import type { IntenticOsNearbyScanner, IntenticOsScanner, IntenticOsScanOptions, IntenticOsScanSource } from "@intentic/sandbox-contract/schemas/intentic-os-scanners";
import { t } from "@intentic/ui/i18n";
import { hostOf } from "../printers/printerCard";

// A SCANNER IN THE READER'S WORDS, and how it scans unless they say otherwise. Pure.

export type How = Required<IntenticOsScanOptions>;
type Bed = IntenticOsScanner[`sources`][number];

export const bedOf = ({ sources }: IntenticOsScanner, source: IntenticOsScanSource): Bed | undefined => sources.find((bed) => bed.id === source);

/** Sharp enough for small print, and no larger than it needs to be. */
const USUAL_DPI = 300;
// What a person can tell apart. A scanner names a dozen more between them.
const SHOWN_DPIS = [75, 150, 300, 600, 1200];
const nearestOf = (dpis: readonly number[], dpi: number): number =>
    dpis.toSorted((one, other) => Math.abs(one - dpi) - Math.abs(other - dpi) || other - one)[0] ?? dpi;

/** The few worth choosing between. */
export const dpisOf = ({ dpis }: Bed): readonly number[] => {
    const most = Math.max(...SHOWN_DPIS);
    const can = dpis.filter((dpi) => dpi <= most);
    return [...new Set(SHOWN_DPIS.filter((dpi) => can.includes(dpi)).concat(nearestOf(can.length === 0 ? dpis : can, USUAL_DPI)))].toSorted((one, other) => one - other);
};

/** What is chosen, as far as `source` has it. */
export const howOn = (can: IntenticOsScanner, source: IntenticOsScanSource, before?: How): How => {
    const bed = bedOf(can, source) ?? can.sources[0];
    if (bed === undefined) {
        throw new Error(`a scanner has a place for the paper`);
    }
    const papers = bed.papers.map((paper) => paper.id);
    return {
        source: bed.id,
        color: bed.color && (before?.color ?? true),
        dpi: nearestOf(dpisOf(bed), before?.dpi ?? USUAL_DPI),
        paper: before !== undefined && papers.includes(before.paper) ? before.paper : (papers[0] ?? ``),
    };
};
export const howFor = (can: IntenticOsScanner): How => howOn(can, can.source);

/** Where a find is: `Network · 192.168.1.40`. */
export const whereOf = (scanner: IntenticOsNearbyScanner): string => {
    const where = t(`desktop.os.printers.${scanner.connection}`);
    const host = hostOf(scanner);
    return host === undefined ? where : `${where} · ${host}`;
};

const two = (number: number): string => String(number).padStart(2, `0`);
/** What the pages are saved as, in the reader's language and in order of time: `Scan 2027-01-02 14.30`. */
export const fileName = (at: Date): string =>
    `${t(`desktop.os.scanners.file`)} ${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}.${two(at.getMinutes())}`;
