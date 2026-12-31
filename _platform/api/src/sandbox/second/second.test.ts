import { type HostSecondAsk, SECOND_LEASE_MS } from "@intentic/api-contract";
import type { PrismaClient } from "@intentic/prisma";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { call } from "@orpc/server";
import type { OrpcContext } from "../../context.js";
import { MINUTE_MS } from "../../durations.js";
import { memoryDb, memoryTable } from "../../memory-db.testing.js";
import { testConfig } from "../../testing.js";
import { hostReportKey } from "../host-report.js";
import { silenceHttpRoutes, silenceRoutes } from "../silence/silence.routes.js";
import { announceActive } from "../active/active-host-announce.js";
import { afterTakeover, heardSecond, isWorthWriting, pressLives, secondHostOf, secondStandingOf, secondSummaryOf } from "./second-host.js";
import { secondHttpRoutes, secondRoutes } from "./second.routes.js";

/* A SECOND COMPUTER AND THE LAST WORDS, over the wire: what a computer proves with a sandbox's report key, what its owner's
 * press comes to, and that nothing is ever taken over while the first one still answers. */

const ID = `abc123def456`;
const TOKEN = `connect-token`;

interface Box {
    id: string;
    ownerId: string;
    orgId: null;
    tunnelId: string;
    token: string;
    tokenDigest: string;
    removedAt: Date | null;
    activeHost: unknown;
    secondHost: unknown;
    secondDroppedAt: Date | null;
    takeOverAskedAt: Date | null;
    goingAt: Date | null;
    goingWhy: string | null;
    lastSeenAt: Date | null;
}

const world = () => {
    const sandbox: Box = {
        id: `s1`,
        ownerId: `ann`,
        orgId: null,
        tunnelId: ID,
        token: TOKEN,
        tokenDigest: sha256Hex(TOKEN),
        removedAt: null,
        activeHost: { host: `desk`, os: `linux`, manager: `ic`, since: new Date(Date.now() - 60 * MINUTE_MS).toISOString() },
        secondHost: null,
        secondDroppedAt: null,
        takeOverAskedAt: null,
        goingAt: null,
        goingWhy: null,
        lastSeenAt: new Date(Date.now() - 20 * MINUTE_MS),
    };
    const edges: { edge: string; startedAt: Date; heardAt: Date; held: string[] }[] = [];
    const loans: { sandboxId: string; sealed: string }[] = [];
    const silences: { id: string; sandboxId: string; tellId: string; words: unknown }[] = [];
    const { prisma } = memoryDb({
        sandbox: memoryTable([sandbox], { relations: { hosted: () => null, org: () => null } }),
        edgeReport: memoryTable(edges),
        sandboxPushLoan: memoryTable(loans),
        sandboxSilence: memoryTable(silences, { relations: { sandbox: () => ({ ownerId: `ann` }) } }),
    });
    const config = testConfig();
    const deps = { config, prisma: prisma as PrismaClient };
    const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
        const app = path === `/host-report/second` ? secondHttpRoutes(deps) : silenceHttpRoutes(deps);
        return await app.request(path, { method: `POST`, headers: { "content-type": `application/json`, ...headers }, body: JSON.stringify(body) });
    };
    // SAFETY: the routes read only these parts of the context.
    const as = (id: string) => ({ context: { prisma, config, user: { id, email: `${id}@example.com` }, logger: { info: jest.fn() } } as unknown as OrpcContext });
    const ask = async (over: Partial<HostSecondAsk[`asks`][number]> = {}, computer: Partial<HostSecondAsk> = {}) => {
        const answer = await post(`/host-report/second`, {
            asks: [{ sandbox: ID, key: hostReportKey(TOKEN), namedAt: Date.now() - MINUTE_MS, backupAt: Date.now() - 5 * MINUTE_MS, ...over }],
            host: `spare`,
            os: `linux`,
            ...computer,
        });
        return await answer.json();
    };
    return {
        prisma: prisma as PrismaClient,
        sandbox,
        edges,
        loans,
        silences,
        post,
        ask,
        press: (who = `ann`) => call(secondRoutes.takeOver, { sandboxId: `s1` }, as(who)),
        drop: () => call(secondRoutes.dropSecond, { sandboxId: `s1` }, as(`ann`)),
        notice: (tag: string, who = `ann`) => call(silenceRoutes.silenceNotice, { tag }, as(who)),
        hold: (held: string[]) => edges.splice(0, edges.length, { edge: `e`, startedAt: new Date(0), heardAt: new Date(), held }),
    };
};

describe(`the second computer`, () => {
    it(`is known from its own asks, and hears its owner's press once`, async () => {
        const w = world();
        w.hold([]);
        expect(await w.ask()).toEqual({ take: [], forget: [], held: [] });
        expect(secondHostOf(w.sandbox.secondHost)).toMatchObject({ host: `spare`, os: `linux` });
        expect(await w.press()).toEqual({ ok: true });
        expect(await w.ask()).toEqual({ take: [ID], forget: [], held: [] });
        expect(await w.ask()).toEqual({ take: [], forget: [], held: [] });
        expect(w.sandbox.takeOverAskedAt).toBeNull();
    });

    it(`waits with a press until the platform's last word to the first computer is too old for its copy to start on`, async () => {
        const w = world();
        w.hold([]);
        w.sandbox.lastSeenAt = new Date(Date.now() - SECOND_LEASE_MS + MINUTE_MS);
        await w.ask();
        await w.press();
        expect(await w.ask()).toEqual({ take: [], forget: [], held: [ID] });
        w.sandbox.lastSeenAt = new Date(Date.now() - SECOND_LEASE_MS);
        expect(await w.ask()).toEqual({ take: [ID], forget: [], held: [] });
    });

    it(`says nothing to a caller that cannot prove it was named`, async () => {
        const w = world();
        expect(await w.ask({ key: `0`.repeat(64) })).toEqual({ take: [], forget: [], held: [] });
        expect(w.sandbox.secondHost).toBeNull();
    });

    it.each<[string, (w: ReturnType<typeof world>) => unknown]>([
        [`none is named`, () => undefined],
        [`the sandbox answers`, async (w) => (await w.ask(), w.hold([ID]))],
        [`it was not heard lately`, async (w) => (await w.ask(), Object.assign(w.sandbox.secondHost as object, { heardAt: Date.now() - 20 * MINUTE_MS }))],
        [`it has no backup it can restore`, (w) => w.ask({ backupAt: undefined, problem: `The backups' folder is not there.` })],
    ])(`cannot be pressed for while %s`, async (_what, arrange) => {
        const w = world();
        await arrange(w);
        await expect(w.press()).rejects.toMatchObject({ code: `CONFLICT` });
        expect(w.sandbox.takeOverAskedAt).toBeNull();
    });

    it(`is not pressed for twice while it restores, and says why the last try failed`, async () => {
        const w = world();
        w.hold([]);
        const since = Date.now() - MINUTE_MS;
        await w.ask({ takingSince: since });
        await expect(w.press()).rejects.toThrow(`already taking`);
        expect(secondSummaryOf(w.sandbox.secondHost, Date.now())).toMatchObject({ takingSince: new Date(since).toISOString() });
        await w.ask({ failed: `the disk is full` });
        expect(await w.press()).toEqual({ ok: true });
        const said = secondSummaryOf(w.sandbox.secondHost, Date.now());
        expect(said).toMatchObject({ failed: `the disk is full` });
        expect(said).not.toHaveProperty(`takingSince`);
    });

    it(`is its owner's to press for, and nobody else's`, async () => {
        const w = world();
        await w.ask();
        await expect(w.press(`bob`)).rejects.toMatchObject({ code: `NOT_FOUND` });
    });

    it(`does not take over once the first answers again, nor on a press from long ago`, async () => {
        const back = world();
        await back.ask();
        await back.press();
        back.hold([ID]);
        expect(await back.ask()).toEqual({ take: [], forget: [], held: [ID] });
        expect(back.sandbox.takeOverAskedAt).toBeNull();
        const late = world();
        await late.ask();
        late.sandbox.takeOverAskedAt = new Date(Date.now() - 16 * MINUTE_MS);
        expect(await late.ask()).toEqual({ take: [], forget: [], held: [] });
        expect(pressLives(new Date(0), Date.now())).toBe(false);
    });

    it(`forgets once it is taken back, and can be named anew after`, async () => {
        const w = world();
        await w.ask();
        await w.drop();
        expect(w.sandbox.secondHost).toBeNull();
        expect(await w.ask()).toEqual({ take: [], forget: [ID], held: [] });
        expect(await w.ask({ namedAt: Date.now() + 1 })).toEqual({ take: [], forget: [], held: [] });
        expect(secondSummaryOf(w.sandbox.secondHost, Date.now())).toMatchObject({ host: `spare`, here: true });
    });
});

describe(`what an ask comes to`, () => {
    const now = 1_000_000;
    const ask = { host: `spare`, machineId: `m2`, asks: [] } as unknown as HostSecondAsk;
    const one = { sandbox: ID, key: `k`, namedAt: 500 };
    const held = { host: `spare`, machineId: `m2`, namedAt: 500, heardAt: now - 1000 };

    it(`forgets one that runs it itself, and one replaced by another since`, () => {
        const row = { second: undefined, droppedAt: null, active: undefined };
        expect(heardSecond({ ...row, active: { host: `other name`, machineId: `m2`, manager: `ic`, since: `` } }, ask, one, now)).toBe(`forget`);
        expect(heardSecond({ ...row, second: { host: `third`, namedAt: 600, heardAt: now } }, ask, one, now)).toBe(`forget`);
        // Named after that one: it is this one now.
        expect(heardSecond({ ...row, second: { host: `third`, namedAt: 400, heardAt: now } }, ask, one, now)).toMatchObject({ host: `spare`, namedAt: 500 });
    });

    it(`is written when it changes, and every few minutes otherwise`, () => {
        expect(isWorthWriting(held, { ...held, heardAt: now })).toBe(false);
        expect(isWorthWriting(held, { ...held, heardAt: now, backupAt: 1 })).toBe(true);
        expect(isWorthWriting(held, { ...held, heardAt: now + 3 * MINUTE_MS })).toBe(true);
        expect(isWorthWriting(undefined, held)).toBe(true);
    });
});

describe(`a takeover that happened`, () => {
    const desk = { host: `desk`, manager: `ic`, since: `` } as const;
    const spare = { host: `spare`, manager: `ic`, since: `` } as const;
    const second = { host: `Spare`, namedAt: 1, heardAt: 2, backupAt: Date.UTC(2026, 11, 31, 10) };
    const at = new Date(Date.UTC(2026, 11, 31, 12));

    it(`is told with the computer it left, the one it runs on and the age of its backup`, () => {
        expect(afterTakeover(second, desk, spare, at)).toEqual({
            named: true,
            takenOver: { from: `desk`, host: `spare`, at: at.toISOString(), backupAt: `2026-12-31T10:00:00.000Z` },
        });
        // A move to a computer nobody named, and the first one claiming its own back, leave nothing to tell.
        expect(afterTakeover(second, desk, { ...spare, host: `third` }, at)).toEqual({ named: false, takenOver: null });
        expect(afterTakeover(undefined, spare, desk, at)).toEqual({ named: false, takenOver: null });
    });

    it(`is written with the announce that makes the named computer the active one, and the first hears it is not`, async () => {
        const w = world();
        await w.ask();
        const row = () => ({ ...w.sandbox, activeEpoch: 0 }) as unknown as Parameters<typeof announceActive>[1][`sandbox`];
        const logger = { info: jest.fn() } as unknown as Parameters<typeof announceActive>[1][`logger`];
        Object.assign(w.sandbox, { activeEpoch: 0 });
        const now = new Date();
        const took = await announceActive(w.prisma, { sandbox: row(), copy: { instance: `i2`, host: `spare`, os: `linux` }, body: { manager: `ic`, takeover: { v: 1, at: now.getTime(), by: `move` } }, now, logger });
        expect(took).toMatchObject({ active: true, activeEpoch: 1, activeHost: { host: `spare` } });
        expect(w.sandbox).toMatchObject({ takenOver: { from: `desk`, host: `spare` } });
        const back = await announceActive(w.prisma, { sandbox: { ...row(), activeEpoch: 1 }, copy: { instance: `i1`, host: `desk`, os: `linux` }, body: { manager: `ic` }, now, logger });
        expect(back).toMatchObject({ active: false, activeHost: { host: `spare` } });
    });

    it(`is what the first computer waits for: it hears who is named, and the named one hears nothing of itself`, () => {
        const row = { secondHost: second, secondDroppedAt: new Date(5) };
        expect(secondStandingOf(row, `desk`)).toEqual({ host: `Spare`, droppedAt: 5 });
        expect(secondStandingOf(row, `spare`)).toEqual({ droppedAt: 5 });
        expect(secondStandingOf({ secondHost: null, secondDroppedAt: null }, `desk`)).toEqual({});
    });
});

describe(`the last words`, () => {
    it(`of a sandbox are its connect token's to say`, async () => {
        const w = world();
        expect((await w.post(`/sandbox/going`, { why: `update` }, { "x-intentic-connect": TOKEN })).status).toBe(200);
        expect(w.sandbox).toMatchObject({ goingWhy: `update`, goingAt: expect.any(Date) });
        expect((await w.post(`/sandbox/going`, { why: `update` }, { "x-intentic-connect": `other` })).status).toBe(404);
        // A reason from a later daemon is one that calls nobody.
        await w.post(`/sandbox/going`, { why: `teleport` }, { "x-intentic-connect": TOKEN });
        expect(w.sandbox.goingWhy).toBe(`stop`);
    });

    it(`of a computer are its report keys' to say, for each of its sandboxes`, async () => {
        const w = world();
        const say = (key: string, why: string) => w.post(`/host-report/going`, { asks: [{ sandbox: ID, key }], why });
        expect((await say(`0`.repeat(64), `sleep`)).status).toBe(204);
        expect(w.sandbox.goingWhy).toBeNull();
        await say(hostReportKey(TOKEN), `sleep`);
        expect(w.sandbox.goingWhy).toBe(`computer-sleep`);
    });

    it(`lend the owner's browsers, sealed, and take them back`, async () => {
        const w = world();
        const channels = [{ endpoint: `https://fcm.googleapis.com/x`, p256dh: `p`, auth: `a`, authorization: `vapid`, until: 1 }];
        expect((await w.post(`/sandbox/push-loans`, { channels }, { "x-intentic-connect": TOKEN })).status).toBe(200);
        expect(w.loans).toHaveLength(1);
        await w.post(`/sandbox/push-loans`, { channels: [] }, { "x-intentic-connect": TOKEN });
        expect(w.loans).toEqual([]);
    });
});

it(`an app asks for the words of a push by its tag, its owner's alone`, async () => {
    const w = world();
    w.silences.push({ id: `1`, sandboxId: `s1`, tellId: `t1`, words: { title: `"a" is back`, body: `b`, path: `/s/s1/sandbox`, quiet: true } });
    expect(await w.notice(`silence-t1`)).toEqual({ title: `"a" is back`, body: `b`, url: `/s/s1/sandbox`, quiet: true });
    await expect(w.notice(`silence-t1`, `bob`)).rejects.toMatchObject({ code: `NOT_FOUND` });
    await expect(w.notice(`turn-1`)).rejects.toMatchObject({ code: `NOT_FOUND` });
});
