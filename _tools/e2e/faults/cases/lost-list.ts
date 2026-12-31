import { faultCase, readyBox, seconds, sleep } from "../case.js";

// WHAT A BUILD BEFORE 2026-12-31 LEFT BEHIND WHEN THE DISK WAS FULL. It took a conversation database it had no room to open
// for a broken one, renamed it `conversations.db.corrupt-<ms>` and went on with an empty one, so every conversation went off
// the list. The next start of a build that knows better has to list them again (_sandbox/sandbox/src/store/conversations-listed-again.ts).

const LOST = "faults-lost-with-the-list-aaaa";
const SINCE = "faults-opened-since-then-aaaa";
const READY_WITHIN_MS = 60_000;

export const lostList = faultCase({
    name: "lost-list",
    breaks: "an older build set the conversation database aside, and the sandbox goes on with an empty one",
    checks: {
        listed: { expect: "the next start lists the lost conversations again, beside those opened since", today: "holds" },
        cleared: { expect: "the file set aside is in the trash, so no later start looks at it", today: "holds" },
    },
    run: async (bench) => {
        const box = await readyBox(bench, "lost-list");
        const { hand } = box;
        // A turn nobody can answer (no provider is connected) still opens its conversation.
        const open = async (conversationId: string): Promise<void> => {
            await hand.json({ method: "POST", path: "/agent", body: { prompt: "hello", conversationId } });
            await sleep(2_000);
        };
        const listed = async (id: string): Promise<boolean> => (await hand.ask({ path: `/agents/${id}` })).status === 200;
        const startedAgain = async (between = ""): Promise<number> => {
            // Held still while its files are moved, since netd starts the next one the moment it is dead.
            const { pid } = await box.daemon();
            const killedAt = await hand.signal(pid, "SIGSTOP");
            if (between !== "") {
                await box.exec(between);
            }
            await hand.signal(pid, "SIGKILL");
            const ready = await hand.ready({ after: killedAt, timeoutMs: READY_WITHIN_MS });
            if (!ready.ready) {
                throw new Error(`the daemon did not come back: ${ready.last}`);
            }
            return ready.at - killedAt;
        };
        await open(LOST);
        if (!(await listed(LOST))) {
            throw new Error("the conversation to lose was never listed");
        }
        // Kept out of sight at first, so that this start is the one that build made: on an empty database.
        const [db, aside, hidden] = ["/history/conversations.db", "/history/conversations.db.corrupt-1790000000000", "/history/of-the-older-build"];
        await startedAgain(`sqlite3 ${db} 'PRAGMA wal_checkpoint(TRUNCATE)' > /dev/null; mv ${db} ${hidden}; rm -f ${db}-wal ${db}-shm`);
        if (await listed(LOST)) {
            throw new Error("the conversation is still listed, so nothing was lost");
        }
        await open(SINCE);
        await box.exec(`mv ${hidden} ${aside}`);
        const ms = await startedAgain();
        const [lost, since] = [await listed(LOST), await listed(SINCE)];
        const left = (await box.exec("ls /history | grep -e corrupt -e damaged || true")).trim();
        return {
            listed: { held: lost && since, saw: `${lost ? "back" : "still gone"} ${seconds(ms)} after the start before was killed; the one opened since is ${since ? "there" : "gone"}` },
            cleared: { held: left === "", saw: left === "" ? "nothing is left beside the database" : `left: ${left}` },
        };
    },
});
