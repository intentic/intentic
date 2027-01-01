import { sleep } from "@intentic/base/async";
import type { IntenticOsNearbyPrinter, IntenticOsPrinter, IntenticOsPrintJob, IntenticOsPrintOptions } from "@intentic/sandbox-contract/schemas/intentic-os-printers";

/* THE PRINTERS OF A DEV SERVER'S COMPUTER (devOs.ts): `?printers=one` (as it is without) has one on the network and
   finds others, `none` has none yet, and `many` has one of each state a reader can meet, and a file that
   could not be printed. What is printed takes some
   seconds; a plugged-in one cannot be removed, and only the finds and `192.168.…` can be added. The office's copiers want a
   name, and the password `harbor`. */

export const DEV_PASSWORD = `harbor`;

export type Printing = `one` | `none` | `many`;

interface Given {
    readonly seconds?: number;
    readonly address?: string;
    readonly id?: string | number;
    readonly job?: number;
    readonly options?: IntenticOsPrintOptions;
    readonly login?: { readonly user: string; readonly password: string } | null;
}

const A4 = { id: `iso_a4_210x297mm`, name: `A4`, width: 210, height: 297 };
const LETTER = { id: `na_letter_8.5x11in`, name: `Letter`, width: 215.9, height: 279.4 };
const PRINT_MS = 8000;

const printer = (id: string, name: string, more: Partial<IntenticOsPrinter> = {}): IntenticOsPrinter => ({
    id,
    name,
    connection: `network`,
    state: `ready`,
    problems: [],
    preferred: false,
    color: false,
    twoSided: true,
    signIn: null,
    papers: [A4, LETTER],
    supplies: [],
    jobs: [],
    ...more,
});
const ink = (name: string, color: string | null, percent: number | null): IntenticOsPrinter[`supplies`][number] => ({ name, color, percent });
const job = (id: number, name: string, more: Partial<IntenticOsPrintJob> = {}): IntenticOsPrintJob => ({
    id,
    name,
    printing: false,
    failed: null,
    at: Date.now() - id * 60_000,
    ...more,
});

const OFFICE = printer(`harbor-office-jet`, `Harbor OfficeJet 9010`, {
    preferred: true,
    color: true,
    supplies: [ink(`Black ink`, `#000000`, 70), ink(`Cyan ink`, `#00ffff`, 4), ink(`Magenta ink`, `#ff00ff`, 55), ink(`Yellow ink`, `#ffff00`, 38)],
});
const MANY: readonly IntenticOsPrinter[] = [
    { ...OFFICE, state: `printing`, problems: [`ink-low`], jobs: [job(3, `Invoice.pdf`, { printing: true }), job(2, `Boarding pass Gdansk to Lisbon, 14 January, seat 12A, both passengers.pdf`)] },
    printer(`quay-laser`, `Quay HL-2030`, { connection: `usb`, state: `away`, supplies: [ink(`Toner`, null, null)], jobs: [job(5, `Minutes`)] }),
    printer(`pier-copier`, `Pier imageRUNNER ADVANCE DX C5840i, second floor, beside the kitchen`, { state: `stopped`, problems: [`no-paper`, `open`], jobs: [job(9, `Lease.pdf`)] }),
    printer(`jetty-copier`, `Jetty MP C3004`, { state: `stopped`, problems: [`sign-in`], signIn: { user: `mara` }, color: true, jobs: [job(10, `Minutes.pdf`)] }),
    printer(`lighthouse`, `Lighthouse Photo`, { state: `stopped`, problems: [`other`], color: true }),
    printer(`dock-label`, `Dock Label`, { connection: `usb`, problems: [`ink-low`], jobs: [job(12, `Payslip December.pdf`, { failed: `password` })] }),
];
const NEAR: readonly Omit<IntenticOsNearbyPrinter, `added`>[] = [
    { address: `ipp://192.168.1.40:631/ipp/print`, name: OFFICE.name, connection: `network`, works: `itself`, signIn: false },
    { address: `ipp://192.168.1.52:631/ipp/print`, name: `Breakwater LaserJet`, connection: `network`, works: `itself`, signIn: false },
    { address: `ipps://192.168.1.60:443/ipp/print`, name: `Lagoon MP C2011`, connection: `network`, works: `itself`, signIn: true },
    { address: `socket://192.168.1.41:9100`, name: `Kestrel FS-1040`, connection: `network`, works: `no`, signIn: false },
];

/** What each command of the printers' answers, over a list of its own. */
export const printerVerbs = (which: Printing): Readonly<Record<string, (given: Given) => unknown>> => {
    let added: readonly IntenticOsPrinter[] = which === `none` ? [] : which === `many` ? MANY : [OFFICE];
    let jobs = 20;
    const change = (id: Given[`id`], to: (one: IntenticOsPrinter) => Partial<IntenticOsPrinter>): void => {
        added = added.map((one) => (one.id === id ? { ...one, ...to(one) } : one));
    };
    const finish = async (id: string, done: number): Promise<void> => {
        await sleep(PRINT_MS);
        change(id, (one) => ({ state: `ready`, jobs: one.jobs.filter((each) => each.id !== done) }));
    };
    return {
        os_printers_status: () => ({ printers: added.toSorted((one, other) => Number(other.preferred) - Number(one.preferred)) }),
        os_printers_look: async ({ seconds = 1 }) => {
            await sleep(seconds * 1000);
            return { printers: NEAR.map((near) => ({ ...near, added: added.some((one) => one.name === near.name) })) };
        },
        os_printers_sign_in: async ({ id, login }) => {
            await sleep(900);
            if (login?.password !== DEV_PASSWORD) {
                return false;
            }
            change(id, () => ({ state: `ready`, problems: [], signIn: { user: login.user }, jobs: [] }));
            return true;
        },
        os_printers_add: async ({ address = ``, login }) => {
            await sleep(1500);
            const near = NEAR.find((one) => one.address === address);
            if (near === undefined && !address.startsWith(`192.168.`)) {
                throw new Error(`No printer answers at ${address}.`);
            }
            // `.60` of every network here asks.
            if ((near?.signIn === true || address.endsWith(`.60`)) && login?.password !== DEV_PASSWORD) {
                return false;
            }
            const name = near?.name ?? address;
            const signIn = { user: login?.user ?? null };
            added = [...added, printer(name.toLowerCase().replaceAll(/[^a-z0-9]+/g, `-`), name, { preferred: added.length === 0, signIn })];
            return true;
        },
        os_printers_remove: ({ id }) => {
            const one = added.find((each) => each.id === id);
            if (one?.connection === `usb`) {
                throw new Error(`${one.name} is plugged in. Unplug it first.`);
            }
            const left = added.filter((each) => each.id !== id);
            added = left.map((each, at) => ({ ...each, preferred: one?.preferred === true ? at === 0 : each.preferred }));
            return null;
        },
        os_printers_prefer: ({ id }) => {
            added = added.map((one) => ({ ...one, preferred: one.id === id }));
            return null;
        },
        os_printers_cancel: ({ job: cancelled }) => {
            const [holder] = added.filter((one) => one.jobs.some((each) => each.id === cancelled && each.printing));
            change(holder?.id, () => ({ state: `ready` }));
            added = added.map((one) => ({ ...one, jobs: one.jobs.filter((each) => each.id !== cancelled) }));
            return null;
        },
        os_printers_test_page: ({ options }) => {
            const id = options?.printer ?? added[0]?.id ?? ``;
            jobs += 1;
            const mine = jobs;
            change(id, (one) => ({
                state: one.state === `ready` ? `printing` : one.state,
                jobs: [...one.jobs, { id: mine, name: options?.title ?? ``, printing: one.state === `ready`, failed: null, at: Date.now() }],
            }));
            if (added.some((one) => one.id === id && one.state === `printing`)) {
                void finish(id, mine);
            }
            return { job: mine, printer: id };
        },
    };
};
