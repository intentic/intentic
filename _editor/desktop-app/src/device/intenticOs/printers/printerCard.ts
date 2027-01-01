import type {
    IntenticOsNearbyPrinter,
    IntenticOsPrinter,
    IntenticOsPrinterProblem,
    IntenticOsPrintJob,
} from "@intentic/sandbox-contract/schemas/intentic-os-printers";
import { t } from "@intentic/ui/i18n";

// A PRINTER IN THE READER'S WORDS, and the finds of a look in an order that holds still. Pure.

type Supply = IntenticOsPrinter[`supplies`][number];

/** From here on down the reader should have the next one at hand. */
const LOW_PERCENT = 10;
export const isLow = ({ percent }: Supply): boolean => percent !== null && percent <= LOW_PERCENT;

// `other` says nothing beside a problem that has a name.
const namedOf = (problems: readonly IntenticOsPrinterProblem[]): readonly IntenticOsPrinterProblem[] => {
    const named = problems.filter((problem) => problem !== `other`);
    return named.length === 0 ? problems.slice(0, 1) : [...new Set(named)];
};
const problemOf = (problem: IntenticOsPrinterProblem): string => t(`desktop.os.printers.problem.${problem}`);

/** How a printer stands now, for the line under its name. */
export const standsOf = ({ state, connection, problems }: IntenticOsPrinter): string => {
    if (state === `away`) {
        return connection === `usb` ? t(`desktop.os.printers.unplugged`) : t(`desktop.os.printers.away`);
    }
    const said = namedOf(problems).map(problemOf);
    if (state === `stopped`) {
        return said.length === 0 ? problemOf(`other`) : said.join(` · `);
    }
    // One without paper calls itself ready until a page comes.
    if (state === `ready` && problems.some((problem) => problem !== `ink-low` && problem !== `other`)) {
        return said.join(` · `);
    }
    return [t(`desktop.os.printers.${state}`), ...said].join(` · `);
};

/** What will still be on paper: a job that failed never will, and holds up nothing. */
export const waitingOf = ({ jobs }: IntenticOsPrinter): readonly IntenticOsPrintJob[] => jobs.filter((job) => job.failed === null);

/** The one thing the index says of all of them: what needs a person first (what stops one, then what could not be printed),
 *  then what is being printed, then where a page goes. */
export const nowOf = (printers: readonly IntenticOsPrinter[]): { readonly now: string; readonly warn: boolean } => {
    const stopped = printers.find((printer) => printer.state === `stopped`);
    if (stopped !== undefined) {
        // Low ink stops nothing.
        const [first = `other`] = namedOf(stopped.problems.filter((problem) => problem !== `ink-low`));
        return { now: problemOf(first), warn: true };
    }
    const jobs = printers.flatMap((printer) => printer.jobs);
    const failed = jobs.find((each) => each.failed !== null);
    if (failed !== undefined) {
        return { now: t(`desktop.os.settings.now.notPrinted`, { name: failed.name }), warn: true };
    }
    const job = jobs.find((each) => each.printing);
    const now = job === undefined ? printers[0]?.name : t(`desktop.os.settings.now.printing`, { name: job.name });
    return { now: now ?? t(`desktop.os.settings.now.noPrinter`), warn: false };
};

/** Where a find on the network answers, which tells two of a kind apart: `192.168.1.40`. None for a name only this network's own lookup knows. */
export const hostOf = ({ address, connection }: Pick<IntenticOsNearbyPrinter, `address` | `connection`>): string | undefined => {
    const host = connection === `network` && URL.canParse(address) ? new URL(address).hostname : ``;
    return /^[a-z0-9.-]+$/i.test(host) ? host : undefined;
};

/** The finds of the last two looks, since one asleep misses a look now and then: each where it was, so a row does not move
 *  from under a pointer, and what is new at the end. The ones that can be added come first. */
export const foundOf = (
    shown: readonly IntenticOsNearbyPrinter[],
    before: readonly IntenticOsNearbyPrinter[],
    now: readonly IntenticOsNearbyPrinter[],
): readonly IntenticOsNearbyPrinter[] => {
    const near = new Map([...before, ...now].map((printer) => [printer.address, printer]));
    const order = [...new Set([...shown.map((printer) => printer.address), ...near.keys()])];
    const all = order.flatMap((address) => near.get(address) ?? []);
    return [...all.filter((printer) => printer.works !== `no`), ...all.filter((printer) => printer.works === `no`)];
};
