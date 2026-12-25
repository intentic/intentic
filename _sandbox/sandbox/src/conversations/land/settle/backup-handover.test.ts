import { unstubbed } from "@intentic/testing";
import type { BackupProblemKind } from "@intentic/sandbox-contract/schemas/git/backup";
import type { Logger } from "pino";
import { createProblemBook, type MetProblem, type ProblemBook } from "../../../git/remote/backup/backup-problems.js";
import type { RepoFollow } from "../../../git/remote/follow-origin.js";
import { type BackupHandover, createBackupHandover, type FixOpening } from "./backup-handover.js";
import type { HandoverKey, HandoverLedger } from "./backup-handovers.js";

// A backup problem an agent can settle goes to one, once, while hands-off; the rest wait for a person or the engine.

const logger = unstubbed<Logger>("logger", { info: () => {}, warn: () => {} });

// The hand-over's queued decisions run; `RECHECK_MS` long, a waiting one looks again too.
const settle = (ms = 0): Promise<void> => jest.advanceTimersByTimeAsync(ms);
const RECHECK_MS = 60_000;
beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

// What a restarted daemon still knows, without the file it is kept in (backup-handovers.integration.test.ts).
type Kept = Parameters<HandoverLedger["add"]>[0];
const memoryLedger = (): HandoverLedger & { readonly records: Map<string, Kept> } => {
    const records = new Map<string, Kept>();
    const nameOf = ({ repo, kind, signature }: HandoverKey): string => `${repo} ${kind} ${signature}`;
    return {
        records,
        find: async (key) => records.get(nameOf(key)),
        add: async (record) => void records.set(nameOf(record), record),
        remove: async (key) => void records.delete(nameOf(key)),
        forget: async (repo) => [...records].forEach(([name, record]) => record.repo === repo && records.delete(name)),
    };
};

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
const rig = (ledger: HandoverLedger = memoryLedger()): Rig => {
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
    const { opened, meet, set } = rig();
    for (const kind of kinds) {
        meet(problemOf(kind), kind);
    }
    await settle();
    expect(opened.map((fix) => fix.repo)).toEqual(["remote-clash", "hook", "too-large", "other"]);

    // A sandbox that starts no such fix by itself hands nothing over.
    set({ startsUnasked: false });
    meet(problemOf("hook"), "docs");
    await settle();
    expect(opened).toHaveLength(4);
});

test("one fix conversation per repository, told the problem's facts and named by its status: a problem met while it works there is its own", async () => {
    const { meet, opened, book } = rig();
    meet({ kind: "remote-clash", reason: "the remote has changes that clash with yours in a.ts", paths: ["a.ts"] });
    await settle();
    const [fix] = opened;
    expect(fix?.prompt).toContain("`a.ts`");
    expect(fix?.prompt).toContain("`backup now --repo site --wait`");
    const fixing = { fixing: { conversation: fix?.conversationId }, handedOver: true };
    expect(book.standing("site")?.problem).toMatchObject(fixing);

    meet(problemOf("too-large"));
    await settle();
    expect(book.standing("site")?.problem).toMatchObject({ kind: "too-large", ...fixing });
    // Another repository is its own.
    meet(problemOf("hook"), "docs");
    await settle();
    expect(opened.map(({ repo }) => repo)).toEqual(["site", "docs"]);
});

test("a remote that moved on waits for the next round of following it, and goes over only if that round left it", async () => {
    const { meet, opened, set, handover, book } = rig();
    meet(problemOf("remote-ahead"));
    meet(problemOf("remote-ahead"), "docs");
    await settle(RECHECK_MS);
    handover.followed([...followRound("site", "deferred"), ...followRound("docs", "deferred")]);
    await settle(RECHECK_MS);
    expect(opened).toHaveLength(0);
    // The round merged one remote in and the send it set off went; the other's send is still going at the first look.
    set({ sending: true });
    handover.followed([...followRound("site", "current"), ...followRound("docs", "current")]);
    book.clear("docs");
    await settle(RECHECK_MS);
    expect(opened).toHaveLength(0);
    set({ sending: false });
    await settle(RECHECK_MS);
    expect(opened.map(({ repo }) => repo)).toEqual(["site"]);
});

test("never while a land into the repository resolves its own conflict: it goes once that turn ends", async () => {
    const { meet, opened, set } = rig();
    set({ resolving: true });
    meet(problemOf("remote-clash"));
    await settle(RECHECK_MS);
    expect(opened).toHaveLength(0);
    set({ resolving: false });
    await settle(RECHECK_MS);
    expect(opened).toHaveLength(1);
});

test("a restart never hands the same problem over twice: met again, it waits for a person", async () => {
    const ledger = memoryLedger();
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

test("a fix that ends without clearing its problem leaves it to a person; one that clears it makes the same trouble another day a new problem", async () => {
    const ledger = memoryLedger();
    const { meet, opened, book, handover } = rig(ledger);
    meet(problemOf("hook"));
    await settle();
    opened[0]?.end();
    await settle();
    expect(book.standing("site")?.problem.fixing).toBeUndefined();
    expect(book.standing("site")?.problem.handedOver).toBe(true);
    meet(problemOf("hook"));
    await settle();
    expect(opened).toHaveLength(1);

    book.clear("site");
    await settle();
    expect(ledger.records.size).toBe(0);
    meet(problemOf("hook"));
    await settle();
    expect(opened).toHaveLength(2);

    // A push that went forgets it too, even where no problem stood to clear (one met before a restart).
    handover.pushed("site");
    await settle();
    expect(ledger.records.size).toBe(0);
});
