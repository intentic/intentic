import type { MemoryReading } from "@intentic/constants/memory-room";
import { createRoomLedger as createLedgerBook, EXPIRY_MS } from "@intentic/sandbox-contract/policy/room-ledger-book";
import { RoomLedgerAnswerSchema, RoomLedgerAskSchema } from "@intentic/sandbox-contract/schemas/room-ledger";
import type { LedgerExchange } from "./readings/room-ledger.js";
import { type Admission, type AdmitRequest, createResourceBudget, type ResourceBudget } from "./resource-budget.js";

/* TWO SANDBOXES' GATES AGAINST ONE COMPUTER'S DAEMON'S LEDGER: the gates as the daemon builds them, and the very ledger
   the computer's daemon runs (policy/room-ledger-book.ts in @intentic/sandbox-contract), every ask and answer passed
   through the wire's own schemas, as the link carries them. Only the link is stood in for, and can be made to hang,
   refuse or be gone. */

const GIB = 1024 ** 3;
const POOL = { pool: "integration-pool-of-one-vm", totalBytes: 40 * GIB };

type Behaviour = "answer" | "hang" | "refuse" | "gone";

// The computer: one ledger on a clock the test moves, each sandbox's link its own key.
const computerOf = () => {
    let clock = 0;
    const book = createLedgerBook({ now: () => clock });
    const behaviour = new Map<string, Behaviour>();
    let claims = 0;
    let asked = 0;
    const door =
        (link: string) =>
        async (): Promise<LedgerExchange | undefined> => {
            const how = behaviour.get(link) ?? "answer";
            if (how === "gone") {
                return undefined;
            }
            return async (ask, signal) => {
                asked += 1;
                if (how === "hang") {
                    return await new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
                }
                if (how === "refuse") {
                    throw new Error("BAD_REQUEST: an older computer's daemon");
                }
                claims += ask.claim === undefined ? 0 : 1;
                return RoomLedgerAnswerSchema.parse(book.exchange(link, RoomLedgerAskSchema.parse(ask)));
            };
        };
    return {
        book,
        door,
        behaviour,
        claims: () => claims,
        asked: () => asked,
        pass: (ms: number) => {
            clock += ms;
        },
    };
};

// One WSL VM: what it has available every sandbox in it reads, what each uses its own.
const vm = { availableGib: 12 };
const inVm = (usedGib: number, limitGib = 40) => (): MemoryReading => ({
    limitBytes: limitGib * GIB,
    usedBytes: usedGib * GIB,
    swapBytes: 0,
    stallPercent: 0,
    oomKills: undefined,
    availableBytes: vm.availableGib * GIB,
});

const running = new Set<number>();
const gates: ResourceBudget[] = [];

const gateOf = (door: ReturnType<ReturnType<typeof computerOf>["door"]> | undefined, read: () => MemoryReading = inVm(10)): ResourceBudget => {
    const gate = createResourceBudget({
        read: async () => read(),
        alive: (pid) => running.has(pid),
        sampleMs: 0,
        waitIntervalMs: 10,
        waitDeadlineMs: 5_000,
        holderCheckMs: 0,
        pool: door === undefined ? undefined : { door, of: async () => POOL, renewMs: 20 },
    });
    gates.push(gate);
    return gate;
};

beforeEach(() => {
    vm.availableGib = 12;
    running.clear();
});

afterEach(() => {
    for (const gate of gates.splice(0)) {
        gate.stop();
    }
});

const build = (pid: number, mib = 6144): AdmitRequest => ({ workload: "toolchain", attended: false, size: `${mib}m`, pid });
const held = (pid: number, mib = 6144): AdmitRequest => ({ ...build(pid, mib), wait: { deadlineMs: 5_000 } });

// Whether an admission is still being held, after a moment in which it could have been answered.
const stillHeld = async (admission: Promise<Admission>): Promise<boolean> =>
    await Promise.race([admission.then(() => false), new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 60))]);

test("of two gates claiming the last room at once, one starts and the other is held until the first lets it go", async () => {
    const computer = computerOf();
    const first = gateOf(computer.door("sandbox-one"));
    const second = gateOf(computer.door("sandbox-two"));
    running.add(101).add(202);
    // 12 GiB available, each build priced at 6 GiB and leaving a person's turn beside it: room for one.
    const [one, two] = [first.admit(held(101)), second.admit(held(202))];
    const verdicts = await Promise.race([Promise.all([one, two]), new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 200))]);
    expect(verdicts).toBeUndefined();
    const started = await Promise.race([one.then(() => "one"), two.then(() => "two")]);
    const [waiting, holder] = started === "one" ? [two, 101] : [one, 202];
    expect(await stillHeld(waiting)).toBe(true);
    expect(computer.claims()).toBe(2);
    // The build exits without having grown: its gate tells the computer's daemon at its next renewal, and the held one
    // sees it at its next look.
    running.delete(holder);
    expect((await waiting).verdict).toBe("run");
});

test("the snapshot says what the others on the pool hold as the computer's daemon answered, and nothing where no ledger is asked", async () => {
    const computer = computerOf();
    const first = gateOf(computer.door("sandbox-one"));
    const second = gateOf(computer.door("sandbox-two"));
    running.add(101);
    expect((await first.admit(build(101))).verdict).toBe("run");
    await new Promise((resolve) => setTimeout(resolve, 60));
    // Work small enough to start here is what asks the ledger; the build next door is then in the answer.
    await second.admit(build(202, 256));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect((await second.snapshot()).neighbours).toMatchObject({ heldBytes: 6 * GIB, sandboxes: 1 });
    expect(await gateOf(undefined).snapshot()).not.toHaveProperty("neighbours");
});

test("a gate that stops renewing (its sandbox stopped, or its link went) holds nothing once its entry expires", async () => {
    const computer = computerOf();
    const first = gateOf(computer.door("sandbox-one"));
    const second = gateOf(computer.door("sandbox-two"));
    running.add(101).add(202);
    expect((await first.admit(build(101))).verdict).toBe("run");
    first.stop();
    const waiting = second.admit(held(202));
    expect(await stillHeld(waiting)).toBe(true);
    computer.pass(EXPIRY_MS + 1);
    expect((await waiting).verdict).toBe("run");
});

test("with plenty of room a gate starts work without asking anyone, and tells the computer's daemon after", async () => {
    const computer = computerOf();
    const gate = gateOf(computer.door("sandbox-one"));
    vm.availableGib = 30;
    running.add(101);
    expect((await gate.admit(build(101, 1024))).verdict).toBe("run");
    expect(computer.claims()).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 10));
    // What it holds now counts against the others.
    expect(computer.book.exchange("sandbox-two", RoomLedgerAskSchema.parse({ ...POOL, boot: "boot-of-two", seq: 1, heldBytes: 0, waitingBytes: 0 })).heldBytes).toBe(GIB);
});

test.each<[Behaviour, string]>([
    ["gone", "no computer's daemon keeps a ledger (an older one, or none connected)"],
    ["refuse", "the computer's daemon refuses the ask"],
    ["hang", "the computer's daemon does not answer in time"],
])("it fails open where %s: both gates start as they did before the ledger", async (how) => {
    const computer = computerOf();
    computer.behaviour.set("sandbox-one", how);
    computer.behaviour.set("sandbox-two", how);
    const first = gateOf(computer.door("sandbox-one"));
    const second = gateOf(computer.door("sandbox-two"));
    const alone = gateOf(undefined);
    running.add(101).add(202).add(303);
    expect((await first.admit(build(101))).verdict).toBe((await alone.admit(build(303))).verdict);
    expect((await second.admit(build(202))).verdict).toBe("run");
    // Each gate asks at most once, by its first claim; after a missed answer nothing asks, so nothing waits on it.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(computer.asked()).toBe(how === "gone" ? 0 : 2);
    running.add(102);
    expect((await first.admit(build(102, 2048))).verdict).toBe("run");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(computer.asked()).toBe(how === "gone" ? 0 : 2);
});

test("what a neighbour holds and what others took lately are kept free as the larger of the two, never both", async () => {
    // A computer whose ledger has a neighbour holding `gib`.
    const besideOne = (gib: number): ReturnType<typeof computerOf> => {
        const computer = computerOf();
        computer.book.exchange("sandbox-one", RoomLedgerAskSchema.parse({ ...POOL, boot: "boot-of-one", seq: 1, heldBytes: gib * GIB, waitingBytes: 0 }));
        return computer;
    };
    // Others took 4 GiB in the last minute: 14 GiB available, then 10.
    const readingsOf = async (gate: ResourceBudget): Promise<void> => {
        vm.availableGib = 14;
        await gate.snapshot(0);
        await new Promise((resolve) => setTimeout(resolve, 2));
        vm.availableGib = 10;
        await gate.snapshot(0);
    };
    // 10 GiB less the 4 kept for them leaves room for a 5 GiB build and a person's turn beside it.
    const alone = gateOf(undefined);
    await readingsOf(alone);
    running.add(101);
    expect((await alone.admit(build(101, 5120))).verdict).toBe("run");
    // A neighbour holding 3 GiB is inside those 4: the build still starts.
    const second = gateOf(besideOne(3).door("sandbox-two"));
    await readingsOf(second);
    running.add(202);
    expect((await second.admit(held(202, 5120))).verdict).toBe("run");
    // Holding 5, it is 1 GiB past them, and the same build waits.
    const third = gateOf(besideOne(5).door("sandbox-three"));
    await readingsOf(third);
    running.add(303);
    expect(await stillHeld(third.admit(held(303, 5120)))).toBe(true);
});

test("a person waiting in one sandbox goes before work nobody waits on in another, but not before a person there", async () => {
    const computer = computerOf();
    vm.availableGib = 8;
    // A sandbox near its own limit refuses its person's 4 GiB command, and tells the ledger that person is waiting.
    const first = gateOf(computer.door("sandbox-one"), inVm(8, 10));
    expect((await first.admit({ workload: "toolchain", attended: true, size: "4096m", actor: "ada" })).verdict).toBe("refuse");
    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = gateOf(computer.door("sandbox-two"));
    running.add(202);
    const background = second.admit(held(202, 4096));
    expect(await stillHeld(background)).toBe(true);
    expect((await second.admit({ workload: "toolchain", attended: true, size: "4096m", actor: "bo" })).verdict).toBe("run");
});
