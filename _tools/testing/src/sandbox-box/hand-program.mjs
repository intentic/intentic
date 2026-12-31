// The program hand.ts runs beside a sandbox, in the sandbox's own network and process namespaces but in no cgroup of its,
// so it can still ask, signal and measure when the sandbox is out of processes, memory or disk. One JSON request a line on
// stdin, one JSON answer a line on stdout. Plain JavaScript and Node's own modules only: it is handed over as text.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { dirname } from "node:path";
import { createInterface } from "node:readline";

const DAEMON = "http://127.0.0.1:8787";
const ROOT = "/proc/1/root";
const BODY_MOST = 262_144;
const TICKS_PER_SECOND = 100;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// `status` 0 is no answer at all: refused, reset, or not within the time allowed.
const ask = async ({ url, method = "GET", path, body, timeoutMs = 5_000 }) => {
    const at = Date.now();
    try {
        const answer = await fetch(url ?? `${DAEMON}${path}`, {
            method,
            signal: AbortSignal.timeout(timeoutMs),
            ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
        });
        const text = await answer.text();
        return { at, ms: Date.now() - at, status: answer.status, body: text.slice(0, BODY_MOST) };
    } catch (error) {
        return { at, ms: Date.now() - at, status: 0, body: String(error?.cause?.message ?? error?.message ?? error) };
    }
};

// A route asked again and again: a new ask every `everyMs` at the soonest, never two at once.
const watches = new Map();
const watch = async ({ name, everyMs = 250, ...request }) => {
    const seen = { samples: [], over: false };
    watches.set(name, seen);
    while (!seen.over) {
        const { at, ms, status, body } = await ask(request);
        seen.samples.push({ at, ms, status, ...(status === 0 || status >= 500 ? { why: body.slice(0, 200) } : {}) });
        await sleep(Math.max(0, at + everyMs - Date.now()));
    }
};
const watched = ({ name, stop = true }) => {
    const seen = watches.get(name);
    if (seen === undefined) {
        throw new Error(`nothing is watched as ${name}`);
    }
    seen.over = seen.over || stop;
    return seen.samples;
};

// A body counted and dropped as it arrives, so its receiver costs as little as it can.
const download = ({ path }) =>
    new Promise((resolve, reject) => {
        const at = Date.now();
        http.get(`${DAEMON}${path}`, (answer) => {
            let bytes = 0;
            answer.on("data", (chunk) => {
                bytes += chunk.length;
            });
            answer.on("end", () => resolve({ status: answer.statusCode, bytes, ms: Date.now() - at }));
            answer.on("error", reject);
        }).on("error", reject);
    });

// Many small writes at once, as a busy hour brings them: `count` posts in all, `parallel` in flight. `{n}` in the body is
// the post's own number.
const flood = async ({ path, body, count, parallel, forMs }) => {
    const until = Date.now() + forMs;
    let sent = 0;
    let refused = 0;
    let why;
    const writer = async () => {
        while (sent < count && Date.now() < until) {
            const number = sent++;
            const answer = await ask({
                method: "POST",
                path,
                body: JSON.parse(JSON.stringify(body).replaceAll("{n}", String(number))),
                timeoutMs: 30_000,
            });
            if (answer.status !== 200) {
                refused += 1;
                why ??= `${answer.status} ${answer.body.slice(0, 200)}`;
            }
        }
    };
    const at = Date.now();
    await Promise.all(Array.from({ length: parallel }, writer));
    return { sent, refused, ms: Date.now() - at, ...(why === undefined ? {} : { why }) };
};

const text = (path) => {
    try {
        return readFileSync(path, "utf8");
    } catch {
        // gone between the listing and the read, or a kernel thread's.
        return undefined;
    }
};

const pids = () =>
    readdirSync("/proc")
        .filter((name) => /^\d+$/u.test(name) && Number(name) !== process.pid)
        .map(Number);

const processOf = (pid) => {
    const stat = text(`/proc/${pid}/stat`);
    const args = text(`/proc/${pid}/cmdline`);
    if (stat === undefined || args === undefined) {
        return undefined;
    }
    // The command sits in parentheses and may hold any character, so the fields are counted from its last one.
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return {
        pid,
        ppid: Number(fields[1]),
        state: fields[0],
        startedAt: Number(fields[19]),
        name: stat.slice(stat.indexOf("(") + 1, stat.lastIndexOf(")")),
        args: args.replaceAll("\0", " ").trim(),
        cpuMs: ((Number(fields[11]) + Number(fields[12])) * 1000) / TICKS_PER_SECOND,
        rank: Number(text(`/proc/${pid}/oom_score_adj`)),
    };
};

// Defunct processes hold nothing and do nothing, so they are not listed.
const processes = () =>
    pids()
        .map(processOf)
        .filter((found) => found !== undefined && found.state !== "Z");

// Proportional memory, shared out among the sandbox's processes only. The kernel's own PSS shares a file's pages out among
// every process on the machine that maps them, so a second sandbox of the same image next door would make this one read
// tens of MB smaller. Here a mapped file is split between the processes in this sandbox that map it, and everything else
// (heaps, shared memory) is the kernel's figure.
const HEADER = /^[0-9a-f]+-[0-9a-f]+ \S+ ([0-9a-f]+) (\S+) (\d+)\s*(.*)$/u;
const mappingsOf = (pid) => {
    const smaps = text(`/proc/${pid}/smaps`);
    if (smaps === undefined) {
        return [];
    }
    const found = [];
    for (const line of smaps.split("\n")) {
        const header = HEADER.exec(line);
        if (header !== null) {
            const [, offset, device, inode] = header;
            found.push({ file: inode === "0" || device === "00:00" ? undefined : `${device}:${inode}:${offset}`, rss: 0, pss: 0, anonymous: 0 });
            continue;
        }
        const current = found.at(-1);
        const value = Number(/^\S+:\s+(\d+) kB$/u.exec(line)?.[1]);
        if (current !== undefined && line.startsWith("Rss:")) {
            current.rss = value;
        } else if (current !== undefined && line.startsWith("Pss:")) {
            current.pss = value;
        } else if (current !== undefined && line.startsWith("Anonymous:")) {
            current.anonymous = value;
        }
    }
    return found;
};
const memory = () => {
    const held = processes().map((found) => ({ ...found, mappings: mappingsOf(found.pid) }));
    const sharers = new Map();
    for (const { mappings } of held) {
        for (const file of new Set(mappings.filter((mapping) => mapping.rss > mapping.anonymous).map((mapping) => mapping.file))) {
            sharers.set(file, (sharers.get(file) ?? 0) + 1);
        }
    }
    return held.map(({ mappings, ...found }) => ({
        ...found,
        kb: Math.round(
            mappings.reduce(
                (sum, { file, rss, pss, anonymous }) => sum + (file === undefined ? pss : anonymous + (rss - anonymous) / (sharers.get(file) ?? 1)),
                0,
            ),
        ),
    }));
};

// Ready is a boot that finished: `boot.ready`, of a daemon that started after `after` where one is named.
const ready = async ({ after = 0, timeoutMs }) => {
    const from = Date.now();
    let last = "no answer";
    while (Date.now() - from < timeoutMs) {
        const answer = await ask({ path: "/health", timeoutMs: 2_000 });
        if (answer.status === 200) {
            const health = JSON.parse(answer.body);
            if (health.boot?.ready === true && health.boot.startedAt > after) {
                return { ready: true, at: Date.now(), health };
            }
            const waiting = (health.boot?.steps ?? []).filter((step) => step.state !== "done").map((step) => step.key);
            last = `still at ${waiting.join(", ")}`;
        } else {
            last = `/health answered ${answer.status}: ${answer.body.slice(0, 120)}`;
        }
        await sleep(20);
    }
    return { ready: false, at: Date.now(), last };
};

// Opens a terminal the way the editor does and types into it: true once what was typed has run and answered.
const terminal = ({ session, timeoutMs }) =>
    new Promise((resolve) => {
        const socket = new WebSocket(`${DAEMON.replace("http", "ws")}/system/terminal?session=${session}&cols=80&rows=24`);
        let screen = "";
        const finish = (opened, why) => {
            clearTimeout(timer);
            clearInterval(typing);
            socket.close();
            resolve({ opened, ...(why === undefined ? {} : { why }) });
        };
        const timer = setTimeout(
            () => finish(false, `nothing came back in ${timeoutMs} ms; the screen reads ${JSON.stringify(screen.slice(-120))}`),
            timeoutMs,
        );
        // The sum is the shell's to work out, so an echo of what was typed is not taken for its answer.
        const typing = setInterval(() => {
            if (socket.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify({ type: "input", data: "echo faults-$((40+2))\r" }));
            }
        }, 1_000);
        socket.binaryType = "arraybuffer";
        socket.addEventListener("message", ({ data }) => {
            screen += typeof data === "string" ? data : new TextDecoder().decode(data);
            if (screen.includes("faults-42")) {
                finish(true);
            }
        });
        socket.addEventListener("close", ({ code, reason }) => finish(false, `the socket closed: ${code} ${reason}`));
    });

const OPS = {
    ask,
    watch: (request) => {
        void watch(request);
        return {};
    },
    watched,
    download,
    flood,
    processes,
    memory,
    ready,
    terminal,
    clock: () => ({ at: Date.now() }),
    signal: ({ pid, signal }) => {
        const at = Date.now();
        process.kill(pid, signal);
        return { at };
    },
    read: ({ path }) => ({ text: text(`${ROOT}${path}`) }),
    write: ({ path, content, mode }) => {
        mkdirSync(dirname(`${ROOT}${path}`), { recursive: true });
        writeFileSync(`${ROOT}${path}`, content, mode === undefined ? {} : { mode });
        return {};
    },
};

const answer = (id, said) => process.stdout.write(`${JSON.stringify({ id, ...said })}\n`);

createInterface({ input: process.stdin }).on("line", async (line) => {
    const { id, op, ...request } = JSON.parse(line);
    try {
        answer(id, { value: await OPS[op](request) });
    } catch (error) {
        answer(id, { error: error instanceof Error ? error.message : String(error) });
    }
});
process.stdin.on("end", () => process.exit(0));
answer(0, { value: "at hand" });
