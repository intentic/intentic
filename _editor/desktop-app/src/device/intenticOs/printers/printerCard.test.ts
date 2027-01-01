import "@intentic/testing/dom";
import type { IntenticOsNearbyPrinter } from "@intentic/sandbox-contract/schemas/intentic-os-printers";
import { registerDesktopCatalog } from "../../../i18n";
import { example, GOLDEN } from "../golden.testing";
import { foundOf, hostOf, isLow, nowOf, standsOf, waitingOf } from "./printerCard";

const added = example(GOLDEN.printers).printers;
const [office, laser] = [example(added), example(added, 1)];
const near = example(GOLDEN.nearbyPrinters).printers;

beforeAll(registerDesktopCatalog);

it(`says how a printer stands: what it does, what is wrong with it, and that prints wait for one that is off`, () => {
    expect([
        office,
        laser,
        { ...laser, connection: `network` as const },
        { ...office, state: `ready` as const, problems: [] },
        { ...office, state: `ready` as const, problems: [`ink-low`] as const },
        { ...office, state: `ready` as const, problems: [`no-paper`] as const },
        { ...office, state: `stopped` as const, problems: [`no-paper`, `other`, `open`, `no-paper`] as const },
        { ...office, state: `stopped` as const, problems: [] },
        { ...office, state: `stopped` as const, problems: [`other`] as const },
        { ...office, state: `stopped` as const, problems: [`sign-in`] as const },
    ].map((printer) => standsOf({ ...printer, problems: [...printer.problems] }))).toEqual([
        `Printing · Ink or toner is low`,
        `Off or unplugged. What you print waits for it.`,
        `Off or out of reach. What you print waits for it.`,
        `Ready`,
        `Ready · Ink or toner is low`,
        `Out of paper`,
        `Out of paper · A cover is open`,
        `The printer needs a look`,
        `The printer needs a look`,
        `Needs your name and password`,
    ]);
    expect(office.supplies.map(isLow)).toEqual([false, true]);
    expect(laser.supplies.map(isLow)).toEqual([false]);
});

it(`says the one thing of them all beside the section's name: what stops one, then what could not be printed, then what is printed, then where a page goes`, () => {
    expect(nowOf([])).toEqual({ now: `None added`, warn: false });
    expect(nowOf([{ ...office, state: `ready`, jobs: [] }, laser])).toEqual({ now: `HP OfficeJet Pro 9010`, warn: false });
    expect(nowOf([{ ...office, jobs: [...waitingOf(office)] }, laser])).toEqual({ now: `Printing Invoice.pdf`, warn: false });
    expect(nowOf([office, laser])).toEqual({ now: `Couldn't print Lease.pdf`, warn: true });
    expect(nowOf([office, { ...laser, state: `stopped`, problems: [`ink-low`, `jam`] }])).toEqual({ now: `Paper jam`, warn: true });
    expect(nowOf([{ ...laser, state: `stopped`, problems: [] }])).toEqual({ now: `The printer needs a look`, warn: true });
});

it(`names the host a find answers at, and nothing for a cable or a name only the network's own lookup knows`, () => {
    const at = (address: string, connection: IntenticOsNearbyPrinter[`connection`] = `network`): string | undefined =>
        hostOf({ address, connection });
    expect(near.map(hostOf)).toEqual([undefined, `192.168.1.40`, `192.168.1.41`, `192.168.1.42`]);
    expect(at(`ipps://printer.local:443/ipp/print`)).toBe(`printer.local`);
    expect(at(`dnssd://HP%20OfficeJet._ipp._tcp.local/?uuid=1`)).toBeUndefined();
    expect(at(`printer`)).toBeUndefined();
});

it(`keeps a find where it is for a look that missed it, drops it after two, and puts one that cannot be used last`, () => {
    const find = (address: string, more: Partial<IntenticOsNearbyPrinter> = {}): IntenticOsNearbyPrinter => ({
        address,
        name: address,
        connection: `network`,
        works: `itself`,
        signIn: false,
        added: false,
        ...more,
    });
    const names = (printers: readonly IntenticOsNearbyPrinter[]): string[] => printers.map((printer) => printer.address);
    const [a, b, no] = [find(`a`), find(`b`), find(`no`, { works: `no` })];
    const first = foundOf([], [], [no, b]);
    expect(names(first)).toEqual([`b`, `no`]);
    const second = foundOf(first, [no, b], [a, no]);
    expect(names(second)).toEqual([`b`, `a`, `no`]);
    const third = foundOf(second, [a, no], [a, { ...no, added: true }]);
    expect(names(third)).toEqual([`a`, `no`]);
    expect(third[1]?.added).toBe(true);
});
