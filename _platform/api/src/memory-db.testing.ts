import { Prisma, type PrismaClient } from "@intentic/prisma";

/* PRISMA OVER ROWS IN MEMORY, for the suites that follow a route through what it leaves in the database: the slice of
 * `where`, `select`, `include` and `data` the platform writes, unique keys that throw as Postgres does, and row and
 * advisory locks held to the end of a transaction. A transaction runs in place: a throw leaves what it wrote. What
 * Postgres itself decides (a query's plan, isolation, a trigger) belongs to the e2e suites. */

type Row = Record<string, unknown>;
type Joined = object | null | undefined;

interface TableSpec<R extends object> {
    // Each unique key's columns.
    readonly uniques?: readonly (readonly (keyof R & string)[])[];
    // What a create leaves out.
    readonly defaults?: () => Partial<R>;
    // The row (or rows) at a relation's other end, for a filter on it and for a select or include of it.
    readonly relations?: Record<string, (row: R) => Joined | readonly object[]>;
    readonly now?: () => Date;
    // Every write stamps `updatedAt`.
    readonly touch?: boolean;
    // What the schema's cascades and triggers do with a deleted row.
    readonly onDelete?: (row: R) => void;
}

const isPlain = (value: unknown): value is Row => value !== null && typeof value === `object` && Object.getPrototypeOf(value) === Object.prototype;

// A value as `<` and `===` compare it: a date by its instant, an absent column as null.
const plain = (value: unknown): string | number | bigint | boolean | null =>
    // SAFETY: the columns the platform compares are strings, numbers, bigints, booleans and dates.
    value instanceof Date ? value.getTime() : ((value ?? null) as string | number | bigint | boolean | null);
const same = (left: unknown, right: unknown): boolean => plain(left) === plain(right);
const order = (left: unknown, right: unknown): number => {
    const [a, b] = [plain(left), plain(right)];
    return a === null || b === null ? Number(b === null) - Number(a === null) : a < b ? -1 : a > b ? 1 : 0;
};
// A comparison with null holds for neither side, as in SQL.
const compares = (holds: (order: number) => boolean) => (value: unknown, operand: unknown) =>
    plain(value) !== null && plain(operand) !== null && holds(order(value, operand));
const oneOf = (value: unknown, operand: unknown) => Array.isArray(operand) && operand.some((candidate) => same(value, candidate));

const OPERATORS: Record<string, (value: unknown, operand: unknown) => boolean> = {
    equals: same,
    in: oneOf,
    notIn: (value, operand) => !oneOf(value, operand),
    not: (value, operand) => !fieldMatches(value, operand),
    lt: compares((at) => at < 0),
    lte: compares((at) => at <= 0),
    gt: compares((at) => at > 0),
    gte: compares((at) => at >= 0),
    has: (value, operand) => Array.isArray(value) && value.includes(operand),
    contains: (value, operand) => String(value ?? ``).includes(String(operand)),
    startsWith: (value, operand) => String(value ?? ``).startsWith(String(operand)),
    // On a relation to many.
    some: (value, operand) => Array.isArray(value) && value.some((row) => fieldMatches(row, operand)),
    none: (value, operand) => Array.isArray(value) && !value.some((row) => fieldMatches(row, operand)),
};

const folded = (value: unknown): unknown => (typeof value === `string` ? value.toLowerCase() : value);

const fieldMatches = (value: unknown, condition: unknown): boolean => {
    if (condition === undefined) {
        return true;
    }
    if (!isPlain(condition)) {
        return same(value, condition);
    }
    if (condition[`mode`] === `insensitive`) {
        const { mode: _mode, ...rest } = condition;
        return fieldMatches(folded(value), Object.fromEntries(Object.entries(rest).map(([key, operand]) => [key, folded(operand)])));
    }
    const operators = Object.entries(condition).filter(([key]) => Object.hasOwn(OPERATORS, key));
    return operators.length > 0
        ? operators.every(([key, operand]) => OPERATORS[key]?.(value, operand) === true)
        : isPlain(value) && matches(value, condition);
};

const partsOf = (condition: unknown): Row[] => [condition].flat().filter(isPlain);

const matches = (row: Row, where: Row | undefined, relations: Record<string, (row: never) => unknown> = {}): boolean =>
    Object.entries(where ?? {}).every(([key, condition]) => {
        if (key === `AND` || key === `NOT`) {
            return partsOf(condition).every((part) => matches(row, part, relations) === (key === `AND`));
        }
        if (key === `OR`) {
            return partsOf(condition).some((part) => matches(row, part, relations));
        }
        const relation = relations[key];
        if (relation !== undefined) {
            return fieldMatches(relation(row as never), condition);
        }
        // A composite key, `userId_network: { userId, network }`.
        return !(key in row) && key.includes(`_`) && isPlain(condition) ? matches(row, condition, relations) : fieldMatches(row[key], condition);
    });

const sorted = <R extends object>(rows: readonly R[], orderBy: unknown): R[] => {
    const keys = partsOf(orderBy).flatMap((by) => Object.entries(by));
    return rows.toSorted((a, b) => {
        for (const [key, direction] of keys) {
            const by = order((a as Row)[key], (b as Row)[key]) * (direction === `desc` ? -1 : 1);
            if (by !== 0) {
                return by;
            }
        }
        return 0;
    });
};

interface Shape {
    readonly where?: Row;
    readonly select?: Row | undefined;
    readonly include?: Row | undefined;
    readonly orderBy?: unknown;
    readonly take?: number | undefined;
}

// A joined row (or rows) as its own part of the select asks for it.
const shaped = (value: unknown, shape: unknown): unknown => {
    if (!isPlain(shape)) {
        return value;
    }
    const { where, select, orderBy, take } = shape as Shape;
    const picked = (row: unknown) =>
        select === undefined || !isPlain(row) ? row : Object.fromEntries(Object.entries(select).map(([key, part]) => [key, shaped(row[key], part)]));
    return Array.isArray(value) ? sorted(value.filter((row) => matches(row, where)), orderBy).slice(0, take).map(picked) : picked(value);
};

// `data` as a write leaves the row: an absent field unchanged, an increment added.
const written = (row: Row, data: Row): void => {
    for (const [key, value] of Object.entries(data)) {
        if (isPlain(value) && (`increment` in value || `decrement` in value)) {
            row[key] = Number(row[key]) + Number(value[`increment`] ?? 0) - Number(value[`decrement`] ?? 0);
        } else if (value !== undefined) {
            row[key] = value === Prisma.DbNull ? null : value;
        }
    }
};

interface Query extends Shape {
    readonly distinct?: readonly string[];
}
interface Grouping {
    readonly by: readonly string[];
    readonly where?: Row;
    readonly orderBy?: { readonly _max?: Row };
    readonly take?: number;
    readonly _max?: Row;
    readonly _sum?: Row;
}

const uniqueViolation = () => new Prisma.PrismaClientKnownRequestError(`Unique constraint failed`, { code: `P2002`, clientVersion: `test` });

// One table over the rows a suite holds, which it seeds and reads directly.
export const memoryTable = <R extends object>(rows: R[], spec: TableSpec<R> = {}) => {
    const now = spec.now ?? (() => new Date());
    const relations = spec.relations ?? {};
    const hits = (where?: Row): R[] => rows.filter((row) => matches(row as Row, where, relations));
    const read = (row: R, { select, include }: Shape): R => {
        const joined = (shape: Row) =>
            Object.fromEntries(
                Object.entries(shape)
                    .filter(([, wanted]) => wanted !== undefined && wanted !== false)
                    .map(([key, wanted]) => [key, relations[key] === undefined ? (row as Row)[key] : shaped(relations[key](row), wanted)]),
            );
        // SAFETY: the columns and relations the caller asked for, as Prisma answers them.
        return (select === undefined ? { ...row, ...joined(include ?? {}) } : joined(select)) as R;
    };
    const first = (args: Query) => {
        const row = sorted(hits(args.where), args.orderBy)[0];
        return row === undefined ? null : read(row, args);
    };
    const found = (where: Row): R => {
        const row = hits(where)[0];
        if (row === undefined) {
            throw new Error(`no row ${JSON.stringify(where)}`);
        }
        return row;
    };
    const insert = (data: Row): R => {
        const row: Row = { ...spec.defaults?.() };
        change(row as R, data);
        rows.push(row as R);
        return row as R;
    };
    const change = (row: R, data: Row): R => {
        const next = { ...row } as Row;
        written(next, spec.touch === true ? { ...data, updatedAt: now() } : data);
        // Checked on a copy, so a refused write leaves the row as it was.
        if (rows.some((held) => held !== row && spec.uniques?.some((columns) => columns.every((column) => plain(next[column]) !== null && same(held[column], next[column]))))) {
            throw uniqueViolation();
        }
        return Object.assign(row, next);
    };
    const totals = (group: readonly R[], columns: Row = {}, total: (values: unknown[]) => unknown) =>
        Object.fromEntries(Object.keys(columns).map((key) => [key, total(group.map((row) => (row as Row)[key]).filter((value) => plain(value) !== null))]));
    const sumOf = (values: unknown[]) =>
        values.length === 0 ? null : values.reduce((sum: never, value) => (sum + (value as never)) as never, (typeof values[0] === `bigint` ? 0n : 0) as never);
    const maxOf = (values: unknown[]) => values.toSorted(order).at(-1) ?? null;
    return {
        findUnique: jest.fn(async (args: Query) => first(args)),
        findFirst: jest.fn(async (args: Query = {}) => first(args)),
        findUniqueOrThrow: jest.fn(async (args: Query & { readonly where: Row }) => read(found(args.where), args)),
        findMany: jest.fn(async (args: Query = {}) => {
            const all = sorted(hits(args.where), args.orderBy);
            const kept = args.distinct === undefined ? all : [...new Map(all.map((row) => [args.distinct?.map((key) => plain((row as Row)[key])).join(`|`), row])).values()];
            return kept.slice(0, args.take).map((row) => read(row, args));
        }),
        count: jest.fn(async (args: Query = {}) => hits(args.where).length),
        create: jest.fn(async (args: Shape & { readonly data: Row }) => read(insert(args.data), args)),
        createMany: jest.fn(async ({ data, skipDuplicates }: { readonly data: readonly Row[]; readonly skipDuplicates?: boolean }) => {
            const before = rows.length;
            for (const one of data) {
                try {
                    insert(one);
                } catch (error) {
                    if (skipDuplicates !== true) {
                        throw error;
                    }
                }
            }
            return { count: rows.length - before };
        }),
        update: jest.fn(async (args: Shape & { readonly where: Row; readonly data: Row }) => read(change(found(args.where), args.data), args)),
        updateMany: jest.fn(async ({ where, data }: { readonly where?: Row; readonly data: Row }) => ({ count: hits(where).map((row) => change(row, data)).length })),
        upsert: jest.fn(async (args: Shape & { readonly where: Row; readonly create: Row; readonly update: Row }) => {
            const row = hits(args.where)[0];
            return read(row === undefined ? insert(args.create) : change(row, args.update), args);
        }),
        delete: jest.fn(async ({ where }: { readonly where: Row }) => drop([found(where)])[0]),
        deleteMany: jest.fn(async ({ where }: { readonly where?: Row } = {}) => ({ count: drop(hits(where)).length })),
        groupBy: jest.fn(async ({ by, where, orderBy, take, _max, _sum }: Grouping) => {
            const groups = Map.groupBy(hits(where), (row) => by.map((key) => plain((row as Row)[key])).join(`|`));
            const { _max: latestFirst = {} } = orderBy ?? {};
            const [column] = Object.keys(latestFirst);
            const answered = [...groups.values()].map((group) => ({ group, max: totals(group, _max, maxOf) }));
            return (column === undefined ? answered : answered.toSorted((a, b) => order(b.max[column], a.max[column]))).slice(0, take).map(({ group, max }) => ({
                ...Object.fromEntries(by.map((key) => [key, (group[0] as Row)[key]])),
                _count: { _all: group.length },
                _max: max,
                _sum: totals(group, _sum, sumOf),
            }));
        }),
        aggregate: jest.fn(async ({ where, _sum }: { readonly where?: Row; readonly _sum?: Row }) => ({ _sum: totals(hits(where), _sum, sumOf) })),
    };
    function drop(doomed: R[]): R[] {
        for (const row of doomed) {
            rows.splice(rows.indexOf(row), 1);
            spec.onDelete?.(row);
        }
        return doomed;
    }
};

/* The client over those tables. A raw statement takes the lock its values name, waits for whoever holds it, and lets it
 * go when its transaction ends; `locked` lists each one's last value (a row's id, an advisory lock's key) in order. */
export const memoryDb = <T extends object>(tables: T) => {
    const locked: string[] = [];
    const held = new Map<string, Promise<void>>();
    const $transaction = jest.fn(async <A>(work: (tx: T) => Promise<A>): Promise<A> => {
        const mine = new Map<string, () => void>();
        const lock = async (_sql: TemplateStringsArray, ...values: unknown[]) => {
            const key = values.map(String).join(`|`);
            locked.push(String(values.at(-1)));
            for (let other = held.get(key); other !== undefined && !mine.has(key); other = held.get(key)) {
                await other;
            }
            if (!mine.has(key)) {
                const { promise, resolve } = Promise.withResolvers<void>();
                held.set(key, promise);
                mine.set(key, resolve);
            }
            return [];
        };
        try {
            return await work({ ...tables, $executeRaw: lock, $queryRaw: lock });
        } finally {
            for (const [key, release] of mine) {
                held.delete(key);
                release();
            }
        }
    });
    const db = { ...tables, $transaction };
    // SAFETY: a table or a method the code under test calls and this lacks fails the test naming the call.
    return { db, prisma: db as unknown as PrismaClient, locked };
};
