import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { type AnnounceBody, type IngressOutput, SECOND_CONFIRMED_MS } from "@intentic/api-contract/ingress";
import { sleep } from "@intentic/base/async";
import { writeFileAtomic } from "@intentic/base/fs";
import type { Logger } from "pino";
import { z } from "zod";
import type { Config } from "../../env.config.js";
import { opt } from "../../opt.js";
import { readJsonMarker } from "../../store/plain-files/json-marker.js";
import { callIngress, type IngressAnswer } from "../platform-client.js";
import { clearStandby, holdStandby, readTakeover, type StandbyRecord, standbyNotice, waitingNotice, writeStandby } from "./standby.js";

/* A COPY THAT ANOTHER COMPUTER MAY HAVE TAKEN OVER (2026-12-31). While a second computer is named for this sandbox
 * (api-contract second-schemas.ts), `/history/.ic/second.json` says so and when the platform last took this copy for the
 * one that runs it. A boot that finds it asks the platform before anything starts work: told that another copy is
 * active, this one is on standby (standby.ts); told anything else, it starts as ever. With no answer to be had it
 * waits, unless the platform's last word is younger than the lease, within which nothing can have taken over. A sandbox
 * with no second computer never reads the platform's word before it starts. */

const SECOND_FILE = ".ic/second.json";
const SecondRecordSchema = z.object({ v: z.literal(1), host: z.string(), namedAt: z.number(), confirmedAt: z.number().optional() });
export type SecondRecord = z.infer<typeof SecondRecordSchema>;

// Naming takes effect at the platform with the second computer's first ask; until then its silence takes nothing back.
const NAMED_SETTLES_MS = 60 * 60_000;
// A boot asks once for this long; a copy that waits asks again at this pace, slowly growing.
const BOOT_ASK_MS = 10_000;
const FIRST_GAP_MS = 5_000;
const LAST_GAP_MS = 60_000;

export const readSecond = async (historyRoot: string): Promise<SecondRecord | undefined> =>
    historyRoot === "" ? undefined : await readJsonMarker(join(historyRoot, SECOND_FILE), SecondRecordSchema);

export const writeSecond = async (historyRoot: string, record: SecondRecord): Promise<void> => {
    await mkdir(join(historyRoot, ".ic"), { recursive: true });
    await writeFileAtomic(join(historyRoot, SECOND_FILE), `${JSON.stringify(record)}\n`, 0o644);
};

export const removeSecond = async (historyRoot: string): Promise<void> => {
    await rm(join(historyRoot, SECOND_FILE), { force: true });
};

type Accepted = IngressOutput<"announce">;

/** What the record becomes with an accepted announce that was sent at `askedAt`; undefined for none. Pure. */
export const secondAfter = (held: SecondRecord | undefined, accepted: Pick<Accepted, "active" | "second">, askedAt: number): SecondRecord | undefined => {
    const said = accepted.second;
    const confirmed = accepted.active === false ? {} : { confirmedAt: askedAt };
    if (said?.host !== undefined) {
        return { v: 1, namedAt: askedAt, ...held, host: said.host, ...confirmed };
    }
    if (held === undefined) {
        return undefined;
    }
    const over = said !== undefined && ((said.droppedAt ?? 0) >= held.namedAt || askedAt - held.namedAt > NAMED_SETTLES_MS);
    return over ? undefined : { ...held, ...confirmed };
};

/** Keeps the record in step with an accepted announce; whether one is named from here on. */
export const followSecond = async (historyRoot: string, accepted: Pick<Accepted, "active" | "second">, askedAt: number): Promise<boolean> => {
    const held = await readSecond(historyRoot);
    const next = secondAfter(held, accepted, askedAt);
    if (next !== undefined) {
        await writeSecond(historyRoot, next);
    } else if (held !== undefined) {
        await removeSecond(historyRoot);
    }
    return next !== undefined;
};

// Whether the platform's last word still rules a takeover out. One from the future is a clock that was set back.
const isConfirmed = ({ confirmedAt }: SecondRecord, now: number): boolean => confirmedAt !== undefined && confirmedAt <= now && now - confirmedAt < SECOND_CONFIRMED_MS;

type Word = "run" | StandbyRecord;

// What the platform says of this copy: any answer but `active: false` lets it run, as every announce has it. One that is
// down behind its proxy has said nothing.
const wordOf = ({ status, data }: IngressAnswer<Accepted>, now: number): Word | undefined => {
    if (status >= 500 || status === 429) {
        return undefined;
    }
    return status === 200 && data?.active === false
        ? { v: 1, since: now, ...opt("activeHost", data.activeHost), ...opt("activeEpoch", data.activeEpoch) }
        : "run";
};

export interface SecondBoot {
    readonly historyRoot: string;
    readonly ask: (signal: AbortSignal) => Promise<IngressAnswer<Accepted>>;
    readonly logger: Pick<Logger, "warn" | "info">;
    readonly now?: () => number;
}

const askOnce = async ({ ask, now = Date.now }: SecondBoot, signal: AbortSignal): Promise<Word | undefined> => {
    try {
        return wordOf(await ask(signal), now());
    } catch {
        // no network, or a platform that is down: no word, which its callers wait for
        return undefined;
    }
};

/** The announce as this boot sends it, before the announcer that sends it from then on has started. */
export const bootAsk =
    (config: Config, body: AnnounceBody): SecondBoot["ask"] =>
    (signal) =>
        callIngress(config, { route: "announce", input: body, signal });

/**
 * The standing this boot starts in when a second computer is named and nothing has settled it yet: undefined to run.
 * Asked only by the daemon that owns the container and is not on standby already.
 */
export const secondForBoot = async (boot: SecondBoot): Promise<StandbyRecord | undefined> => {
    const { historyRoot, logger, now = Date.now } = boot;
    const second = await readSecond(historyRoot);
    // A person said that this computer runs it (`ic sandbox claim`, a move here).
    if (second === undefined || (await readTakeover(historyRoot)) !== undefined) {
        return undefined;
    }
    const word = await askOnce(boot, AbortSignal.timeout(BOOT_ASK_MS));
    if (word === "run") {
        return undefined;
    }
    if (word !== undefined) {
        await writeStandby(historyRoot, word);
        holdStandby(word);
        logger.warn({ activeHost: word.activeHost }, `boot: ${standbyNotice(word.activeHost)}; nothing starts work on its own`);
        return word;
    }
    if (isConfirmed(second, now())) {
        logger.warn({ second: second.host }, "boot: the platform did not answer; its last word is recent, so this copy starts");
        return undefined;
    }
    const waiting: StandbyRecord = { v: 1, since: now(), waitingFor: second.host };
    holdStandby(waiting);
    logger.warn({ second: second.host }, `boot: ${waitingNotice(second.host)}`);
    return waiting;
};

/**
 * Asks until there is an answer, then settles it on disk and hands over the reason to restart into it. Ends without one
 * when `signal` does.
 */
export const awaitWord = async (boot: SecondBoot, settled: (reason: string) => void, signal: AbortSignal): Promise<void> => {
    let gap = FIRST_GAP_MS;
    // allow(product-polling): the platform cannot reach a copy that has not started, so the copy asks, more seldom each time
    while (!signal.aborted) {
        await sleep(gap, { signal });
        // A claim made meanwhile is the answer too: the restart sends it with the first announce.
        const claimed = (await readTakeover(boot.historyRoot)) !== undefined;
        const word = claimed ? "run" : signal.aborted ? undefined : await askOnce(boot, AbortSignal.any([signal, AbortSignal.timeout(BOOT_ASK_MS)]));
        if (signal.aborted) {
            return;
        }
        if (word === "run") {
            const held = await readSecond(boot.historyRoot);
            // The word is on disk, so the boot that follows starts on it even when the network is gone again.
            if (held !== undefined) {
                await writeSecond(boot.historyRoot, { ...held, confirmedAt: (boot.now ?? Date.now)() });
            }
            await clearStandby(boot.historyRoot);
            settled("the platform holds this copy to be the one that runs the sandbox: it restarts to take it up");
            return;
        }
        if (word !== undefined) {
            await writeStandby(boot.historyRoot, word);
            settled(`${standbyNotice(word.activeHost)}: this copy restarts on standby`);
            return;
        }
        gap = Math.min(gap * 2, LAST_GAP_MS);
    }
};
