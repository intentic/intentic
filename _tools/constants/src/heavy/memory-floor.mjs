// (2026-11-19, the shinobi-society audit) THE FLOOR UNDER A HELD HEAVY COMMAND. memory-room used to start a held command
// at its deadline whatever was free, and "[memory-room] … still short of memory after 120s (0.1 GiB free) — starting
// anyway" was followed by the memory guard's SIGKILL: it killed 12 processes in 8 of 14 build sessions read closely
// (one `cargo check --workspace` pulled in a C++ build whose cc1plus was killed five times in four minutes). A command
// that starts into nothing takes a person's turn's room with it and is killed anyway.
//
// So a held command never starts while less than START_FLOOR_BYTES is free, the room a person's turn needs: it goes on
// waiting, saying what is short and what holds the memory, up to its ceiling, and then gives up without starting (exit
// 75, EX_TEMPFAIL: "not run", never "failed").
//
// (2026-12-08, the shinobi-society sandbox again: memory kills in 428 conversations, the daemon itself killed twice) ABOVE
// THE FLOOR IT STARTED SHORT, at its deadline or after 30 s "waiting longer would not help", into a certain kill:
// "[memory-room] cargo: still short of memory after 120s (8.3 GiB free) — starting anyway" and then "integra_render- (…,
// 13.5 GB resident and 3.8 GB swapped) … was killed for memory by the sandbox's memory guard". Three faults in that, each
// against this gate's own reasoning: "waiting would not help" counted only reservations, which a build's own growth
// absorbs within seconds, so a second build started beside a first still running whose memory was about to come back; a
// command priced by its measured peak (command-peaks.mjs), which room-socket.ts itself says "is known to be killed if it
// starts short", waited out its deadline and then started short anyway; and a command started short held nothing in the
// ledger, so the next one, or several timing out together, started into the same room. `shortDecision` below is the one
// rule, applied by the daemon (which holds a short start's price for it) and by memory-room where no daemon answers:
// hold while waiting can still help, up to the ceiling; start short only a command priced by its rule (a guess by name),
// whose parallelism the queue sizes to what is free (cargo, heavy-launch.cjs); and never start a command measured to
// need more than is free: it is not started, told how to make it fit (fewer jobs, a narrower command, another machine).
import { readdirSync, readFileSync } from "node:fs";
import { peakWords, pricedWords } from "./command-peaks.mjs";

const GIB = 1024 ** 3;
// The room a person's turn needs (memory-room.mjs PERSON_RESERVE_BYTES, its tests hold the two equal). Not imported:
// memory-room imports this module, and runs as a command under a top-level await that an import cycle would deadlock.
export const START_FLOOR_BYTES = GIB;
// The longest one ask holds a command before it is told again what is short, and the least, so a daemon or a formula
// that answers at once is not asked in a loop.
const ROUND_SECONDS = 60;
const MIN_ROUND_MS = 5_000;

const gib = (bytes) => `${(bytes / GIB).toFixed(1)} GiB`;
const minutes = (ms) => {
    const seconds = Math.round(ms / 1000);
    return seconds >= 60 ? `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s` : `${seconds}s`;
};

// (2026-11-17, the shinobi-society audit) A held command that starts anyway at its deadline gains nothing from the wait
// when waiting cannot help: in three days that sandbox's heavy commands waited ~50 hours for room (p50 27 s, p90 129 s),
// and most then printed "still short of memory after 120s — starting anyway". Waiting helps while admitted work holds a
// reservation (it ends within RESERVATION_MS, or as its process grows into the reading), while admitted work is still
// running (2026-12-08: its memory comes back when it ends, long after its reservation was absorbed into the reading, and a
// second build started beside it "since waiting would not help" was killed), or while the shortage eases; a wait that has
// seen none of them for STUCK_MS is given up.
export const STUCK_MS = 30_000;
// What counts as easing over that window: free memory up by at least this much.
export const EASED_BYTES = 512 * 1024 ** 2;

/**
 * Whether a wait for room has stopped helping: `observe(judged, at)` with each look's verdict and its time answers true
 * once STUCK_MS of looks have passed with nothing reserved, no admitted work running (`running`, where the caller knows),
 * and free memory not up by EASED_BYTES.
 */
export const stuckWait = ({ stuckMs = STUCK_MS, easedBytes = EASED_BYTES } = {}) => {
    let since;
    let base = 0;
    return {
        observe: (judged, at) => {
            const free = judged.freeBytes ?? 0;
            if (since === undefined || judged.reservedBytes > 0 || (judged.running ?? 0) > 0 || free - base >= easedBytes) {
                since = at;
                base = free;
                return false;
            }
            return at - since >= stuckMs;
        },
    };
};

/** Whether an answer that did not admit the command leaves less than the floor free; an unmeasured sandbox never does. */
export const belowFloor = (answer) => answer.verdict !== "run" && answer.freeBytes !== undefined && answer.freeBytes < START_FLOOR_BYTES;

/**
 * Whether a command short of room is known to be killed if it starts: it was measured to take more than is free now (its
 * peak itself, not the margin on top that prices it).
 */
export const knownKill = (answer) =>
    answer.verdict !== "run" && answer.priced !== undefined && answer.freeBytes !== undefined && answer.freeBytes < answer.priced.peakBytes;

/**
 * What a command held short of room does once a wait for it ends (`last`: no time is left before its ceiling):
 * - `hold`, asked again: below the floor until the ceiling; above it while waiting can still help (`stuck === false`, the
 *   daemon's word: work it admitted is still running or reserved, or the shortage is easing);
 * - `stop`, not started (exit 75): below the floor at the ceiling, or known to be killed (`knownKill`) once waiting cannot
 *   help or the ceiling is reached;
 * - `start` with what there is: anything else, its jobs sized to it. `stuck` absent (no daemon, or an older one) is no
 *   evidence that waiting helps. An unmeasured sandbox has no opinion, and starts.
 */
export const shortDecision = (answer, { last }) => {
    if (answer.verdict === "run" || answer.freeBytes === undefined) {
        return "start";
    }
    if (belowFloor(answer)) {
        return last ? "stop" : "hold";
    }
    if (answer.stuck === false && !last) {
        return "hold";
    }
    return knownKill(answer) ? "stop" : "start";
};

const read = (path) => {
    try {
        return readFileSync(path, "utf8");
    } catch {
        // allow(silent-catch): a process that exited between the listing and the read has nothing left to say
        return undefined;
    }
};

/** The processes holding the most memory now, largest first: name, pid, resident bytes, and the conversation it is for. */
export const biggestProcesses = (count = 3, proc = "/proc") => {
    let pids = [];
    try {
        pids = readdirSync(proc).filter((entry) => /^\d+$/u.test(entry));
    } catch {
        // allow(silent-catch): no procfs (not Linux) names nobody
        return [];
    }
    return pids
        .flatMap((pid) => {
            const status = read(`${proc}/${pid}/status`) ?? "";
            const kib = Number(/^VmRSS:\s+(\d+)/mu.exec(status)?.[1] ?? Number.NaN);
            if (!Number.isFinite(kib)) {
                return [];
            }
            // A turn's own stamp, else the name a daemon-run check carries for the count alone (workload-stamp.ts ownerStamp).
            const environ = read(`${proc}/${pid}/environ`) ?? "";
            const owner = /(?:^|\0)INTENTIC_TURN_OWNER=([^\0]*)/u.exec(environ)?.[1] ?? /(?:^|\0)INTENTIC_WORK_OF=([^\0]*)/u.exec(environ)?.[1];
            return [{ pid: Number(pid), name: /^Name:\s+(.*)$/mu.exec(status)?.[1] ?? "?", bytes: kib * 1024, owner: owner === "" ? undefined : owner }];
        })
        .toSorted((left, right) => right.bytes - left.bytes)
        .slice(0, count);
};

const biggestWords = (biggest) =>
    biggest.length === 0
        ? ""
        : ` Holding the most now: ${biggest.map((entry) => `${entry.name} (pid ${entry.pid}, ${gib(entry.bytes)}${entry.owner === undefined ? "" : `, conversation ${entry.owner}`})`).join(", ")}.`;

/** What a command held below the floor is told, each round: what is short, what holds the memory, and what to do. */
export const floorWords = (label, answer, { waitedMs, ceilingMs, biggest = [] }) => {
    const still = answer.diagnosis === undefined ? "" : ` (${answer.diagnosis})`;
    const priced = answer.priced === undefined ? "" : `, since ${peakWords(answer.priced)}`;
    return (
        `[memory-room] ${label}: holding it: ${gib(answer.freeBytes ?? 0)} free${still}, under the ${gib(START_FLOOR_BYTES)} a heavy command needs to start ` +
        `without being killed (it asks for ${gib(answer.needBytes ?? 0)}${priced}). It starts by itself once there is room, and gives up without starting in ` +
        `${minutes(Math.max(0, ceilingMs - waitedMs))}.${biggestWords(biggest)} To make room: stop a background job or server you started, ` +
        "or send this to one of the owner's machines with `remote-run -- <command>` if one is connected."
    );
};

const runningWords = (running) =>
    running === 1 ? "1 heavy command admitted here is still running" : `${running} heavy commands admitted here are still running`;

/**
 * What a command held above the floor, short of what it asks for, is told each round: what is short, what it waits on, and
 * what happens at its ceiling.
 */
const shortWords = (label, answer, { waitedMs, ceilingMs, biggest = [] }) => {
    const still = answer.diagnosis === undefined ? "" : ` (${answer.diagnosis})`;
    const priced = answer.priced === undefined ? "" : `, since ${peakWords(answer.priced)}`;
    const running = answer.running ?? 0;
    const waits = running > 0 ? `${runningWords(running)}, and their memory comes back as they end.` : "Memory is still coming free.";
    const left = minutes(Math.max(0, ceilingMs - waitedMs));
    const then = knownKill(answer) ? `gives up without starting in ${left}, since started short it would be killed` : `starts with what there is in ${left}`;
    return (
        `[memory-room] ${label}: holding it: ${gib(answer.freeBytes ?? 0)} free${still}, short of the ${gib(answer.needBytes ?? 0)} it asks for${priced}. ${waits} ` +
        `It starts by itself once there is room, and ${then}.${biggestWords(biggest)}`
    );
};

/** What a command still held is told each round: below the floor `floorWords`, above it `shortWords`. */
const holdWords = (label, answer, at) => (belowFloor(answer) ? floorWords(label, answer, at) : shortWords(label, answer, at));

/**
 * What `memory-room` prints for a command it held, or undefined for one it never held. Says why it waited (`waitedFor`,
 * the first short reading's diagnosis), for one that starts short of room (never below the floor) why it starts anyway,
 * and for one priced by what it took on earlier runs rather than by its rule (command-peaks.mjs), that price and why.
 */
export const waitWords = (label, answer) => {
    if (!(answer.waitedMs > 0)) {
        return undefined;
    }
    const seconds = Math.round(answer.waitedMs / 1000);
    const free = answer.freeBytes === undefined ? "?" : gib(answer.freeBytes);
    const why = answer.waitedFor ?? answer.diagnosis;
    const held = why === undefined ? "" : ` (${why})`;
    const priced = pricedWords(answer.priced);
    if (answer.verdict === "run") {
        return `[memory-room] ${label}: waited ${seconds}s for memory${held}, ${free} free — starting.${priced}`;
    }
    const still = answer.diagnosis === undefined ? "" : ` Still: ${answer.diagnosis}.`;
    return answer.stuck === true
        ? `[memory-room] ${label}: short of memory for ${seconds}s, and waiting longer would not help: nothing admitted is about to let memory go and the shortage has not eased (${free} free) — starting now.${still}${priced}`
        : `[memory-room] ${label}: still short of memory after ${seconds}s (${free} free, above the ${gib(START_FLOOR_BYTES)} floor it needs to start) — starting with what there is.${still}${priced}`;
};

// What a command known to be killed if it starts can do to fit: a run with its own jobs, threads or selectors is a command
// of its own (command-peaks.mjs `commandWords`), priced by its rule until its own runs are measured.
const FIT_WORDS =
    "To make it fit: run it with fewer jobs or test threads (cargo: `-j 2`, `-- --test-threads=2`; a test runner: fewer workers), or " +
    "narrow it (`-p <crate>`, `--lib`, `--test <name>`): such a run is a command of its own, priced by what it takes. Or stop a background " +
    "job or server of yours that holds memory, or send it to one of the owner's machines with `remote-run -- <command>` if one is connected.";

/** What a command given up without starting is told: below the floor at its ceiling, or known to be killed if it started. */
export const notStartedWords = (label, answer, waitedMs) => {
    const still = answer.diagnosis === undefined ? "" : ` (${answer.diagnosis})`;
    if (!belowFloor(answer) && knownKill(answer)) {
        // Said only where the daemon counted: the formula alone cannot tell what is about to let memory go.
        const running = answer.running;
        const why = running === undefined ? "" : running > 0 ? `, with ${runningWords(running)}` : ", and nothing admitted here is about to let more go";
        return (
            `[memory-room] ${label}: not started: ${peakWords(answer.priced)}, and after ${minutes(waitedMs)} only ${gib(answer.freeBytes ?? 0)} is free${why}${still}. ` +
            `Started now it would be killed for memory, and could take other work with it. ${FIT_WORDS}`
        );
    }
    return (
        `[memory-room] ${label}: not started: after ${minutes(waitedMs)} the sandbox still had ${gib(answer.freeBytes ?? 0)} free, under the ` +
        `${gib(START_FLOOR_BYTES)} a heavy command needs to start without being killed${still}. Run it again once memory is free.`
    );
};

/**
 * Holds a command whose first wait ended short of room while `shortDecision` (or the daemon's own `decision`, which it
 * decided by the same rule and acted on) says `hold`, asking again with `ask(seconds, last)` a round at a time, up to
 * `ceilingSeconds` from `startedAt`; `last` tells the daemon no round follows, so it decides `start` or `stop`. The answer it
 * ends on, with `waitedMs` from `startedAt`, the first wait's `waitedFor`, and `notStarted` when the command must not start.
 */
export const holdShort = async ({ answer, ask, label, ceilingSeconds, say, startedAt, now = Date.now, biggest = biggestProcesses, sleep }) => {
    const ceilingMs = Math.max(0, ceilingSeconds) * 1000;
    const pause = sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
    const decided = (current) => current.decision ?? shortDecision(current, { last: now() - startedAt >= ceilingMs });
    let current = answer;
    while (decided(current) === "hold" && now() - startedAt < ceilingMs) {
        say(holdWords(label, current, { waitedMs: now() - startedAt, ceilingMs, biggest: biggest() }));
        const leftMs = ceilingMs - (now() - startedAt);
        const round = Math.max(1, Math.min(ROUND_SECONDS, Math.ceil(leftMs / 1000)));
        const askedAt = now();
        current = await ask(round, round * 1000 >= leftMs);
        if (now() - askedAt < MIN_ROUND_MS && decided(current) === "hold") {
            await pause(MIN_ROUND_MS);
        }
    }
    // A `hold` past the ceiling (an answer that came late) is decided here, as the ceiling's last word.
    const decision = decided(current) === "hold" ? shortDecision(current, { last: true }) : decided(current);
    const ended = { ...current, waitedMs: now() - startedAt };
    if (answer.waitedFor !== undefined) {
        ended.waitedFor = answer.waitedFor;
    }
    if (decision === "stop") {
        ended.notStarted = true;
    }
    return ended;
};
