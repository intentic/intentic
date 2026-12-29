#!/usr/bin/env -S node --experimental-transform-types
// What each native helper is worth beside the TypeScript it stands in for, on this machine:
//
//   bash native/build.sh && pnpm build && quiet -- node --experimental-transform-types native/bench.mjs [name]…
//
// Names: pane-log, shell, ports, priority, ansi, privacy; all of them when none is given. The TypeScript runs from source
// here, except the pane log, a process of its own whose memory is measured: that one is dist's.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const here = import.meta.dirname;
const built = (name) => join(here, "build", name);
const root = await mkdtemp(join(tmpdir(), "native-bench-"));

// node reads the TypeScript itself; what it does not do is find `./x.js` as `./x.ts`, or this workspace's source condition.
registerHooks({
    resolve: (specifier, context, next) => {
        const source = specifier.startsWith(".") && specifier.endsWith(".js") ? new URL(specifier.replace(/\.js$/, ".ts"), context.parentURL) : undefined;
        return source !== undefined && existsSync(fileURLToPath(source))
            ? next(source.href, context)
            : next(specifier, { ...context, conditions: ["@intentic/src", ...context.conditions] });
    },
});

const loading = { exports: {} };
process.dlopen(loading, built("intentic_accel.node"));
const accel = loading.exports;

const measure = join(root, "measure");
await run("/usr/bin/gcc", ["-O2", "-o", measure, join(here, "tests/measure.c")]);
const measured = async (runs, input, ...command) => {
    const [median, fastest, peak, anonymous] = (await run(measure, [String(runs), input, ...command])).stdout.trim().split(" ").map(Number);
    return { "median ms": median, "fastest ms": fastest, "peak MB": +(peak / 1024).toFixed(1), "anonymous MB": +(anonymous / 1024).toFixed(1) };
};

const medianOf = async (turns, work) => {
    const took = [];
    for (let turn = 0; turn < turns; turn++) {
        const from = process.hrtime.bigint();
        await work(); // one at a time, or each would be timed waiting for the others
        took.push(Number(process.hrtime.bigint() - from) / 1e6);
    }
    return took.sort((a, b) => a - b)[turns >> 1];
};
const against = (script, native) => ({ "TypeScript ms": +script.toFixed(4), "native ms": +native.toFixed(4), times: +(script / native).toFixed(1) });

// What a build prints: coloured, some of it wide, a line redrawn now and then.
const colouredLog = (bytes) => {
    const lines = [];
    for (let at = 0, size = 0; size < bytes; at++) {
        const line =
            at % 97 === 0
                ? `\r\x1b[2K\x1b[1;34m⠋\x1b[0m building ${at}%\r\x1b[2K`
                : `\x1b[32m✔\x1b[39m \x1b[2msrc/module-${at % 1000}/file-${at}.ts\x1b[22m \x1b[33m${at % 500}ms\x1b[39m ${"token ".repeat(at % 17)}\x1b[36m${at % 5 === 0 ? "żółć 日本" : "done"}\x1b[0m\r\n`;
        lines.push(line);
        size += Buffer.byteLength(line);
    }
    return Buffer.from(lines.join("")).subarray(0, bytes);
};

const benches = {
    "pane-log": async () => {
        const input = join(root, "pane.raw");
        await writeFile(input, colouredLog(20_000_000));
        const script = join(here, "../dist/logs/pane-log-clean.js");
        const flags = ["--max-semi-space-size=1", "--optimize-for-size"]; // the script's own first line
        const rows = {
            "20 MB, native": await measured(9, input, built("pane-log-clean"), join(root, "native.log")),
            "idle, native": await measured(21, "/dev/null", built("pane-log-clean"), join(root, "idle.log")),
        };
        if (existsSync(script)) {
            rows["20 MB, TypeScript"] = await measured(3, input, process.execPath, ...flags, script, join(root, "script.log"));
            rows["idle, TypeScript"] = await measured(5, "/dev/null", process.execPath, ...flags, script, join(root, "idle.log"));
            rows["20 MB, native"].same = (await readFile(join(root, "native.log"))).equals(await readFile(join(root, "script.log")));
        }
        return rows;
    },

    shell: async () => {
        const { shellScript } = await import("../src/runtimes/opencode/shell/opencode-shell-script.ts");
        const socket = join(root, "shell.sock");
        const server = createServer((request, response) => {
            request.resume().on("end", () => {
                const reply = request.url === "/prepare" ? { argv: ["/bin/true"], masked: false, run: "r" } : {};
                response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply));
            });
        });
        await new Promise((settle) => server.listen(socket, settle));
        const script = join(root, "script");
        await writeFile(script, shellScript(socket, process.execPath), { mode: 0o755 });
        const native = join(root, "bash");
        await copyFile(built("opencode-shell"), native);
        const rows = { "/bin/true alone": await measured(101, "/dev/null", "/bin/true") };
        delete process.env.OPENCODE_SESSION_ID;
        rows["no session, TypeScript"] = await measured(21, "/dev/null", script, "-c", ":");
        rows["no session, native"] = await measured(101, "/dev/null", native, "-c", ":");
        rows["no session, bash alone"] = await measured(101, "/dev/null", "/bin/bash", "-c", ":");
        process.env.OPENCODE_SESSION_ID = "ses_bench";
        rows["a prepared /bin/true, TypeScript"] = await measured(21, "/dev/null", script, "-c", ":");
        rows["a prepared /bin/true, native"] = await measured(101, "/dev/null", native, "-c", ":");
        delete process.env.OPENCODE_SESSION_ID;
        server.close();
        return rows;
    },

    // The scan as port-scan.ts makes it, with the addon and, from a view of /proc that is not called /proc, without.
    ports: async () => {
        const { listenerRows, socketHolders } = await import("../src/ports/port-scan.ts");
        const inodes = new Set((await listenerRows("/proc")).map((row) => row.inode));
        return {
            "listening sockets": against(await medianOf(200, () => listenerRows("/proc/.")), await medianOf(200, () => listenerRows("/proc"))),
            [`who holds ${inodes.size} of them, none known before`]: against(
                await medianOf(15, () => socketHolders("/proc/.")(inodes)),
                await medianOf(15, () => socketHolders("/proc")(inodes)),
            ),
        };
    },

    priority: async () => {
        const child = spawn("/bin/sleep", ["60"]);
        const row = against(
            await medianOf(50, () => run("ionice", ["-c", "2", "-n", "7", "-p", String(child.pid)])),
            await medianOf(1000, () => accel.setIoPriority(child.pid, 2, 7)),
        );
        child.kill();
        return { "one process, ionice and ioprio_set": row };
    },

    ansi: async () => {
        const { ANSI } = await import("@intentic/output-cleaners/cleaners");
        const log = colouredLog(1_000_000).toString();
        const rows = {};
        for (const size of [1_000, 16_000, 64_000, 250_000]) {
            const text = Buffer.from(log.slice(0, size)).toString();
            const turns = Math.max(50, Math.ceil(2e7 / size / 4));
            rows[`${size / 1000}k characters`] = against(await medianOf(turns, () => text.replaceAll(ANSI, "")), await medianOf(turns, () => accel.stripAnsi(text)));
        }
        return rows;
    },

    // Every detector on every text beside only those the mask leaves, as detect.ts runs them.
    privacy: async () => {
        const { detectorCandidates } = await import("@intentic/privacy-detect");
        const { PERSONAL_DATA_CLASSES } = await import("@intentic/sandbox-contract/schemas/privacy");
        const code = (await Promise.all(["ports/port-scan.ts", "logs/log-files.ts", "workload/workload-class.ts"].map((name) => readFile(join(here, "../src", name), "utf8")))).join("\n");
        const texts = { code, "a build's log": colouredLog(200_000).toString().replaceAll(/\x1b\[[\d;]*m/g, ""), "a lowercase listing": "src/node_modules/some/deep/path.js\n".repeat(3_000), "one short line": "npm warn deprecated inflight@1.0.6: this module is not supported" }; // prettier-ignore
        const classes = new Set(PERSONAL_DATA_CLASSES);
        // The first call decides whether the addon is used, so the two are two copies of the module.
        const { dlopen } = process;
        process.dlopen = () => {
            throw new Error("not for this copy");
        };
        const plain = await import(`${import.meta.resolve("@intentic/privacy-detect")}?plain`);
        plain.detectorCandidates("x", { classes });
        process.dlopen = dlopen;
        const rows = {};
        for (const [name, text] of Object.entries(texts)) {
            const turns = text.length > 1_000 ? 40 : 2_000;
            rows[`${name}, ${text.length} characters`] = {
                ...against(await medianOf(turns, () => plain.detectorCandidates(text, { classes })), await medianOf(turns, () => detectorCandidates(text, { classes }))),
                "mask ms": +(await medianOf(turns, () => accel.piiMask(text))).toFixed(4),
            };
        }
        return rows;
    },
};

const sizes = {};
for (const name of ["pane-log-clean", "opencode-shell", "intentic_accel.node"]) {
    sizes[name] = { bytes: (await stat(built(name))).size };
}
console.table(sizes);
const wanted = process.argv.slice(2);
try {
    for (const [name, bench] of Object.entries(benches)) {
        if (wanted.length === 0 || wanted.includes(name)) {
            console.log(`\n${name}`);
            console.table(await bench());
        }
    }
} finally {
    await rm(root, { recursive: true, force: true });
}
