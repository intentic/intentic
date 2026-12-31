import { createHmac, timingSafeEqual } from "node:crypto";
import {
    HOST_REPORT_KEY_LABEL,
    type HostReport,
    type HostReportInput,
    HostReportSchema,
    SLEEP_CHECK_FRESH_MS,
    type SandboxSleep,
} from "@intentic/api-contract";
import type { Prisma, PrismaClient } from "@intentic/prisma";
import { Hono } from "hono";
import type { Logger } from "pino";
import { z } from "zod";
import type { Config } from "../config.js";
import { decryptSecret } from "../crypto.js";
import { type IngressHandler, ingressServer } from "../ingress.js";
import { bearerOf } from "../tokens/api-tokens.js";
import { mintSetupCode } from "./mint-sandbox.js";
import type { WakeSignals } from "./local-wake/wake-signals.js";

/* WHAT THE MACHINE A SANDBOX RUNS ON FOUND, for the moments the browser cannot ask the sandbox itself. `ic sandbox fix`
 * diagnoses the machine and posts what it found here; the editor reads the latest off the owner's sandbox summary. The
 * platform never calls the machine. Two ways a run authenticates:
 *
 * - The report key, lowercase hex HMAC-SHA256 over HOST_REPORT_KEY_LABEL keyed with the connect token. `ic` derives it
 *   from the container's env, so the machine agent's own runs report with no code; the platform derives it from the
 *   token it keeps encrypted. It grants this one write and nothing else.
 * - A fix code the owner mints in the browser for the command the recovery panel hands out, redeemed at /claim for the
 *   sandbox's tunnel id and its report key. Only for a sandbox on a machine of the owner's own: a hosted one has
 *   hostedStatus. */

// As long as a setup code lives, for the same reason: long enough to re-run a pasted command, short enough to go stale.
const FIX_CODE_TTL_MS = 30 * 60 * 1000;

// The shortest gap between two stored reports of one stage and outcome. `ic` posts on every check it finishes; the
// editor needs the stage moving and the verdict, not every tick of it.
export const HOST_REPORT_INTERVAL_MS = 2000;

export const hostReportKey = (connectToken: string): string => createHmac(`sha256`, connectToken).update(HOST_REPORT_KEY_LABEL).digest(`hex`);

// Undefined where the stored token cannot be decrypted (SECRETS_KEY missing or rotated): no key can be checked then.
const reportKeyOf = (config: Config, encryptedToken: string): string | undefined => {
    try {
        return hostReportKey(decryptSecret(config, encryptedToken));
    } catch (error) {
        console.warn("Could not derive the sandbox report key", error);
        return undefined;
    }
};

// timingSafeEqual throws on unequal lengths, and the expected key's length (64) is no secret.
const keysMatch = (presented: string, expected: string): boolean => {
    const given = Buffer.from(presented, `utf8`);
    const wanted = Buffer.from(expected, `utf8`);
    return given.length === wanted.length && timingSafeEqual(given, wanted);
};

// Whether `presented` is the report key of the sandbox whose encrypted connect token this is, for the other asks a computer
// makes under it (silence/, second/).
export const provesReportKey = (config: Config, encryptedToken: string, presented: string | undefined): boolean => {
    const expected = presented === undefined ? undefined : reportKeyOf(config, encryptedToken);
    return presented !== undefined && expected !== undefined && keysMatch(presented, expected);
};

/* ONE SLOT PER REPORTER (2026-10-05). A Windows PC with WSL runs a machine agent on each side, and both report on the
 * sandboxes they can see, so one slot meant each report overwrote the other's, and the throttle below, comparing a
 * report with whichever one was stored, skipped one side's word as a repeat of the other's. The column now holds the
 * newest report of each reporter (`reporterOf`: the machine, its OS and the environment on it), at most HOST_REPORTERS
 * of them, as `{ reporters: { <reporter>: report } }`; a row written before holds one bare report, read as a single
 * reporter. The summary still says the newest (`hostReport`) and adds them all (`hostReporters`). A read-modify-write
 * without a lock, like the rest of this route's writes: two reporters posting in the same instant can lose one report,
 * which that reporter's next post puts back. */
const HOST_REPORTERS = 3;

const ReportersSchema = z.object({ reporters: z.record(z.string(), z.unknown()) });

// Who sent a report: the machine (case aside, since Windows spells its name in capitals and WSL does not), its OS, and
// the environment on it (a WSL distro's name).
export const reporterOf = (report: Pick<HostReportInput, `machine` | `os` | `env`>): string =>
    `${report.machine.toLowerCase()}|${report.os}|${report.env ?? ``}`;

// Every report the column holds, newest first; none for a row with none or one that no longer parses.
export const hostReportsOf = (stored: unknown): HostReport[] => {
    const single = HostReportSchema.safeParse(stored);
    if (single.success) {
        return [single.data];
    }
    const held = ReportersSchema.safeParse(stored);
    if (!held.success) {
        return [];
    }
    return Object.values(held.data.reporters)
        .flatMap((value) => {
            const parsed = HostReportSchema.safeParse(value);
            return parsed.success ? [parsed.data] : [];
        })
        .toSorted((left, right) => Date.parse(right.at) - Date.parse(left.at));
};

// The column once `report` lands: its reporter's slot replaced, and the newest HOST_REPORTERS reporters kept.
export const withHostReport = (stored: unknown, report: HostReport): Prisma.InputJsonValue => {
    const others = hostReportsOf(stored).filter((held) => reporterOf(held) !== reporterOf(report));
    return { reporters: Object.fromEntries([report, ...others].slice(0, HOST_REPORTERS).map((kept) => [reporterOf(kept), kept])) };
};

/* Whether `next` is skipped rather than stored: the same reporter's stored one is under HOST_REPORT_INTERVAL_MS old and
 * says the same stage and outcome. A change of either always lands, so `done` is never lost to the throttle. A stored
 * `at` from the future (another replica's clock) does not hold writes back. */
export const skipsWrite = (held: HostReport | null, next: HostReportInput, nowMs: number): boolean => {
    // Falling asleep or waking is a change too: a sleep reported a second after a healthy fix must land, and so must a
    // wake's `fixing` a second after a repair's, or the page goes on calling the wake a repair.
    const changed = (key: `asleep` | `waking`): boolean => (held?.[key] === true) !== (next[key] === true);
    if (held === null || held.stage !== next.stage || held.outcome !== next.outcome || changed(`asleep`) || changed(`waking`)) {
        return false;
    }
    const age = nowMs - Date.parse(held.at);
    return age >= 0 && age < HOST_REPORT_INTERVAL_MS;
};

/* WAKING A SANDBOX ASLEEP ON ITS OWN MACHINE (2026-10-10). The platform never calls a machine, so a wake is a request
 * left here (sandbox.wake stamps `wakeRequestedAt`) and collected by the machine's own keeper, which asks every few
 * seconds while any sandbox of its sleeps (`ic sandbox wakes`). A request older than this is dropped unanswered: the
 * browser that made it has given up or asked again since, and a sandbox started long after nobody waits for it is the
 * sleep undone for nothing. */
export const WAKE_REQUEST_TTL_MS = 10 * 60 * 1000;

/* A HELD ASK (2026-10-19). A machine asked every 15 seconds while anything of its slept, so every wake waited for the
 * next ask before anything started, 7.5 seconds on average and up to 15: the largest part of waking a sandbox on its
 * owner's computer that bought nothing. An ask naming `waitMs` is now held, up to WAKE_HOLD_MAX_MS, and answered as soon
 * as `sandbox.wake` stamps a request for one of its sandboxes: that route says so through the wake signals
 * (local-wake/wake-signals.ts), to this replica directly and to the others through Postgres, since the browser's wake and the
 * machine's ask may reach different replicas. A signal only says "look now". A held ask also looks again every
 * WAKE_RECHECK_MS by itself, so a lost notification or a listener that is down costs at most that. A held machine costs
 * three reads a hold (at 0, 10 and 20 seconds of 25), one read every eight seconds against the one every 15 its asks
 * cost, and only the first decrypts its tokens. Rejected: looking every second while held (a
 * thousand held machines would be a thousand reads a second, for wakes that come a few times a day), and signals in
 * each process only (a wake on another replica would wait for the re-check as often as not). */
const WAKE_HOLD_MAX_MS = 25_000;
const WAKE_RECHECK_MS = 10_000;
// Bun closes a request that has sent nothing for its idle timeout (10 s by default), which a hold outlasts; a held ask
// lifts it for itself to the hold plus this, the reads before and after the hold with room to spare.
const WAKE_HOLD_IDLE_MARGIN_S = 10;

// Whether a stored request is still one to hand out. Pure.
export const wakeIsLive = (requestedAt: Date | null, nowMs: number): boolean =>
    requestedAt !== null && nowMs - requestedAt.getTime() <= WAKE_REQUEST_TTL_MS && requestedAt.getTime() - nowMs <= WAKE_REQUEST_TTL_MS;

/* ASLEEP, AND WHETHER ITS MACHINE CAN WAKE IT (2026-10-29). A sleeping sandbox and a broken one both leave the browser
 * unanswered, and only the owner's row carried the report that told them apart, so every view of the account's other
 * sandboxes said "not answering" about a sandbox that had only gone to sleep. Two things here prove a sleep: the
 * machine's report that it put the sandbox to sleep (`asleep`), and its keeper asking for wakes on it, which it does
 * only for sandboxes its records say sleep. The second is stamped on the row (`sleepCheckedAt`, at most once a
 * SLEEP_STAMP_EVERY_MS) and is also the sleep itself when the report never landed: a stamp newer than the newest report
 * says it still sleeps. Either is undone by the sandbox announcing after it, which only a running daemon does. Each
 * stamp proves the machine was up then; none within SLEEP_CHECK_FRESH_MS is a machine that is off or cannot reach us,
 * and a wake asked for now waits for it. */
const SLEEP_STAMP_EVERY_MS = 60_000;

export interface SleepEvidence {
    // Newest first, as hostReportsOf reads them.
    readonly reports: readonly HostReport[];
    readonly sleepCheckedAt: Date | null;
    readonly lastSeenAt: Date | null;
}

// Null for a sandbox nothing says sleeps, or one that announced since. Pure.
export const sleepOf = ({ reports, sleepCheckedAt, lastSeenAt }: SleepEvidence, nowMs: number): SandboxSleep | null => {
    const newest = reports[0];
    const reportAt = newest === undefined ? Number.NEGATIVE_INFINITY : Date.parse(newest.at);
    const checkedAt = sleepCheckedAt?.getTime() ?? Number.NEGATIVE_INFINITY;
    const reportSleeps = newest?.asleep === true;
    // A stamp older than an awake report belongs to a sleep that report ended.
    if (!reportSleeps && checkedAt <= reportAt) {
        return null;
    }
    const heardAt = reportSleeps ? Math.max(reportAt, checkedAt) : checkedAt;
    if (!Number.isFinite(heardAt) || (lastSeenAt !== null && lastSeenAt.getTime() > heardAt)) {
        return null;
    }
    return { heardAt: new Date(heardAt).toISOString(), wakeable: nowMs - heardAt <= SLEEP_CHECK_FRESH_MS };
};

// Stamps `sleepCheckedAt` on the sleepers an ask proved it keeps whose stamp is older than SLEEP_STAMP_EVERY_MS: one
// write a minute per machine at most, however often it asks. Best effort: the ask is the machine's way to its wakes, and
// a stamp that failed is the next ask's to make.
const stampCheckIns = async (prisma: PrismaClient, rows: readonly { readonly id: string; readonly sleepCheckedAt: Date | null }[], nowMs: number): Promise<void> => {
    const due = rows.filter((row) => (row.sleepCheckedAt?.getTime() ?? 0) < nowMs - SLEEP_STAMP_EVERY_MS);
    if (due.length > 0) {
        await prisma.sandbox.updateMany({ where: { id: { in: due.map((row) => row.id) } }, data: { sleepCheckedAt: new Date(nowMs) } });
    }
};

// A fresh code, replacing whatever the row held. The setup code's generator: the same kind of code, pasted the same way.
export const mintFixCode = async (prisma: PrismaClient, sandboxId: string): Promise<{ code: string; expiresAt: string }> => {
    const code = mintSetupCode();
    const expiresAt = new Date(Date.now() + FIX_CODE_TTL_MS);
    await prisma.sandbox.update({ where: { id: sandboxId }, data: { fixCode: code, fixCodeExpiresAt: expiresAt } });
    return { code, expiresAt: expiresAt.toISOString() };
};

export interface HostReportDeps {
    readonly config: Config;
    readonly prisma: PrismaClient;
    // What `sandbox.wake` says a request through, which a held wakes ask waits on.
    readonly wakeSignals: WakeSignals;
}

// Bun's server as Hono hands it to a handler (app.ts's AppEnv): only its per-request idle timeout is used, and it is
// absent where the app is not served by Bun (the suites' app.request).
type HostReportEnv = {
    Bindings: { readonly timeout?: (request: Request, seconds: number) => void } | undefined;
    Variables: { logger: Logger };
};

// A sleeping sandbox's request as the wakes route reads it: the stamp it clears is the one it read.
interface WakeRow {
    readonly id: string;
    readonly tunnelId: string;
    readonly wakeRequestedAt: Date | null;
}

// Hands out the live requests among `rows`, each cleared pinned to the stamp read, so a request made since survives for
// the next ask; a stale one is cleared unanswered. Nothing for an asker that has gone: a request handed to nobody would
// be cleared and lost, where left alone it is the next ask's.
const claimWakes = async (prisma: PrismaClient, rows: readonly WakeRow[], gone: AbortSignal): Promise<string[]> => {
    const now = Date.now();
    const wake: string[] = [];
    for (const row of rows) {
        if (gone.aborted) {
            return [];
        }
        if (row.wakeRequestedAt === null) {
            continue;
        }
        // a machine's few sleepers, each its own conditional clear
        const cleared = await prisma.sandbox.updateMany({ where: { id: row.id, wakeRequestedAt: row.wakeRequestedAt }, data: { wakeRequestedAt: null } });
        if (wakeIsLive(row.wakeRequestedAt, now) && cleared.count > 0) {
            wake.push(row.tunnelId);
        }
    }
    return wake;
};

/* `POST /host-report/wakes`: which of a machine's sleeping sandboxes somebody wants back. Every ask is checked against
 * its own sandbox's key, once, and one that fails is left out of the answer as one nobody asked for, so the answer says
 * nothing about a sandbox the caller cannot prove it keeps; an ask none of whose keys match is answered at once, never
 * held. A request is handed out once (claimWakes). An ask naming `waitMs` is held while nothing is asked for (A HELD
 * ASK, above), and its answer says `held`. */
const hostWakes =
    ({ config, prisma, wakeSignals }: HostReportDeps): IngressHandler<HostReportEnv, `hostWakes`> =>
    async (c, kit) => {
        const body = await kit.body();
        if (body === undefined) {
            return kit.refuse(400, `malformed wake ask`);
        }
        const hold = Math.min(body.waitMs ?? 0, WAKE_HOLD_MAX_MS);
        const deadline = Date.now() + hold;
        const gone = c.req.raw.signal;
        const keyOf = new Map(body.asks.map((ask) => [ask.sandbox, ask.key]));
        // Each look listens before it reads: a wake stamped after the read has its signal heard, and one stamped before
        // it is in what the read returns. The first look listens on every sandbox asked for, since the keys are checked
        // only once the rows are read; a signal for one whose key fails ends the wait into a look at the others alone.
        const listen = (tunnelIds: readonly string[]) => {
            const pass = new AbortController();
            const left = deadline - Date.now();
            return {
                ended: wakeSignals.wait(tunnelIds, Math.min(WAKE_RECHECK_MS, left), AbortSignal.any([gone, pass.signal])),
                last: left <= WAKE_RECHECK_MS,
                drop: () => pass.abort(),
            };
        };
        let look = hold > 0 ? listen([...keyOf.keys()]) : undefined;
        try {
            const nowMs = Date.now();
            const rows = await prisma.sandbox.findMany({
                where: {
                    tunnelId: { in: [...keyOf.keys()] },
                    // An ask that is not held reads the sandboxes with a request, as it always has, and the ones due a
                    // check-in stamp, so a token is decrypted once a minute per sleeper rather than on every ask; a held
                    // one reads every sleeper it names, whose keys it needs checked to know what it waits on.
                    OR:
                        hold > 0
                            ? undefined
                            : [{ wakeRequestedAt: { not: null } }, { sleepCheckedAt: null }, { sleepCheckedAt: { lt: new Date(nowMs - SLEEP_STAMP_EVERY_MS) } }],
                    hosted: null,
                    removedAt: null,
                },
                select: { id: true, tunnelId: true, token: true, wakeRequestedAt: true, sleepCheckedAt: true },
            });
            const verified = rows.filter((row) => {
                const presented = keyOf.get(row.tunnelId);
                const expected = reportKeyOf(config, row.token);
                return presented !== undefined && expected !== undefined && keysMatch(presented, expected);
            });
            await stampCheckIns(prisma, verified, nowMs).catch((error: Error) =>
                c.get(`logger`).warn({ err: error }, `host wakes: the machine's check-in on its sleepers was not stamped`),
            );
            if (look === undefined || verified.length === 0) {
                return kit.answer({ wake: await claimWakes(prisma, verified, gone) });
            }
            c.env?.timeout?.(c.req.raw, Math.ceil(hold / 1000) + WAKE_HOLD_IDLE_MARGIN_S);
            const ids = verified.map((row) => row.id);
            const tunnelIds = verified.map((row) => row.tunnelId);
            let pending: readonly WakeRow[] = verified;
            for (;;) {
                const wake = await claimWakes(prisma, pending, gone);
                if (wake.length > 0) {
                    return kit.answer({ wake, held: true });
                }
                const ended = await look.ended;
                // At the deadline the answer is nothing, without a last read: the machine's next ask reads at once.
                if (ended === `abort` || (ended === `timeout` && look.last)) {
                    return kit.answer({ wake: [], held: true });
                }
                look = listen(tunnelIds);
                pending = await prisma.sandbox.findMany({
                    where: { id: { in: ids }, wakeRequestedAt: { not: null }, hosted: null, removedAt: null },
                    select: { id: true, tunnelId: true, wakeRequestedAt: true },
                });
            }
        } finally {
            look?.drop();
        }
    };

/* `POST /host-report/claim` and `POST /host-report`, mounted by app.ts beside the other routes machines call. Neither
 * has a limit of its own, nor has the setup claim: a caller's pace over the whole app (http/client-pace.ts) is slow
 * against a fix code's 65 bits, the setup code's, in the half hour it lives. */
export const hostReportHttpRoutes = ({ config, prisma, wakeSignals }: HostReportDeps) => {
    const app = new Hono<HostReportEnv>();
    const ingress = ingressServer(app, `/host-report`);

    // A live fix code buys its sandbox's tunnel id and report key. Re-claimable until it expires, since the owner may
    // run the command again; 404 for unknown, expired, removed and hosted alike.
    ingress(`hostReportClaim`, async (c, kit) => {
        const body = await kit.body();
        if (body === undefined) {
            return kit.refuse(400, `missing code`);
        }
        const sandbox = await prisma.sandbox.findUnique({
            where: { fixCode: body.code },
            select: { id: true, tunnelId: true, token: true, fixCodeExpiresAt: true, removedAt: true, hosted: { select: { id: true } } },
        });
        const live = sandbox !== null && sandbox.fixCodeExpiresAt !== null && sandbox.fixCodeExpiresAt > new Date();
        if (!live || sandbox.removedAt !== null || sandbox.hosted !== null) {
            return kit.refuse(404, `fix code invalid or expired`);
        }
        const key = reportKeyOf(config, sandbox.token);
        if (key === undefined) {
            c.get(`logger`).error({ sandboxId: sandbox.id }, `host report claim: the sandbox's connect token could not be decrypted`);
            return kit.refuse(500, `this sandbox's report key cannot be derived`);
        }
        return kit.answer({ sandbox: sandbox.tunnelId, key });
    });

    // The report itself, under the report key. 401 alike for an unknown sandbox and a wrong key (existence is public
    // anyway, at /api/reachability); 204 for a report stored and for one the throttle skipped, so `ic` never retries.
    ingress(`hostReport`, async (c, kit) => {
        const presented = bearerOf(c.req.header(`authorization`));
        if (presented === ``) {
            return kit.refuse(401, `missing report key`);
        }
        const body = await kit.body();
        if (body === undefined) {
            return kit.refuse(400, `malformed report`);
        }
        const sandbox = await prisma.sandbox.findUnique({
            where: { tunnelId: body.sandbox },
            select: { id: true, token: true, tokenDigest: true, hostReport: true, hosted: { select: { id: true } } },
        });
        const expected = sandbox === null ? undefined : reportKeyOf(config, sandbox.token);
        if (sandbox === null || expected === undefined || !keysMatch(presented, expected)) {
            return kit.refuse(401, `that report key is not this sandbox's`);
        }
        if (sandbox.hosted !== null) {
            return kit.refuse(404, `a sandbox intentic hosts has no host report`);
        }
        const { report } = body;
        const held = hostReportsOf(sandbox.hostReport).find((stored) => reporterOf(stored) === reporterOf(report)) ?? null;
        if (skipsWrite(held, report, Date.now())) {
            return c.body(null, 204);
        }
        // Pinned to the token the key was checked against, as announce is: a token rotated since the read writes nothing.
        const written = await prisma.sandbox.updateMany({
            where: { id: sandbox.id, tokenDigest: sandbox.tokenDigest },
            data: { hostReport: withHostReport(sandbox.hostReport, { ...report, at: new Date().toISOString() }) },
        });
        return written.count === 0 ? kit.refuse(401, `that report key is not this sandbox's`) : c.body(null, 204);
    });

    // Which of a machine's sleeping sandboxes somebody wants back (hostWakes, above the routes).
    ingress(`hostWakes`, hostWakes({ config, prisma, wakeSignals }));

    return app;
};
