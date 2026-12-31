import { z } from "zod";
import type { Answered } from "./fetch.js";

/* A CHECK, as a repository declares it in `.intentic/operations.json`: an address, and what its answer has to say. Declared
   beside the thing it watches, so a change to one is reviewed with the other, and read at HEAD, so an edit in progress
   changes nothing. */

export const CHECKS_FILE = `.intentic/operations.json`;

const UNITS: ReadonlyMap<string, number> = new Map([
    [`s`, 1000],
    [`m`, 60_000],
    [`h`, 60 * 60_000],
    [`d`, 24 * 60 * 60_000],
]);
const DurationSchema = z
    .string()
    .regex(/^\d{1,4}[smhd]$/, `a length of time: a number and s, m, h or d, as in "15m"`)
    .transform((text) => Number(text.slice(0, -1)) * (UNITS.get(text.slice(-1)) ?? 0));

const at = z.string().min(1).describe(`Where in the answer's JSON, as a dotted path: "components.0.state".`);
const AssertionSchema = z.union([
    z.strictObject({ at, is: z.union([z.string(), z.number(), z.boolean()]) }),
    // A time no older than this.
    z.strictObject({ at, within: DurationSchema }),
    // A time no older than the newest commit to `paths` that has had `within` to be built.
    z.strictObject({ at, afterCommit: z.strictObject({ repo: z.string().optional(), paths: z.array(z.string().min(1)).min(1), within: DurationSchema }) }),
]);
export type Assertion = z.infer<typeof AssertionSchema>;

const CheckSchema = z.strictObject({
    name: z.string().min(1).max(80),
    url: z.url({ protocol: /^https?$/ }),
    // An agent starts by itself on `danger` alone, and `info` can wait: it is listed, and counted by nobody.
    severity: z.enum([`danger`, `warning`, `info`]).default(`danger`),
    every: DurationSchema.default(60_000),
    // How long it stays wrong before anyone is told, and right again before it is closed.
    for: DurationSchema.default(5 * 60_000),
    status: z.number().int().optional(),
    expect: z.array(AssertionSchema).max(20).default([]),
    // What whoever looks into it should know: where it runs, where to read more.
    hint: z.string().max(2000).optional(),
});
export type Check = z.infer<typeof CheckSchema>;

export const ChecksFileSchema = z
    .strictObject({ $schema: z.string().optional(), checks: z.array(CheckSchema).max(50) })
    .refine(({ checks }) => new Set(checks.map((check) => check.name)).size === checks.length, `two checks share a name`);

type Json = ReturnType<typeof JSON.parse>;
const ListSchema = z.array(z.unknown());
const KeyedSchema = z.record(z.string(), z.unknown());
const valueAt = (body: Json, path: string): Json =>
    path.split(`.`).reduce<Json>((value, key) => {
        const list = ListSchema.safeParse(value);
        return list.success ? list.data[Number(key)] : KeyedSchema.safeParse(value).data?.[key];
    }, body);

const SECONDS_BELOW = 100_000_000_000;
// A time as services write one: ISO, or a number of seconds or milliseconds, in digits or a string of them.
const EpochSchema = z.union([z.number(), z.string().regex(/^\d{9,}$/).transform(Number)]).transform((epoch) => (epoch < SECONDS_BELOW ? epoch * 1000 : epoch));
const TimeSchema = z.union([EpochSchema, z.string().transform((text) => Date.parse(text)).refine((time) => !Number.isNaN(time))]);
export const timeOf = (value: Json): number | undefined => TimeSchema.safeParse(value).data;

const shown = (value: Json): string => (value === undefined ? `nothing` : JSON.stringify(value).slice(0, 200));
const spelled = (ms: number): string => new Date(ms).toISOString();

/** When the newest commit to `paths` older than `before` was made; undefined when there is none. */
export type LastCommit = (repo: string | undefined, paths: readonly string[], before: number) => Promise<number | undefined>;

const faultIn = async (body: Json, assertion: Assertion, now: number, lastCommit: LastCommit): Promise<string | undefined> => {
    const value = valueAt(body, assertion.at);
    if (`is` in assertion) {
        return value === assertion.is ? undefined : `${assertion.at} is ${shown(value)}, not ${shown(assertion.is)}`;
    }
    const time = timeOf(value);
    if (time === undefined) {
        return `${assertion.at} is ${shown(value)}, not a time`;
    }
    if (`within` in assertion) {
        return now - time <= assertion.within ? undefined : `${assertion.at} is ${spelled(time)}, too long ago`;
    }
    const { repo, paths, within } = assertion.afterCommit;
    const commit = await lastCommit(repo, paths, now - within);
    return commit === undefined || time >= commit ? undefined : `${assertion.at} is ${spelled(time)}, older than the commit of ${spelled(commit)}`;
};

/** What is wrong with an answer, one line each; empty when the check holds. */
export const faultsOf = async (check: Check, answer: Answered, now: number, lastCommit: LastCommit): Promise<readonly string[]> => {
    const right = check.status === undefined ? answer.status >= 200 && answer.status < 300 : answer.status === check.status;
    if (!right) {
        return [`Answered HTTP ${answer.status}`];
    }
    if (check.expect.length === 0) {
        return [];
    }
    if (answer.json === undefined) {
        return [`Answered something other than JSON`];
    }
    const faults = await Promise.all(check.expect.map((assertion) => faultIn(answer.json, assertion, now, lastCommit)));
    return faults.filter((fault) => fault !== undefined);
};
