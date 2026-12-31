#!/usr/bin/env node
// One sitting at the Windows PC nobody has used yet, run from this sandbox: CI moves off the computer that holds the VM,
// the VM goes back to its clean state, and its screen opens on the sandbox's desktop. docs/ops/onboarding-vm.md says how to use it.
//
//   session.mjs start [--keep] [--hours <n>] [--no-screen]   until stopped; --keep goes on where the VM was left
//   session.mjs stop | status
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const VM_HOST = { device: "omen", folder: "C:\\Users\\radar\\intentic-onboarding", shell: "C:\\Program Files\\PowerShell\\7\\pwsh.exe" };
const STANDBY = { device: "radarsu-worker", script: "/home/radarsu/ci-standby/standby-runners.sh" };
// unattend.xml has the same two.
const SIGN_IN = { user: "tester", password: "onboarding" };
const RDP_PORT = 3389;
const LOCAL_PORT = 33_890;
// The longest heavy job runs for about twenty minutes, and a release's for thirty.
const ROOM_WITHIN_MS = 60 * 60_000;
const ROOM_POLL_MS = 20_000;
// A computer busy with its last jobs does not answer every time.
const ROOM_MISSES = 5;
// The standby outlives omen's own way back, so the two never both stand down.
const STANDBY_EXTRA_MINUTES = 15;

const say = (line) => console.log(`onboarding: ${line}`);

const here = (file) => fileURLToPath(new URL(file, import.meta.url));

/** Runs `file` and hands back what it printed; `echo` prints it as it comes too. */
const run = (file, args, { echo = false } = {}) =>
    new Promise((resolve, reject) => {
        const child = spawn(file, args, { stdio: ["ignore", "pipe", "pipe"] });
        let out = "";
        for (const stream of [child.stdout, child.stderr]) {
            stream.setEncoding("utf8");
            stream.on("data", (text) => {
                out += text;
                if (echo) {
                    process.stdout.write(text);
                }
            });
        }
        child.on("error", reject);
        child.on("close", (code) => resolve({ code, out }));
    });

/** What a followed program printed and how it ended, out of `devices attach`, which marks its own lines with ▸ and ■. */
export const readRun = (text) => {
    const lines = text.split(/\r?\n/u);
    const code = lines.map((line) => /^■ .* exited with code (-?\d+)/u.exec(line)?.[1]).find((found) => found !== undefined);
    const printed = lines.filter((line) => line.trim() !== "" && !/^(?:▸|■|\s+Ctrl\+C )/u.test(line));
    return { code: code === undefined ? undefined : Number(code), printed };
};

/** The run id in what `devices start` says, whether the program is still going or ended at once. */
export const runIdOf = (text) => /^Started \S+ as (\S+) /mu.exec(text)?.[1] ?? /^\S+ \((\S+)\) exited with code/mu.exec(text)?.[1];

/** The VM's address in what host.ps1 says once it has started it, and what else it said. */
export const readStart = (lines) => {
    const said = lines.map((line) => /^onboarding-vm: (.*)$/u.exec(line)?.[1]).filter((line) => line !== undefined);
    const found = said.map((line) => /^address (\S+)$/u.exec(line)?.[1]);
    return { address: found.find((one) => one !== undefined), notes: said.filter((_, at) => found[at] === undefined) };
};

/** The `<address>:<port>` that answers on `port` here, out of `devices reach --list`. Closing it takes that name. */
export const reachedOn = (list, port) => new RegExp(`^(\\S+) through \\S+ → http://127\\.0\\.0\\.1:${port}\\b`, "mu").exec(list)?.[1];

const closeReach = async () => {
    const target = reachedOn((await run("devices", ["reach", "--list"])).out, LOCAL_PORT);
    if (target !== undefined) {
        await run("devices", ["reach", VM_HOST.device, target, "--off"]);
    }
};

const copy = async (file, device, to) => {
    const { code, out } = await run("devices", ["copy", file, `${device}:${to}`, "--overwrite"]);
    if (code !== 0) {
        throw new Error(`could not copy to ${device}: ${out.trim()}`);
    }
};

/** Starts a program on a computer and leaves it to run. */
const startThere = async (device, program, args, name) => {
    const { out } = await run("devices", ["start", device, program, "--name", name, "--", ...args]);
    const id = runIdOf(out);
    if (id === undefined) {
        throw new Error(`${name} did not start on ${device}: ${out.trim()}`);
    }
    return id;
};

/** Runs a program on a computer to its end. Fails with its own last words when it did. */
const runThere = async (device, program, args, name) => {
    const id = await startThere(device, program, args, name);
    const { code, printed } = readRun((await run("devices", ["attach", id, "--device", device])).out);
    if (code !== 0) {
        throw new Error(`${name} on ${device} ended with ${code ?? "no exit code"}:\n${printed.slice(-8).join("\n")}`);
    }
    return printed;
};

const hostArgs = (action, more = []) => ["-NoProfile", "-File", `${VM_HOST.folder}\\tool\\host.ps1`, action, ...more];
const host = (action, more) => runThere(VM_HOST.device, VM_HOST.shell, hostArgs(action, more), `onboarding-${action}`);
const standby = (...args) => runThere(STANDBY.device, "/bin/bash", [STANDBY.script, ...args], `standby-${args[0]}`);

const sendScripts = async () => {
    for (const file of ["host.ps1", "unattend.xml", "../../ci/wsl-workers.sh"]) {
        await copy(here(file), VM_HOST.device, `${VM_HOST.folder.replaceAll("\\", "/")}/tool/${file.split("/").at(-1)}`);
    }
    await copy(here("../../ci/standby-runners.sh"), STANDBY.device, STANDBY.script);
};

const vmStatus = async () => JSON.parse((await host("status")).findLast((line) => line.startsWith("{")));

const waitForRoom = async () => {
    const deadline = Date.now() + ROOM_WITHIN_MS;
    let said;
    let missed = 0;
    for (;;) {
        const status = await vmStatus().catch((error) => {
            missed += 1;
            if (missed >= ROOM_MISSES) {
                throw error;
            }
        });
        if (status === undefined) {
            await delay(ROOM_POLL_MS);
            continue;
        }
        missed = 0;
        // A VM that runs has its memory already, and with no job left host.ps1 clears WSL's file cache before it starts one.
        if (status.state === "Running" || status.ciJobs === 0) {
            return;
        }
        if (status.ciJobs !== said) {
            say(`${VM_HOST.device} finishes ${status.ciJobs} CI job(s) first`);
            said = status.ciJobs;
        }
        if (Date.now() > deadline) {
            throw new Error(`${VM_HOST.device} was still running CI jobs after ${ROOM_WITHIN_MS / 60_000} minutes`);
        }
        await delay(ROOM_POLL_MS);
    }
};

/** Undoes a session in the order that keeps CI covered: omen's workers are back before the standby stands down. */
const stop = async () => {
    const failed = [];
    const steps = [
        ["the VM is off", () => host("stop")],
        [`${VM_HOST.device} takes CI jobs again`, () => host("resume-ci")],
        [`${STANDBY.device} stops once its jobs end`, () => standby("drain")],
    ];
    for (const [done, step] of steps) {
        try {
            await step();
            say(done);
        } catch (error) {
            failed.push(error.message);
            // The standby keeps going when omen's workers did not come back.
            if (step === steps[1][1]) {
                break;
            }
        }
    }
    await closeReach();
    if (failed.length > 0) {
        throw new Error(failed.join("\n"));
    }
};

const desktopDisplay = () => {
    const number = readdirSync("/tmp")
        .map((name) => /^\.intentic-desktop-(\d+)$/u.exec(name)?.[1])
        .find((found) => found !== undefined && existsSync(`/tmp/.X11-unix/X${found}`));
    return number === undefined ? undefined : `:${number}`;
};

/** Shows the VM until `signal` ends it. Windows drops the connection at each restart, which is part of the onboarding. */
const showScreen = async (address, signal) => {
    const folder = mkdtempSync(join(tmpdir(), "onboarding-vm-"));
    const file = join(folder, "rdp.args");
    const lines = [`/v:127.0.0.1:${LOCAL_PORT}`, `/u:${SIGN_IN.user}`, `/p:${SIGN_IN.password}`, "/cert:ignore", "/size:1280x800", "-decorations", "+clipboard", "-grab-keyboard", "/gfx", "/title:New PC"];
    writeFileSync(file, `${lines.join("\n")}\n`, { mode: 0o600 });
    try {
        let reached;
        let current = address;
        while (!signal.aborted) {
            if (current !== undefined && current !== reached) {
                await closeReach();
                const { code, out } = await run("devices", ["reach", VM_HOST.device, `${current}:${RDP_PORT}`, "--as", String(LOCAL_PORT)]);
                if (code !== 0) {
                    throw new Error(`cannot reach the VM's screen: ${out.trim()}`);
                }
                reached = current;
            }
            const display = desktopDisplay();
            if (display === undefined) {
                say("this sandbox's desktop is not running: open it, and the VM's screen appears there");
                await delay(5_000);
                continue;
            }
            const viewer = spawn("xfreerdp3", [`/args-from:${file}`], { stdio: "ignore", env: { ...process.env, DISPLAY: display } });
            const end = () => viewer.kill();
            signal.addEventListener("abort", end, { once: true });
            await new Promise((resolve) => viewer.on("close", resolve).on("error", resolve));
            signal.removeEventListener("abort", end);
            if (!signal.aborted) {
                await delay(3_000);
                current = (await vmStatus()).address ?? current;
            }
        }
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
};

const start = async ({ keep, hours, screen }) => {
    const ended = new AbortController();
    const minutes = Math.round(hours * 60);
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
        process.once(signal, () => ended.abort());
    }
    await sendScripts();
    const before = await vmStatus();
    if (!before.clean) {
        throw new Error("the VM has no clean state yet: docs/ops/onboarding-vm.md says how it is built");
    }
    try {
        say(`${STANDBY.device} takes over CI`);
        for (const line of await standby("start", String(minutes + STANDBY_EXTRA_MINUTES))) {
            say(line.replace(/^standby-runners: /u, ""));
        }
        await host("pause-ci", ["-Minutes", String(minutes)]);
        await waitForRoom();
        ended.signal.throwIfAborted();
        say(keep ? "starting the VM as it was left" : "putting the VM back to a PC nobody has used");
        const { address, notes } = readStart(await host(keep ? "start" : "fresh"));
        await startThere(VM_HOST.device, VM_HOST.shell, hostArgs("expire", ["-Minutes", String(minutes)]), "onboarding-expire");
        say(`ready at ${address}, for ${hours} hours at most. Sign-in: ${SIGN_IN.user} / ${SIGN_IN.password}`);
        for (const note of notes) {
            say(note);
        }
        if (!screen) {
            return;
        }
        say("its screen is on this sandbox's desktop. Stop this to end the session.");
        await showScreen(address, ended.signal);
    } catch (error) {
        if (!ended.signal.aborted) {
            await stop().catch((failure) => say(failure.message));
            throw error;
        }
    }
    await stop();
};

const main = async () => {
    const { positionals, values } = parseArgs({
        allowPositionals: true,
        options: { keep: { type: "boolean", default: false }, hours: { type: "string", default: "4" }, "no-screen": { type: "boolean", default: false } },
    });
    const hours = Number(values.hours);
    if (!(hours > 0 && hours <= 12)) {
        throw new Error("--hours is a number up to 12");
    }
    switch (positionals[0]) {
        case "start":
            return await start({ keep: values.keep, hours, screen: !values["no-screen"] });
        case "stop":
            return await stop();
        case "status":
            await sendScripts();
            console.log(JSON.stringify(await vmStatus()));
            console.log((await standby("status")).join("\n"));
            return undefined;
        default:
            throw new Error("usage: session.mjs start [--keep] [--hours <n>] [--no-screen] | stop | status");
    }
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    await main().catch((error) => {
        console.error(`onboarding: ${error.message}`);
        process.exitCode = 1;
    });
}
