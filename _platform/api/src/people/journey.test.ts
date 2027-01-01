import { DAY_MS, HOUR_MS, MINUTE_MS } from "../durations.js";
import { memoryDb, memoryTable } from "../memory-db.testing.js";
import { type JourneyAccount, journeyAccounts, journeyAttention, journeyFaults, journeysOf } from "./journey.js";

const NOW = Date.parse(`2027-01-01T12:00:00Z`);
const ago = (ms: number): Date => new Date(NOW - ms);

type Box = JourneyAccount["sandboxes"][number];
const NOTHING: Box = {
    createdAt: ago(5 * HOUR_MS),
    setupCodeClaimedAt: null,
    firstAnnouncedAt: null,
    lastSeenAt: null,
    saysSteps: true,
    firstModelAt: null,
    firstMessageAt: null,
    firstTurnAt: null,
    hosted: false,
};
const UP: Box = { ...NOTHING, firstAnnouncedAt: ago(4 * HOUR_MS), lastSeenAt: ago(MINUTE_MS) };
const account = (name: string, sandboxes: readonly Box[], change: Partial<JourneyAccount> = {}): JourneyAccount => ({
    email: `${name}@customer.test`,
    createdAt: ago(6 * HOUR_MS),
    sandboxes,
    gaveUp: false,
    ...change,
});
const stopsOf = (...accounts: JourneyAccount[]) => journeysOf(accounts, NOW).stops.map(({ email, step }) => [email.split(`@`)[0], step]);

it(`says which step each person stopped at, though nothing failed`, () => {
    expect(
        stopsOf(
            account(`no-sandbox`, []),
            account(`never-ran-it`, [NOTHING]),
            account(`ran-it`, [{ ...NOTHING, setupCodeClaimedAt: ago(2 * HOUR_MS) }]),
            account(`hosted-down`, [{ ...NOTHING, createdAt: ago(20 * MINUTE_MS), hosted: true }]),
            account(`no-plan`, [UP]),
            account(`no-message`, [{ ...UP, firstModelAt: ago(3 * HOUR_MS) }]),
            account(`no-answer`, [{ ...UP, firstModelAt: ago(3 * HOUR_MS), firstMessageAt: ago(2 * HOUR_MS) }]),
            account(`older-daemon`, [{ ...UP, saysSteps: false }]),
            account(`done`, [{ ...UP, firstTurnAt: ago(HOUR_MS) }]),
        ),
    ).toEqual([
        [`no-sandbox`, `sandbox`],
        [`never-ran-it`, `command`],
        [`ran-it`, `connect`],
        [`hosted-down`, `connect`],
        [`no-plan`, `model`],
        [`no-message`, `message`],
        [`no-answer`, `result`],
        [`older-daemon`, `use`],
    ]);
});

it(`leaves somebody inside a deadline alone, and reads the sandbox they got furthest in`, () => {
    expect(
        stopsOf(
            account(`just-came`, [], { createdAt: ago(10 * MINUTE_MS) }),
            account(`starting`, [{ ...NOTHING, createdAt: ago(5 * MINUTE_MS), hosted: true }]),
            account(`waiting`, [{ ...UP, firstModelAt: ago(3 * HOUR_MS), firstMessageAt: ago(20 * MINUTE_MS) }]),
            account(`second-try`, [NOTHING, { ...UP, firstTurnAt: ago(HOUR_MS) }]),
        ),
    ).toEqual([]);
});

it(`tells of a step once it stops several people and a good share of those who reached it, and names nobody`, () => {
    const done = (count: number) => Array.from({ length: count }, (_, index) => account(`done-${index}`, [{ ...UP, firstTurnAt: ago(HOUR_MS) }]));
    const stuck = (count: number) => Array.from({ length: count }, (_, index) => account(`stuck-${index}`, [UP], { gaveUp: index === 0 }));
    const faults = (...accounts: JourneyAccount[]) => journeyFaults(journeysOf(accounts, NOW), NOW);
    expect(faults(...done(1), ...stuck(2))).toEqual([]);
    expect(faults(...done(12), ...stuck(3))).toEqual([]);
    const [told, ...rest] = faults(...done(5), ...stuck(3));
    expect(rest).toEqual([]);
    expect(told).toMatchObject({ key: `model`, severity: `warning`, title: `3 of 8 new people stopped before connecting a model` });
    expect(JSON.stringify(told)).not.toContain(`customer.test`);
});

it(`tells at once, as urgent, of a hosted sandbox that never came up`, () => {
    const down = (since: number) => journeyFaults(journeysOf([account(`alice`, [{ ...NOTHING, createdAt: ago(since), hosted: true }])], NOW), NOW);
    expect(down(10 * MINUTE_MS)).toEqual([]);
    expect(down(16 * MINUTE_MS)).toMatchObject([{ key: `hosted-unstarted`, severity: `danger`, title: `One person got a hosted sandbox that never came up` }]);
    expect(down(2 * DAY_MS)).toEqual([]);
});

it(`lists for the panel who stopped where`, () => {
    const rows = journeyAttention(journeysOf([account(`alice`, [UP]), account(`bob`, [UP], { gaveUp: true })], NOW));
    expect(rows).toMatchObject([{ kind: `people-stopped`, title: `2 of 2 new people stopped before connecting a model` }]);
    expect(rows[0]?.detail).toContain(`alice@customer.test 2027-01-01`);
    expect(rows[0]?.detail).toContain(`bob@customer.test 2027-01-01, deleted it`);
});

it(`reads everybody new but the team and the people who came for somebody else's sandbox`, async () => {
    const user = (name: string, change: object = {}) => ({
        email: `${name}@customer.test`,
        createdAt: ago(DAY_MS),
        sandboxes: [] as object[],
        sandboxTrash: [] as object[],
        hostedProvisions: [] as object[],
        ...change,
    });
    const rows = [
        user(`alice`),
        user(`guest`),
        user(`left`, { sandboxTrash: [{ id: `t` }] }),
        user(`hosted`, { sandboxes: [{ ...NOTHING, hosted: null }], hostedProvisions: [{ id: `p` }] }),
        user(`long-ago`, { createdAt: ago(60 * DAY_MS) }),
        user(`team`),
    ];
    const { prisma } = memoryDb({
        user: memoryTable(rows, { relations: { sandboxes: (row) => row.sandboxes, sandboxTrash: (row) => row.sandboxTrash, hostedProvisions: (row) => row.hostedProvisions } }),
        sandboxMember: memoryTable([{ email: `guest@customer.test` }]),
    });
    const accounts = await journeyAccounts(prisma, (email) => email.startsWith(`team`), ago(30 * DAY_MS));
    expect(accounts.map(({ email, gaveUp, sandboxes }) => [email.split(`@`)[0], gaveUp, sandboxes.map((box) => box.hosted)])).toEqual([
        [`alice`, false, []],
        [`left`, true, []],
        [`hosted`, false, [true]],
    ]);
});
