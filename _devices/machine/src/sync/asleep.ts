import type { Log } from "@intentic/local-agent";
import { asleepUnder, type Sleepers, sleepersHere } from "../device/sandbox-rounds/sleep.js";
import type { Pairing } from "./config.js";
import { localSlugsOf } from "./gone-watch.js";

/* FILE SYNC OF A SANDBOX ASLEEP ON THIS COMPUTER ASKS IT NOTHING UNTIL IT WAKES (2026-12-04). A sleeping sandbox holds
   no tunnel, so everything the watcher sends it meets the edge's 502. On an Ubuntu laptop whose only sandbox the keeper
   had put to sleep at 06:02, by 10:25 the watcher had posted 884 reports to it (one every 15 s, each answered 502 and
   said every ten minutes), read its ports every five minutes ("reconcile skipped … (502)"), followed its changes every
   30 s, and dialled it for every reconnect Mutagen made through the transport. The keeper knows which of this side's
   sandboxes sleep (sleep.ts `sleepersHere`), so a pass now leaves such a pairing out of everything that reaches the
   sandbox: its address, its transport (the listener closes, so Mutagen's redials stop on this computer), its change
   follow, its ports read and its report. The outage clock still runs on it (mirror.ts), so its ports still come off
   localhost after ten minutes and its file sync still holds still after an hour, as for any sandbox that does not
   answer. Its sleep and its waking are each said once; the pass after it wakes asks at once, not on the failing
   pairing's five-minute ladder. */

// The sandboxes, by id, that this pass leaves be: those the keeper knows are asleep, under any slug ic may list them by.
export const asleepSandboxes = (pairings: readonly Pairing[], sleepers: Sleepers = sleepersHere): ReadonlySet<string> =>
    new Set(pairings.filter((pairing) => asleepUnder(localSlugsOf(pairing), sleepers)).map((pairing) => pairing.sandboxId));

// What moved since the last pass, said once each: the sandboxes that fell asleep, and the ones still paired that woke.
// `known` is the watcher's own record, brought up to date here. Answers the ones that woke, whose pass is owed at once.
export const noteSleeps = (known: Set<string>, asleep: ReadonlySet<string>, pairings: readonly Pairing[], say: Log): readonly string[] => {
    const paired = new Set(pairings.map((pairing) => pairing.sandboxId));
    const woke = [...known].filter((sandboxId) => !asleep.has(sandboxId) && paired.has(sandboxId));
    for (const sandboxId of asleep) {
        if (!known.has(sandboxId)) {
            say(`  ${sandboxId}: its sandbox is asleep on this computer, so file sync and port mirroring ask it nothing until it wakes.`);
        }
    }
    for (const sandboxId of woke) {
        say(`  ${sandboxId}: its sandbox is awake again, so file sync and port mirroring ask it again now.`);
    }
    known.clear();
    for (const sandboxId of asleep) {
        known.add(sandboxId);
    }
    return woke;
};
