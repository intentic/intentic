import type { AdminAttentionItem } from "@intentic/api-contract";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import type { Config } from "../config.js";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "../durations.js";
import { memoryDb } from "../memory-db.testing.js";
import { mailUnreadProblems, type OperatorFault, problemHappened, problemsStanding, readProblems } from "./operator-problems.js";
import { operatorProblemRoutes } from "./operator-problems.routes.js";
import { operatorTables } from "./operator-problems.testing.js";
import { attentionFaults } from "./operator-watch.js";

// SAFETY: only these three are called.
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;
const START = Date.parse(`2026-12-28T12:00:00Z`);
const KEY = `a-key-of-the-operators`;

const world = (keyHash = sha256Hex(KEY)) => {
    const mails: { subject: string; html: string }[] = [];
    stubGlobal(`fetch`, async (_url: unknown, init: RequestInit) => {
        mails.push(JSON.parse(String(init.body)));
        return Response.json({});
    });
    const { prisma } = memoryDb(operatorTables());
    // SAFETY: the parts of the configuration this module reads.
    const config: Config = { webOrigin: `https://app.test`, admin: { emails: `ops@test` }, email: { apiKey: `k`, from: `i@test` }, operator: { keyHash } } as never;
    return {
        prisma,
        config,
        mails,
        stands: (at: number, ...faults: OperatorFault[]) => problemsStanding(prisma, `watch`, faults, at),
        mailsAt: async (at: number) => {
            await mailUnreadProblems({ prisma, config, logger }, at);
            return mails.length;
        },
        listed: async (at: number) => (await readProblems(prisma, at)).map((problem) => problem.title),
    };
};
const full: OperatorFault = { key: `capacity`, severity: `danger`, title: `The lane is full`, subject: `Hosted lane`, state: `50 of 50`, detail: `50 of 50` };
const edge: OperatorFault = { key: `edge`, severity: `danger`, title: `The edge is down`, subject: `Edge`, state: `down`, detail: `no answer` };

afterEach(() => unstubAllGlobals());

describe(`the list`, () => {
    it(`holds what stands and drops what a later pass no longer finds, one watch never closing another's`, async () => {
        const { prisma, stands, listed } = world();
        await stands(START, full, edge);
        await problemsStanding(prisma, `canary`, [{ ...full, title: `No machine came up` }], START);
        await stands(START + MINUTE_MS, edge);
        expect((await listed(START + MINUTE_MS)).toSorted()).toEqual([`No machine came up`, `The edge is down`]);
    });

    it(`tells the worst first, what can wait last`, async () => {
        const { prisma, stands } = world();
        await stands(START, { ...full, key: `left`, severity: `info`, title: `Leftovers` }, { ...full, key: `near`, severity: `warning`, title: `Nearly full` }, full);
        expect((await readProblems(prisma, START)).map(({ title, severity }) => [title, severity])).toEqual([[`The lane is full`, `danger`], [`Nearly full`, `warning`], [`Leftovers`, `info`]]);
    });

    it(`takes a problem back within hours as the same one, and as a new one after that`, async () => {
        const { prisma, stands } = world();
        const sinceAt = async (at: number) => (await readProblems(prisma, at)).map((problem) => Date.parse(problem.since));
        await stands(START, full);
        await stands(START + HOUR_MS);
        expect(await sinceAt(START + HOUR_MS)).toEqual([]);
        await stands(START + 2 * HOUR_MS, full);
        expect(await sinceAt(START + 2 * HOUR_MS)).toEqual([START]);
        await stands(START + 3 * HOUR_MS);
        await stands(START + 10 * HOUR_MS, full);
        expect(await sinceAt(START + 10 * HOUR_MS)).toEqual([START + 10 * HOUR_MS]);
    });

    it(`drops something that happened once after three days, and what its watch stopped looking for`, async () => {
        const { prisma, stands, listed } = world();
        await problemHappened(prisma, `watch`, { ...full, title: `A disk was lost` }, START);
        await stands(START, edge);
        expect(await listed(START + 2 * DAY_MS)).toHaveLength(2);
        expect(await listed(START + 3 * DAY_MS + 1)).toEqual([]);
    });
});

describe(`the mail`, () => {
    it(`goes out once a sandbox had fifteen minutes to read a problem and did not`, async () => {
        const { stands, mailsAt, listed, mails } = world();
        await stands(START, full);
        expect([await mailsAt(START + 14 * MINUTE_MS), await mailsAt(START + 15 * MINUTE_MS)]).toEqual([0, 1]);
        expect(mails[0]?.subject).toBe(`intentic: The lane is full`);
        await stands(START + 20 * MINUTE_MS, full, edge);
        await listed(START + 21 * MINUTE_MS);
        expect(await mailsAt(START + DAY_MS)).toBe(1);
    });

    it(`goes out at once where no sandbox was given the key, and again every six hours while the problem stands`, async () => {
        const { prisma, stands, mailsAt, mails } = world(``);
        await stands(START, full);
        await problemHappened(prisma, `watch`, { ...full, key: `gone`, title: `A disk was lost` }, START - 1);
        expect([await mailsAt(START), await mailsAt(START + HOUR_MS)]).toEqual([1, 1]);
        expect(mails[0]?.html).toContain(`A disk was lost`);
        expect(await mailsAt(START + 6 * HOUR_MS)).toBe(2);
        expect(mails[1]?.html).not.toContain(`A disk was lost`);
    });

    it(`says nothing of what another mail already told`, async () => {
        const { prisma, mailsAt } = world(``);
        await problemHappened(prisma, `report`, { ...full, title: `A message was reported` }, START, true);
        await problemsStanding(prisma, `attention`, [full], START);
        expect(await mailsAt(START + HOUR_MS)).toBe(0);
    });
});

it(`opens the list to the operator's key alone, and to nobody on a platform with none`, async () => {
    const { prisma, config, stands } = world();
    await stands(START, full);
    const ask = async (of: Pick<Config, "operator">, authorization?: string) =>
        operatorProblemRoutes({ config: of, prisma, now: () => START }).request(`/operator/problems`, authorization === undefined ? {} : { headers: { authorization } });
    expect((await ask(config)).status).toBe(401);
    expect((await ask(config, `Bearer ${sha256Hex(KEY)}`)).status).toBe(401);
    expect((await ask({ operator: { keyHash: `` } }, `Bearer `)).status).toBe(404);
    const answered = await ask(config, `Bearer ${KEY}`);
    expect(await answered.json()).toEqual({
        problems: [{ id: `watch:capacity`, severity: `danger`, title: `The lane is full`, subject: `Hosted lane`, state: `50 of 50`, detail: `50 of 50`, since: new Date(START).toISOString() }],
    });
});

it(`counts the attention feed by kind and names nobody`, () => {
    const setup = (at: string): AdminAttentionItem => ({ kind: `stuck-setup`, severity: `danger`, title: `Setup stuck for alice@example.com`, email: `alice@example.com`, at });
    const faults = attentionFaults([setup(`2026-12-28T10:00:00.000Z`), setup(`2026-12-28T11:00:00.000Z`)]);
    expect(faults).toMatchObject([{ key: `stuck-setup`, severity: `warning`, title: `2 sandbox setups started and never connected`, subject: `Sandbox setup`, state: `2 never connected`, movedAt: new Date(`2026-12-28T11:00:00Z`) }]);
    expect(JSON.stringify(faults)).not.toContain(`alice`);
});
