// Shared needs CLI verdicts: exit 0 met, 1 refused/declined, 2 error/no verdict, 3 open (answer arrives automatically; never poll or re-ask).
// Hold raises 90s by default (--wait 0..100); the hold pauses the shell's soft timeout as a queue wait does (holdRecord); the daemon owns card wording, this CLI carries words/facts.
// Use node:http to avoid undici header timeouts. Per-boot agent auth admits only needs routes, none returning credentials.

import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";

// Overridable so a suite can point a command at a daemon of its own; the image never sets either.
const TOKEN_PATH = process.env.INTENTIC_AGENT_TOKEN_PATH ?? "/run/intentic/agent.token";
const PORT = process.env.SANDBOX_PORT ?? "8787";

// The conversation this shell was spawned for (platform/leftovers.ts workloadStamp): whose chat the card goes in. The
// daemon falls back to the sole live turn when it is unset, and refuses rather than guessing between two.
export const CONVERSATION = process.env.INTENTIC_TURN_OWNER ?? "";
// The proof that goes with that name, which this daemon run alone can make: what lets a read count as that turn's.
const PROOF = process.env.INTENTIC_TURN_PROOF ?? "";

export const EXIT_OPEN = 3;

export const WAIT_HELP = `The call holds up to 90 seconds for a person's answer (--wait <0..100> changes that, and an unattended turn never
holds). Exit 0: met, usable now. Exit 1: refused or declined. Exit 2: no verdict: the error is on stdout.
Exit 3: asked and still waiting; the answer reaches this conversation by itself. \`needs\` lists what is still waiting.`;

export const die = (command, message) => {
    // Agents discard stderr, so a failure must survive on the stream they read.
    process.stdout.write(`${command}: ${message}\n`);
    process.exit(2);
};

// An older name kept as a quiet alias: the command beside this one runs with these words, its output and exit its own.
export const runInstead = (command, args) => {
    const ran = spawnSync(process.execPath, [join(import.meta.dirname, command), ...args], { stdio: "inherit" });
    process.exit(ran.status ?? 1);
};

// A command pointed at another workspace (INTENTIC_ENVIRONMENT_ROOT, set only by suites) that is not told which daemon to
// ask must not fall back to this sandbox's own: on 2026-12-09 a suite's `environment propose nix-rust` and `propose broken`
// went to the live daemon on its defaults, the owner's guardrails approved both, and the next rebuild failed on
// `cargo install nix-rust`. The token is what names a daemon: every shell here carries SANDBOX_PORT=8787 from the
// container, so only a suite's own token (INTENTIC_AGENT_TOKEN_PATH, beside its stub's port) says it means another.
const refuseStrayDaemon = (command) => {
    if (process.env.INTENTIC_ENVIRONMENT_ROOT !== undefined && process.env.INTENTIC_AGENT_TOKEN_PATH === undefined) {
        die(command, "pointed at another workspace (INTENTIC_ENVIRONMENT_ROOT) without a daemon of its own (INTENTIC_AGENT_TOKEN_PATH): refusing to ask this sandbox's daemon.");
    }
};

// Read lazily: `--help` must work in a shell where the daemon is not running yet.
const token = (command) => {
    refuseStrayDaemon(command);
    try {
        return readFileSync(TOKEN_PATH, "utf8").trim();
    } catch {
        return die(command, `no daemon token at ${TOKEN_PATH}: is the intentic daemon running in this container?`);
    }
};

// One loopback call, answered as its response starts: `body` is a string, or nothing. For an answer read as it comes (an
// archive); anything else is `call`'s.
export const open = (command, method, path, body, { headers = {} } = {}) =>
    new Promise((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port: PORT, path, method, headers }, resolve);
        req.on("error", reject);
        req.setHeader("x-intentic-agent", token(command));
        if (CONVERSATION !== "") {
            req.setHeader("x-intentic-conversation", CONVERSATION);
            // The daemon believes the name only with its proof (seams/workload-stamp.ts TURN_PROOF_ENV).
            if (PROOF !== "") {
                req.setHeader("x-intentic-turn-proof", PROOF);
            }
        }
        if (body !== undefined) {
            req.setHeader("content-type", "application/json");
        }
        req.end(body);
    });

// A response read whole. `bytes` is the answer as it came, for a route that answers a file; `text` decodes it whole, so a
// character split across two chunks stays whole. `onChunk` hears a streamed answer as it arrives (its status, then each
// piece), beside the whole of it at the end.
export const readWhole = (response, onChunk) =>
    new Promise((resolve, reject) => {
        const chunks = [];
        response.on("data", (chunk) => {
            chunks.push(chunk);
            onChunk?.(response, chunk);
        });
        response.on("error", reject);
        response.on("end", () => {
            const bytes = Buffer.concat(chunks);
            resolve({ status: response.statusCode ?? 502, text: bytes.toString("utf8"), bytes });
        });
    });

// One loopback call, held open for as long as the daemon holds it (see the header note).
export const call = async (command, method, path, body, { headers, onChunk } = {}) => readWhole(await open(command, method, path, body, { headers }), onChunk);

// An oRPC refusal's sentence, with the fields a schema refused: beside them it says only "Input validation failed", which
// names nothing to fix. Worded as the editor words it (client/sandbox/sandboxHttpError.ts).
export const messageOf = ({ message, data }) => {
    const issues = Array.isArray(data?.issues) ? data.issues : [];
    const named = issues.flatMap(({ message: why, path }) => (typeof why !== "string" ? [] : [Array.isArray(path) && path.length > 0 ? `${path.join(".")}: ${why}` : why]));
    return named.length === 0 ? message : `${message} (${named.join("; ")})`;
};

// The daemon's refusals arrive as {message} (oRPC) or {error:{message}} (a raw route): the sentence is already written
// to be acted on.
export const refusalOf = (text) => {
    try {
        const parsed = JSON.parse(text);
        if (typeof parsed?.message === "string") {
            return messageOf(parsed);
        }
        if (typeof parsed?.error === "string") {
            return parsed.error;
        }
        if (typeof parsed?.error?.message === "string") {
            return parsed.error.message;
        }
    } catch {
        // not JSON, the raw text is all there is.
    }
    return text || "the daemon did not say why";
};

// `--name value` flags anywhere after the verb, `--set key=value` repeatable, bare `--flag` switches; what remains is
// positional. Unknown flags fail rather than being read as positionals, so a typo never becomes a card's subject.
export const parseArgs = (command, args, { values = [], switches = [], repeated = [] } = {}) => {
    const flags = {};
    const rest = [];
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index];
        if (!arg.startsWith("--") || arg === "--") {
            rest.push(arg);
            continue;
        }
        const name = arg.slice(2);
        if (switches.includes(name)) {
            flags[name] = true;
        } else if (values.includes(name) || repeated.includes(name)) {
            const value = args[index + 1];
            if (value === undefined) {
                die(command, `--${name} needs a value`);
            }
            index += 1;
            if (repeated.includes(name)) {
                flags[name] = [...(flags[name] ?? []), value];
            } else {
                flags[name] = value;
            }
        } else if (name === "help") {
            // Asked after a verb (`secrets ask --help`): the command's own usage, which covers its every verb.
            runInstead(command, ["--help"]);
        } else {
            die(command, `unknown option --${name}`);
        }
    }
    return { flags, rest };
};

// `--wait` as the route takes it: whole seconds, 0..100.
const waitOf = (command, raw) => {
    if (raw === undefined) {
        return undefined;
    }
    const seconds = Number(raw);
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > 100) {
        return die(command, "--wait takes whole seconds from 0 to 100");
    }
    return seconds;
};

// A HOLD IS NOT THE COMMAND RUNNING. tmux-run hands a foreground call back as a background job at its soft timeout (20 s)
// and leaves out of that clock the time its pane spent waiting in the queue, by the `wait.<pid>` records queue-run writes
// beside the capture (INTENTIC_QUEUE_CAPTURE_DIR): `start end pid` in /proc/uptime centiseconds, end 0 while it lasts, and
// a note. A hold for a person's answer is the same kind of wait, so it writes the same record: the ask comes back as its
// answer, not as a job to wait on. Written whole under a temporary name and renamed, never through a planted link; any
// failure only leaves the clock running, as before.
const uptimeCs = () => {
    try {
        return Math.round(Number(readFileSync("/proc/uptime", "utf8").split(" ")[0]) * 100);
    } catch {
        // no /proc/uptime, no monotonic clock to record the hold by; the soft timeout counts it, as before
        return undefined;
    }
};
export const holdRecord = (command) => {
    const dir = process.env.INTENTIC_QUEUE_CAPTURE_DIR;
    const start = uptimeCs();
    if (dir === undefined || dir === "" || start === undefined) {
        return () => undefined;
    }
    const put = (end) => {
        try {
            mkdirSync(dir, { recursive: true });
            if (lstatSync(dir).isSymbolicLink()) {
                return;
            }
            const tmp = join(dir, `.tmp.hold.${process.pid}`);
            // allow(primitive-tiers): this CLI runs from /usr/local/bin with node's builtins alone, where @intentic/base is not installed
            writeFileSync(tmp, `${start} ${end} ${process.pid}\nwaiting for a person to answer ${command}\n`, { flag: "w", mode: 0o600 });
            renameSync(tmp, join(dir, `wait.${process.pid}`));
        } catch {
            // an unwritable capture leaves the soft timeout counting the hold, as it did before
        }
    };
    put(0);
    return () => put(uptimeCs() ?? start);
};

// Raises one ask and exits by how it came back: prints the daemon's sentence, and the need's id when one is open.
// `follow`, where a command has more to say about what the answer means for it, gives one more line for the answer
// (the empty string for none).
export const raise = async (command, ask, flags, follow = () => "") => {
    const why = flags.why === undefined || flags.why === "" ? {} : { why: flags.why };
    const wait = waitOf(command, flags.wait);
    await raiseAt(command, "/needs/ask", { ask, ...why, ...(wait === undefined ? {} : { wait }) }, follow);
};

// The same for a route of its own that answers a raised need (`/stack-grants/request`): posts `body` to `path`.
export const raiseAt = async (command, path, body, follow = () => "") => {
    const held = holdRecord(command);
    const { status, text } = await call(command, "POST", path, JSON.stringify(body)).finally(held);
    if (status < 200 || status >= 300) {
        return die(command, refusalOf(text));
    }
    const answer = JSON.parse(text);
    if (!["met", "open", "refused"].includes(answer?.state) || typeof answer?.message !== "string") {
        return die(command, "unreadable answer from the daemon: expected a need verdict and message");
    }
    process.stdout.write(`${answer.message}\n`);
    const more = follow(answer);
    if (more !== "") {
        process.stdout.write(`${more}\n`);
    }
    process.exit(answer.state === "met" ? 0 : answer.state === "open" ? EXIT_OPEN : 1);
};
