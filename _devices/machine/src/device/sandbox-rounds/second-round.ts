import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import type { Log } from "@intentic/local-agent";
import { z } from "zod";
import { type IcRun, lastLine, type Rounds, sayOnce, startRounds } from "./ic-rounds.js";
import { icHome } from "./swap-records.js";
import { runIc } from "../tools/ic-run.js";
import { jsonLines } from "../tools/json-lines.js";
import { holdIcFlow } from "../tools/sandboxes.js";

// The sandboxes this computer was named to take over (ic's sandbox/second.blood). While there is one, `ic sandbox second
// ask` every half minute tells the platform this computer is there and hears whether the owner pressed; on a press this
// agent runs `ic sandbox take-over`, which asks once more and restores the newest backup. The one place it is started
// from, and never without that press. A computer named for nothing reads one folder and starts no ic.

const ASK_MS = 30_000;
// A restore over a slow line takes hours; one past this is not ending.
const TAKE_OVER_MAX_MS = 24 * 60 * 60_000;
const ASK_MAX_MS = 5 * 60_000;

const ASK_ARGS = ["sandbox", "second", "ask", "--json"];
const takeOverArgs = (slug: string): string[] => ["sandbox", "take-over", slug, "--yes", "--json"];

const HeardSchema = z.object({ slug: z.string(), take: z.literal(true).optional(), forgotten: z.literal(true).optional() });

/** Whether this environment's ic keeps a record of a sandbox it would take over. */
export const namedForAny = async (home: string = icHome()): Promise<boolean> => {
    // No such folder is what every computer that was never named has.
    const names = await readdir(join(home, "second")).catch((): string[] => []);
    return names.some((name) => name.endsWith(".json"));
};

export interface SecondSeams {
    readonly named: () => Promise<boolean>;
    readonly run: (args: readonly string[], deadlineMs: number) => Promise<IcRun>;
}

const REAL: SecondSeams = {
    named: namedForAny,
    // A throw is a machine without ic, said as any other failure.
    run: async (args, deadlineMs) =>
        await runIc(args, () => undefined, {}, { deadlineMs }).catch((error: unknown): IcRun => ({ code: 1, output: errorMessage(error) })),
};

export interface SecondRound {
    readonly round: () => Promise<void>;
    /** The takeovers under way, settled when each has ended. */
    readonly taking: ReadonlyMap<string, Promise<void>>;
}

export const secondRound = (log: Log, seams: SecondSeams = REAL): SecondRound => {
    const taking = new Map<string, Promise<void>>();
    const said = new Map<string, string>();
    const takeOver = async (slug: string): Promise<void> => {
        log(`taking over ${slug}: its owner asked for it, and its newest backup is restored here`);
        // It makes a container and starts it: this agent never restarts under it.
        const release = holdIcFlow(slug, { moves: true });
        try {
            const run = await seams.run(takeOverArgs(slug), TAKE_OVER_MAX_MS);
            log(run.code === 0 ? `took over ${slug}: it runs on this computer now` : `did not take over ${slug}: ${lastLine(run.output) ?? "no output"}`);
        } finally {
            release();
            taking.delete(slug);
        }
    };
    const round = async (): Promise<void> => {
        if (!(await seams.named())) {
            return;
        }
        const run = await seams.run(ASK_ARGS, ASK_MAX_MS);
        if (run.code !== 0) {
            sayOnce(said, "ask", `could not ask whether to take a sandbox over: ${lastLine(run.output) ?? "no output"}`, log);
            return;
        }
        said.delete("ask");
        for (const { slug, take, forgotten } of jsonLines(run.output, HeardSchema)) {
            if (forgotten === true) {
                log(`this computer is no longer the one that would take over ${slug}`);
            }
            if (take === true && !taking.has(slug)) {
                // Not waited for: the rounds go on saying that this computer is there and busy with it.
                taking.set(slug, takeOver(slug));
            }
        }
    };
    return { round, taking };
};

export const startSecondRound = (log: Log): Rounds => {
    const { round } = secondRound(log);
    return startRounds("second computer", log, ASK_MS, () => ASK_MS, round);
};
