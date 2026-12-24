import { unstubbed } from "@intentic/testing";
import type { BackupProblemKind } from "@intentic/sandbox-contract/schemas/git/backup";
import type { Logger } from "pino";
import { createProblemBook, type MetProblem, type ProblemBook } from "../../../git/remote/backup/backup-problems.js";
import type { RepoFollow } from "../../../git/remote/follow-origin.js";
import { type BackupHandover, createBackupHandover, type FixOpening } from "./backup-handover.js";
import { type HandoverLedger, memoryHandoverLedger } from "./backup-handovers.js";

// A backup problem an agent can settle goes to one, once, while hands-off; the rest wait for a person or the engine.

const logger = unstubbed<Logger>("logger", { info: () => {}, warn: () => {} });

// Long enough for the hand-over's queued decisions and a short recheck to run.
const settle = (ms = 30): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface Opened extends FixOpening {
    readonly end: () => void;
}

interface Rig {
    readonly book: ProblemBook;
    readonly handover: BackupHandover;
    readonly opened: Opened[];
    readonly meet: (problem: MetProblem, repo?: string) => void;
    readonly set: (next: Partial<{ startsUnasked: boolean; resolving: boolean; sending: boolean }>) => void;
}

// One daemon's engine problems and hand-over; a second rig over the same ledger is the daemon after a restart.
const rig = (ledger: HandoverLedger = memoryHandoverLedger()): Rig => {
    const state = { startsUnasked: true, resolving: false, sending: false };
    const book = createProblemBook({ logger, publish: () => {}, now: Date.now });
    const opened: Opened[] = [];
    const handover = createBackupHandover({
        backup: {
            onProblem: book.onProblem,
            onCleared: book.onCleared,
            markFixing: book.markFixing,
            unmarkFixing: book.unmarkFixing,
            markHandedOver: book.markHandedOver,
            problem: (repo) => book.standing(repo)?.problem,
        },
        startsUnasked: async () => state.startsUnasked,
        ledger,
        start: (opening) => {
            let end = (): void => {};
            const ended = new Promise<void>((resolve) => {
                end = resolve;
            });
            opened.push({ ...opening, end });
            return { ended };
        },
        landResolving: () => state.resolving,
        sending: () => state.sending,
        logger,
        recheckMs: 5,
    });
    return {
        book,
        handover,
        opened,
        meet: (problem, repo = "site") => {
            book.meet(repo, problem, "push", "c1", "k");
        },
        set: (next) => Object.assign(state, next),
    };
};

const problemOf = (kind: BackupProblemKind, reason = `refused: ${kind}`): MetProblem => ({ kind, reason, command: "git push origin main", output: `! [rejected] ${reason}` });

const followRound = (repo: string, status: "current" | "deferred"): RepoFollow[] => [
    { repo, outcome: status === "current" ? { status, ahead: 0 } : { status, why: "main-tree-turn" } },
];

test("hands-off, the kinds an agent can settle go to one at once; the rest wait for a person or the engine", async () => {
    const kinds: BackupProblemKind[] = ["remote-clash", "hook", "too-large", "other", "auth", "secret", "protected", "unreachable", "remote-ahead"];
    const handed: BackupProblemKind[] = [];
    for (const kind of kinds) {
        const each = rig();
        each.meet(problemOf(kind));
        await settle();
        if (each.opened.length > 0) {
            handed.push(kind);
        }
    }
    expect(handed).toEqual(["remote-clash", "hook", "too-large", "other"]);
});

test("the fix conversation is titled in plain words, carries the problem's facts, and the status names it", async () => {
    const { meet, opened, book } = rig();
    meet({ kind: "remote-clash", reason: "the remote has changes that clash with yours in a.ts", paths: ["a.ts"] });
    await settle();

    expect(opened).toHaveLength(1);
    const [fix] = opened;
    expect(fix?.title).toBe("Fix backup: the remote has clashing changes (site)");
    expect(fix?.prompt).toContain("Files it is about: `a.ts`");
    expect(fix?.prompt).toContain("`backup now --repo site --wait`");
    expect(book.standing("site")?.problem.fixing?.conversation).toBe(fix?.conversationId);
    expect(book.standing("site")?.problem.handedOver).toBe(true);
});

test("a sandbox that starts no such fix by itself hands nothing over", async () => {
    const { meet, opened, set } = rig();
    set({ startsUnasked: false });
    meet(problemOf("hook"));
    await settle();
    expect(opened).toHaveLength(0);
});

test("a remote that moved on waits for the next round of following it, and goes over only if that round left it", async () => {
    const cleared = rig();
    cleared.meet(problemOf("remote-ahead"));
    await settle();
    cleared.handover.followed(followRound("site", "deferred"));
    await settle();
    expect(cleared.opened).toHaveLength(0);
    // The round merged the remote in and the send it set off went.
    cleared.handover.followed(followRound("site", "current"));
    cleared.book.clear("site");
    await settle();
    expect(cleared.opened).toHaveLength(0);

    const left = rig();
    left.meet(problemOf("remote-ahead"));
    await settle();
    left.set({ sending: true });
    left.handover.followed(followRound("site", "current"));
    await settle();
    expect(left.opened).toHaveLength(0);
    left.set({ sending: false });
    await settle();
    expect(left.opened.map((fix) => fix.title)).toEqual(["Fix backup: the remote has newer changes (site)"]);
});

test("one fix conversation per repository: a problem met while it works there is its own", async () => {
    const { meet, opened, book } = rig();
    meet(problemOf("hook"));
    await settle();
    meet(problemOf("too-large"));
    await settle();

    expect(opened).toHaveLength(1);
    expect(book.standing("site")?.problem).toMatchObject({ kind: "too-large", fixing: { conversation: opened[0]?.conversationId }, handedOver: true });
    // Another repository is its own.
    meet(problemOf("hook"), "docs");
    await settle();
    expect(opened.map((fix) => fix.repo)).toEqual(["site", "docs"]);
});

test("never while a land into the repository resolves its own conflict: it goes once that turn ends", async () => {
    const { meet, opened, set } = rig();
    set({ resolving: true });
    meet(problemOf("remote-clash"));
    await settle();
    expect(opened).toHaveLength(0);
    set({ resolving: false });
    await settle();
    expect(opened).toHaveLength(1);
});

test("a restart never hands the same problem over twice: met again, it waits for a person", async () => {
    const ledger = memoryHandoverLedger();
    const before = rig(ledger);
    before.meet(problemOf("hook", "pre-push hook failed at 3f9c2a1b in 12 tests"));
    await settle();
    expect(before.opened).toHaveLength(1);
    before.handover.stop();

    // The daemon restarted: the engine meets the problem afresh, in words that differ only by a commit and a count.
    const after = rig(ledger);
    after.meet(problemOf("hook", "pre-push hook failed at 7d01e4c9 in 13 tests"));
    await settle();
    expect(after.opened).toHaveLength(0);
    expect(after.book.standing("site")?.problem.handedOver).toBe(true);
    expect(after.book.standing("site")?.problem.fixing).toBeUndefined();
});

test("the fixing mark goes when the fix ends without clearing it, and the problem then waits for a person", async () => {
    const { meet, opened, book } = rig();
    meet(problemOf("hook"));
    await settle();
    opened[0]?.end();
    await settle();

    expect(book.standing("site")?.problem.fixing).toBeUndefined();
    expect(book.standing("site")?.problem.handedOver).toBe(true);
    meet(problemOf("hook"));
    await settle();
    expect(opened).toHaveLength(1);
});

test("a problem that clears takes its fixing mark with it, and the same trouble another day is a new problem", async () => {
    const ledger = memoryHandoverLedger();
    const { meet, opened, book, handover } = rig(ledger);
    meet(problemOf("too-large"));
    await settle();
    book.clear("site");
    await settle();
    expect(book.standing("site")).toBeUndefined();
    expect(ledger.records()).toEqual([]);

    opened[0]?.end();
    await settle();
    meet(problemOf("too-large"));
    await settle();
    expect(opened).toHaveLength(2);

    // A push that went forgets it too, even where no problem stood to clear (one met before a restart).
    handover.pushed("site");
    await settle();
    expect(ledger.records()).toEqual([]);
});
