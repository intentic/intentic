import type { HostReport } from "@intentic/api-contract";
import type { PrismaClient } from "@intentic/prisma";
import type { Config } from "../../config.js";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "../../durations.js";
import { memoryDb, memoryTable } from "../../memory-db.testing.js";
import { hearEdge } from "./edge-watch.js";
import { lookForSilence, type SweepDeps } from "./silence-sweep.js";
import type { Message, Owner } from "./silence-tell.js";

/* THE LOOK over a small world: three people's sandboxes, one edge, and a clock that moves a minute at a time. Nothing here
 * sends anything: `tell` writes down what would have been said. */

const START = Date.parse(`2026-12-31T08:00:00.000Z`);

interface Box {
    id: string;
    name: string;
    tunnelId: string;
    ownerId: string;
    lastSeenAt: Date | null;
    firstAnnouncedAt: Date | null;
    hostReport: unknown;
    sleepCheckedAt: Date | null;
    goingAt: Date | null;
    goingWhy: string | null;
    activeHost: unknown;
    secondHost: unknown;
    removedAt: Date | null;
}
interface Silence {
    id: string;
    sandboxId: string;
    since: Date;
    clockFrom: Date;
    ours: boolean;
    quiet: string | null;
    toldAt: Date | null;
    toldOn: string | null;
    tellId: string | null;
    backAt: Date | null;
    backToldAt: Date | null;
}

const box = (id: string, ownerId: string, host: string, over: Partial<Box> = {}): Box => ({
    id,
    name: id,
    tunnelId: `${id}-tunnel`,
    ownerId,
    lastSeenAt: new Date(START - HOUR_MS),
    firstAnnouncedAt: new Date(START - 60 * DAY_MS),
    hostReport: null,
    sleepCheckedAt: null,
    goingAt: null,
    goingWhy: null,
    activeHost: { host, manager: `ic`, since: new Date(START - 60 * DAY_MS).toISOString() },
    secondHost: null,
    removedAt: null,
    ...over,
});

const world = (boxes: Box[], over: { readonly hosted?: Record<string, { wokeAt: Date | null }>; readonly preferences?: Record<string, unknown>; readonly runs?: boolean } = {}) => {
    const silences: Silence[] = [];
    const reports: { edge: string; startedAt: Date; heardAt: Date; held: string[] }[] = [];
    // Watched for two months already, so a computer's record can say that it is left on.
    const watches = [{ id: `edges`, since: new Date(START - 60 * DAY_MS), at: new Date(START), held: boxes.map((one) => one.tunnelId), outageAt: null as Date | null, outage: [] as string[] }];
    const owner = (id: string) => ({ id, email: `${id}@example.com`, preferences: over.preferences?.[id] ?? null });
    const relations = {
        owner: (row: Box) => owner(row.ownerId),
        hosted: (row: Box) => (over.hosted?.[row.id] === undefined ? null : { appName: `app-${row.id}`, machineId: `m`, ...over.hosted[row.id] }),
    };
    const joined = (id: string) => {
        const row = boxes.find((one) => one.id === id);
        return row === undefined ? null : { ...row, owner: relations.owner(row), hosted: relations.hosted(row) };
    };
    let number = 0;
    const { prisma } = memoryDb({
        sandbox: memoryTable(boxes, { relations }),
        edgeReport: memoryTable(reports),
        edgeWatch: memoryTable(watches),
        sandboxSilence: memoryTable(silences, {
            defaults: () => ({ id: `silence-${++number}`, quiet: null, toldAt: null, toldOn: null, tellId: null, backAt: null, backToldAt: null }),
            relations: { sandbox: (row) => joined(row.sandboxId) },
        }),
    });
    const said: { at: number; owner: Owner; message: Message }[] = [];
    let now = START;
    const up = new Set(boxes.map((one) => one.tunnelId));
    let startedAt = START - DAY_MS;
    let edgeSpeaks = true;
    const deps: SweepDeps = {
        prisma: prisma as PrismaClient,
        logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never,
        config: { webOrigin: `https://app.example.com` } as Config,
        tell: async (to, message) => {
            said.push({ at: now, owner: to, message });
            return `push`;
        },
        machineRuns: async () => over.runs ?? true,
    };
    const pass = async (minutes: number): Promise<void> => {
        for (let minute = 0; minute < minutes; minute += 1) {
            now += MINUTE_MS;
            if (edgeSpeaks) {
                await hearEdge(prisma, { edge: `edge-1`, startedAt, held: [...up] }, new Date(now));
            }
            await lookForSilence(deps, new Date(now));
        }
    };
    return {
        silences,
        boxes,
        pass,
        drop: (...ids: string[]) => ids.forEach((id) => up.delete(`${id}-tunnel`)),
        dial: (...ids: string[]) => ids.forEach((id) => up.add(`${id}-tunnel`)),
        edge: (speaks: boolean) => (edgeSpeaks = speaks),
        restartEdge: () => (startedAt = now),
        set: (id: string, change: Partial<Box>) => Object.assign(boxes.find((one) => one.id === id) ?? {}, change),
        minutesAgo: (minutes: number) => new Date(now - minutes * MINUTE_MS),
        words: () => said.map(({ message }) => `${message.push.title} | ${message.push.body}`),
        said,
    };
};

const report = (at: Date, over: Partial<HostReport> = {}): HostReport => ({ source: `agent`, machine: `DESK`, os: `linux`, stage: `done`, outcome: `needs-you`, checks: [], at: at.toISOString(), ...over });
const three = (): Box[] => [box(`a`, `ann`, `desk`), box(`b`, `bob`, `tower`), box(`c`, `cid`, `rack`), box(`d`, `dot`, `shelf`)];

describe(`a sandbox that goes silent`, () => {
    it(`is told of once, with its computer gone too, and once more when it is back`, async () => {
        const w = world(three());
        w.drop(`a`);
        await w.pass(9);
        expect(w.words()).toEqual([]);
        await w.pass(20);
        expect(w.words()).toEqual([`"a" cannot be reached | Nothing has reached it for 11 minutes. Its computer, desk, is not answering either.`]);
        expect(w.said[0]?.owner.email).toBe(`ann@example.com`);
        expect(w.said[0]?.message.push.url).toBe(`/s/a/settings`);
        await w.pass(95);
        w.dial(`a`);
        await w.pass(3);
        // Back, and its owner hears so once it has stayed.
        expect(w.said).toHaveLength(1);
        await w.pass(30);
        expect(w.words().slice(1)).toEqual([`"a" is back | It was away for 2 hours 5 minutes.`]);
        // The same notification on each device, quietly.
        expect(w.said[1]?.message.push).toMatchObject({ tag: w.said[0]?.message.push.tag, quiet: true });
    });

    it(`is told of sooner when its computer answers and it does not`, async () => {
        const w = world([...three(), box(`e`, `ann`, `laptop`, { firstAnnouncedAt: new Date(START - DAY_MS) })]);
        w.drop(`e`);
        await w.pass(3);
        w.set(`e`, { hostReport: report(w.minutesAgo(1), { machine: `Laptop`, checks: [{ id: `docker`, label: `Docker`, state: `fail`, problem: `Docker is not running.`, remedy: `Start it.` }] }) });
        await w.pass(3);
        expect(w.words()).toEqual([`"e" cannot be reached | Nothing has reached it for 6 minutes. Its computer, laptop, is on and answers, but the sandbox does not.`]);
        expect(w.said[0]?.message.mail.html).toContain(`Docker is not running.`);
    });

    it(`counts another sandbox of the owner's on the same computer as that computer answering`, async () => {
        const w = world([...three(), box(`e`, `ann`, `Desk`)]);
        w.drop(`e`);
        await w.pass(6);
        expect(w.words()).toEqual([`"e" cannot be reached | Nothing has reached it for 6 minutes. Its computer, Desk, is on and answers, but the sandbox does not.`]);
    });

    it(`is one message for all that one computer took with it, and one for their return`, async () => {
        const w = world([...three(), box(`e`, `ann`, `desk`)]);
        w.drop(`a`, `e`);
        await w.pass(12);
        expect(w.words()).toEqual([`2 sandboxes on desk cannot be reached | "a", "e". The computer is not answering either.`]);
        w.dial(`a`);
        await w.pass(6);
        expect(w.said).toHaveLength(1);
        w.dial(`e`);
        await w.pass(6);
        expect(w.words().slice(1)).toEqual([`2 sandboxes are back | "a", "e". They were away for 19 minutes.`]);
    });

    it(`names the second computer that can take over, and where it runs once that has`, async () => {
        const w = world(three());
        w.set(`a`, { secondHost: { host: `spare`, namedAt: 1, heardAt: 1 } });
        w.drop(`a`);
        await w.pass(12);
        expect(w.words()[0]).toContain(`spare can take over.`);
        w.set(`a`, { activeHost: { host: `spare`, manager: `ic`, since: w.minutesAgo(1).toISOString() } });
        w.dial(`a`);
        await w.pass(6);
        expect(w.words()[1]).toBe(`"a" is back | It was away for 13 minutes. It runs on spare now.`);
    });
});

describe(`what sends nothing`, () => {
    it.each<[string, Partial<Box>]>([
        [`an update that takes twenty minutes`, { goingAt: new Date(START), goingWhy: `update` }],
        [`a restart`, { goingAt: new Date(START), goingWhy: `restart` }],
        [`a computer switched off`, { goingAt: new Date(START), goingWhy: `computer-shutdown` }],
        [`a computer put to sleep`, { goingAt: new Date(START), goingWhy: `computer-sleep` }],
        [`a sandbox its owner stopped`, { goingAt: new Date(START), goingWhy: `stop` }],
        [`a sandbox its owner removed`, { removedAt: new Date(START) }],
    ])(`%s`, async (_what, over) => {
        const w = world(three());
        w.set(`a`, over);
        w.drop(`a`);
        await w.pass(20);
        w.dial(`a`);
        await w.pass(10);
        expect(w.said).toEqual([]);
        // And none of it counts against the computer later.
        expect(w.silences).toEqual([]);
    });

    it(`a hosted sandbox that was put to sleep, and one that slept by itself before anybody wrote it down`, async () => {
        const asleep = world(three(), { hosted: { a: { wokeAt: null } } });
        asleep.drop(`a`);
        await asleep.pass(60);
        expect(asleep.said).toEqual([]);
        const slept = world(three(), { hosted: { a: { wokeAt: new Date(START - HOUR_MS) } }, runs: false });
        slept.drop(`a`);
        await slept.pass(60);
        expect(slept.said).toEqual([]);
    });

    it(`an outage of the edge, however long, and then only who is still missing after it`, async () => {
        const w = world(three());
        w.drop(`a`, `b`, `c`, `d`);
        await w.pass(40);
        expect(w.said).toEqual([]);
        w.dial(`a`, `b`, `c`);
        await w.pass(8);
        expect(w.said).toEqual([]);
        await w.pass(10);
        expect(w.words()).toEqual([expect.stringContaining(`"d" cannot be reached`)]);
        expect(w.silences.filter((silence) => silence.sandboxId !== `d`)).toEqual([]);
    });

    it(`an outage whose drops come a minute apart`, async () => {
        const w = world(three());
        w.drop(`a`);
        await w.pass(1);
        w.drop(`b`);
        await w.pass(1);
        w.drop(`c`);
        await w.pass(60);
        expect(w.said).toEqual([]);
    });

    it(`an edge that restarts: every sandbox gets its time to dial back from there`, async () => {
        const w = world([box(`a`, `ann`, `desk`), box(`e`, `ann`, `desk`)]);
        w.restartEdge();
        w.drop(`a`, `e`);
        await w.pass(3);
        w.dial(`a`, `e`);
        await w.pass(10);
        expect(w.said).toEqual([]);
        expect(w.silences).toEqual([]);
    });

    it(`the platform's own outage: no edge is heard, and nothing is judged until one is`, async () => {
        const w = world(three());
        w.edge(false);
        w.drop(`a`);
        await w.pass(120);
        expect(w.silences).toEqual([]);
        w.edge(true);
        w.dial(`a`);
        await w.pass(10);
        expect(w.said).toEqual([]);
    });

    it(`a connection that comes and goes every few minutes`, async () => {
        const w = world(three());
        for (let turn = 0; turn < 20; turn += 1) {
            w.drop(`a`);
            await w.pass(4);
            w.dial(`a`);
            await w.pass(2);
        }
        expect(w.said).toEqual([]);
        expect(w.silences).toEqual([]);
    });

    it(`a connection that comes and goes slowly is one message and no more for hours`, async () => {
        const w = world(three());
        w.set(`a`, { hostReport: report(new Date(START + 10 * DAY_MS)) });
        for (let turn = 0; turn < 6; turn += 1) {
            w.drop(`a`);
            await w.pass(8);
            w.dial(`a`);
            await w.pass(2);
        }
        expect(w.said).toHaveLength(1);
    });

    it(`a computer that is switched off at night, once one night has shown it`, async () => {
        const w = world(three());
        // Its first night goes by while it is not watched for long enough to say anything.
        w.set(`a`, { firstAnnouncedAt: new Date(START - DAY_MS) });
        w.drop(`a`);
        await w.pass(8 * 60);
        w.dial(`a`);
        await w.pass(60);
        w.set(`a`, { firstAnnouncedAt: new Date(START - 60 * DAY_MS) });
        w.drop(`a`);
        await w.pass(8 * 60);
        expect(w.said).toEqual([]);
    });

    it(`an owner who switched the messages off`, async () => {
        const w = world(three(), { preferences: { ann: { "ui-sandbox-silence": `off` } } });
        w.drop(`a`, `b`);
        // Two owners of four at once would be taken for ours.
        w.dial(`b`);
        await w.pass(60);
        expect(w.said).toEqual([]);
    });
});

it(`a look that was cut off before it ended finds the same drops again, and opens none twice`, async () => {
    const w = world(three());
    w.drop(`a`);
    await w.pass(1);
    expect(w.silences).toHaveLength(1);
    await w.pass(2);
    expect(w.silences).toHaveLength(1);
});
