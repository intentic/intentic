import { ACCOUNT_PREFERENCES_MAX } from "@intentic/api-contract";
import type { PrismaClient } from "@intentic/prisma";
import { call } from "@orpc/server";
import type { OrpcContext } from "../context.js";
import { meRoutes } from "./me.routes.js";

/* THE ACCOUNT'S OWN PREFERENCES against an in-memory user table, and its data export against a recording client. */

// SAFETY: a test double standing in for a type it implements only the part of that these routes call; a call outside
// that part fails the test loudly rather than passing.
const stand = <T>(double: object): T => double as T;

interface Row {
    preferences: unknown;
}

const world = (mine: unknown = null) => {
    const rows = new Map<string, Row>([
        [`user-1`, { preferences: mine }],
        [`user-2`, { preferences: { "ui-skin": `silver` } }],
    ]);
    const locks: string[] = [];
    const user = {
        findUnique: async ({ where }: { where: { id: string } }) => rows.get(where.id) ?? null,
        update: async ({ where, data }: { where: { id: string }; data: Row }) => {
            rows.set(where.id, { preferences: data.preferences });
            return rows.get(where.id);
        },
    };
    const tx = {
        user,
        $executeRaw: async (sql: TemplateStringsArray, ...values: readonly string[]) => {
            locks.push(`${/FROM "(\w+)"/u.exec(sql.join(``))?.[1] ?? `?`}:${values.join(`,`)}`);
            return 1;
        },
    };
    const prisma = stand<PrismaClient>({ user, $transaction: async <T>(work: (client: typeof tx) => Promise<T>): Promise<T> => work(tx) });
    return { rows, locks, prisma };
};

const as = (prisma: PrismaClient): OrpcContext =>
    stand<OrpcContext>({
        prisma,
        user: { id: `user-1`, email: `one@x.test`, name: `One`, image: null, emailVerified: true },
        logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    });

describe(`the account's preferences`, () => {
    it.each<[string, unknown, Record<string, string>]>([
        [`nothing, of an account that kept nothing`, null, {}],
        [`nothing, of a column that holds no set`, [`ui-skin`], {}],
        [
            `what still reads, dropping only the entries that no longer do`,
            { "ui-skin": `silver`, "Not a name": `x`, "ui-text-size": 5, "ui-locale": `x`.repeat(600), "ui-motion": `off` },
            { "ui-skin": `silver`, "ui-motion": `off` },
        ],
    ])(`read as %s`, async (_what, kept, values) => {
        expect(await call(meRoutes.preferences, undefined, { context: as(world(kept).prisma) })).toEqual({ values });
    });

    it(`set and remove what a patch names, keep the rest, and touch only the caller's row, under its lock`, async () => {
        const { prisma, rows, locks } = world({ "ui-skin": `silver`, "ui-color-scheme": `dark`, "ui-locale": `pl` });
        const values = { "ui-color-scheme": `light`, "ui-skin": null, "ui-wallpaper": `dunes` };
        const expected = { "ui-color-scheme": `light`, "ui-locale": `pl`, "ui-wallpaper": `dunes` };
        expect(await call(meRoutes.setPreferences, { values }, { context: as(prisma) })).toEqual({ values: expected });
        expect([...rows.values()].map((row) => row.preferences)).toEqual([expected, { "ui-skin": `silver` }]);
        // A second device's save waits for this one rather than writing over it.
        expect(locks).toEqual([`user:user-1`]);
    });

    it(`refuse a patch that would pass the cap whole, and still take one that replaces at it`, async () => {
        const full = Object.fromEntries(Array.from({ length: ACCOUNT_PREFERENCES_MAX }, (_, n) => [`ui-pref-${n}`, `${n}`]));
        const { prisma, rows } = world(full);
        const patch = (values: Record<string, string>) => call(meRoutes.setPreferences, { values }, { context: as(prisma) });
        await expect(patch({ "ui-one-more": `x`, "ui-pref-0": `changed` })).rejects.toMatchObject({ code: `BAD_REQUEST` });
        expect(rows.get(`user-1`)?.preferences).toEqual(full);
        expect((await patch({ "ui-pref-0": `changed` })).values).toEqual({ ...full, "ui-pref-0": `changed` });
    });
});

// A query's columns as Prisma takes them: a column, or a relation with columns of its own.
type Select = { readonly [column: string]: true | { readonly select?: Select } };

describe(`me.export`, () => {
    // Every query the export makes, by table, answered empty: what is asked for, and keyed to whom, is the assertion.
    const recording = () => {
        const calls: { table: string; where: unknown; select: Select | undefined }[] = [];
        const delegate = (table: string) =>
            new Proxy(
                {},
                {
                    get: (_delegate, method: string) => async (args: { where?: unknown; select?: Select }) => {
                        calls.push({ table, where: args.where, select: args.select });
                        return method === `findUnique` ? null : [];
                    },
                },
            );
        return { calls, prisma: stand<PrismaClient>(new Proxy({}, { get: (_prisma, table: string) => delegate(table) })) };
    };
    const selected = (select: Select | undefined): string[] =>
        Object.entries(select ?? {}).flatMap(([name, value]) => [name, ...(value === true ? [] : selected(value.select))]);

    it(`reads every table by the caller's id or their address as stored, lowercased`, async () => {
        const { calls, prisma } = recording();
        const context = stand<OrpcContext>({ prisma, user: { id: `user-1`, email: `One@X.test`, name: `One`, image: null, emailVerified: true } });
        await call(meRoutes.export, undefined, { context });
        const keys = [`{"id":"user-1"}`, `{"userId":"user-1"}`, `{"ownerId":"user-1"}`, `{"email":"one@x.test"}`];
        const keyedTo = new Set([...keys, `{"sandbox":{"ownerId":"user-1"}}`, `{"machine":{"sandbox":{"ownerId":"user-1"}}}`]);
        expect(calls.length).toBeGreaterThan(0);
        expect(calls.filter((made) => !keyedTo.has(JSON.stringify(made.where)))).toEqual([]);
    });

    it(`selects no credential: no token, digest, code, payload or secret of any kind`, async () => {
        const { calls, prisma } = recording();
        const context = stand<OrpcContext>({ prisma, user: { id: `user-1`, email: `one@x.test`, name: `One`, image: null, emailVerified: true } });
        await call(meRoutes.export, undefined, { context });
        const columns = new Set(calls.flatMap((made) => selected(made.select)));
        const credentials = [
            `token`,
            `tokenDigest`,
            `setupCode`,
            `fixCode`,
            `setupPayload`,
            `hash`,
            `secretHash`,
            `inviteToken`,
            `accessToken`,
            `refreshToken`,
            `idToken`,
            `password`,
        ];
        expect(credentials.filter((column) => columns.has(column))).toEqual([]);
        // Every query names its columns: a missing select would read the whole row, credentials included.
        expect(calls.filter((made) => made.select === undefined)).toEqual([]);
    });
});
