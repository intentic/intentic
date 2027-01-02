import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, hostname, loadavg, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Keeper, readHistory } from "@intentic/desktop-automation/history";
import { cpuMsOf, memoryOf } from "./process.js";
import { readingOf, type Run } from "./readings.js";
import { openStage, type Size } from "./stage.js";

// What keeping the last five minutes of the screen costs, and whether an error that flashed up is found in them.

const USAGE = `perf:screen-history --sway <program> --ic <program> [--screens 1920x1080] [--seconds <n>] [--flashes <n>]

  Runs \`ic os past keep\` beside Intentic OS's sway without a monitor, and a page that stands still, is typed into, is
  scrolled, and plays something that fills the screen. Of each: the processor time the keeper and sway take, in percent
  of one processor, what sway takes without it, the keeper's memory, and what it keeps of the screen. Then the page shows
  an error for a moment, --flashes times (30) and a third as often beside a film, and the list an agent is given has to have it.
`;

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
    const at = args.indexOf(name);
    return at === -1 ? undefined : args[at + 1];
};
const [sway, ic] = [flag("--sway"), flag("--ic")];
if (sway === undefined || ic === undefined) {
    process.stdout.write(USAGE);
    process.exit(2);
}
const seconds = Number(flag("--seconds") ?? 20);
const flashes = Number(flag("--flashes") ?? 30);
const screens: Size[] = (flag("--screens") ?? "1920x1080").split(",").map((said) => {
    const [width = 1920, height = 1080, scale = 1] = said.split(/[x@]/).map(Number);
    return { width, height, scale };
});

const root = mkdtempSync(join(tmpdir(), "perf-history-"));
for (const [file, said] of [
    ["usr/lib/intentic-os/release.json", { edition: "desktop" }],
    ["etc/intentic/os.json", { screenHistory: true }],
] as const) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), JSON.stringify(said));
}

const stage = await openStage("sway", sway, screens, false);
// What the page does, and how it stops.
const DOING: readonly { readonly name: string; readonly every: number; readonly line: string }[] = [
    { name: "stands still", every: 1_000, line: "0" },
    { name: "is typed into", every: 120, line: "stage.types()" },
    { name: "is scrolled", every: 50, line: "stage.scrolls()" },
    { name: "plays a film", every: 0, line: "stage.plays(true)" },
    { name: "is all a game", every: 0, line: "stage.plays(true, true)" },
];

const during = async (pids: readonly number[], doing: (typeof DOING)[number]): Promise<number[]> => {
    await stage.page("stage.clear()");
    await sleep(1_500);
    const before = pids.map(cpuMsOf);
    const from = Date.now();
    if (doing.every === 0) {
        await stage.page(doing.line);
    }
    while (Date.now() - from < seconds * 1_000) {
        if (doing.every > 0) {
            await stage.page(doing.line);
        }
        await sleep(doing.every === 0 ? 500 : doing.every);
    }
    const took = Date.now() - from;
    return pids.map((pid, at) => ((cpuMsOf(pid) - (before[at] ?? 0)) / took) * 100);
};

const server = stage.server ?? 0;
try {
    process.stdout.write(`${screens.map(({ width, height, scale }) => `${width}x${height}@${scale}`).join(",")} on ${hostname()}, ${cpus().length} × ${cpus()[0]?.model ?? "?"}, load ${loadavg()[0]?.toFixed(1) ?? "?"}, ${seconds} s each\n`);
    const without = new Map<string, number>();
    for (const doing of DOING) {
        without.set(doing.name, (await during([server], doing))[0] ?? 0);
    }
    const keeper = new Keeper([resolve(ic), "os", "past", "keep"], { ...stage.env, INTENTIC_OS_ROOT: root });
    const why = await keeper.unavailable();
    if (why !== undefined) {
        throw new Error(why);
    }
    const pid = Number(readFileSync(join("/proc", String(process.pid), "task", String(process.pid), "children"), "utf8").trim().split(" ").at(-1));
    process.stdout.write("the page          keeper %   sway %  sway without  memory MiB  kept MiB  moments\n");
    for (const doing of DOING) {
        const began = (await keeper.past()).moments.length;
        const [own = 0, its = 0] = await during([pid, server], doing);
        const past = await keeper.past();
        process.stdout.write(
            `${doing.name.padEnd(16)} ${own.toFixed(2).padStart(9)} ${its.toFixed(2).padStart(8)} ${(without.get(doing.name) ?? 0).toFixed(2).padStart(13)} ${(memoryOf(pid) / 2 ** 20).toFixed(1).padStart(11)} ${(past.size / 2 ** 20).toFixed(1).padStart(9)} ${String(past.moments.length - began).padStart(8)}\n`,
        );
    }
    // An error that came and went, `gapMs` after the one before: whether the list of that time has it as one.
    const reads: Run[] = [];
    const flash = async (forMs: number, gapMs: number): Promise<number | undefined> => {
        const shown = Date.now();
        await stage.page(`stage.error(${1_000 + reads.length}, 0, ${forMs})`);
        await sleep(forMs + gapMs);
        const from = Date.now();
        const answer = await readHistory(keeper, { from: Math.ceil((Date.now() - shown) / 1_000) });
        const list = answer.content.map((part) => (typeof part === "object" && part !== null && "text" in part ? String(part.text) : "")).join("\n");
        reads.push({ ms: Date.now() - from, bytes: JSON.stringify(answer).length, tokens: 0 });
        return /was as before after/.test(list) ? undefined : forMs;
    };
    const flashesOf = async (what: string, count: number, forMsOf: (at: number) => number, gapMs: number): Promise<void> => {
        const missed: number[] = [];
        for (let at = 0; at < count; at += 1) {
            const forMs = forMsOf(at);
            if ((await flash(forMs, gapMs)) !== undefined) {
                missed.push(forMs);
            }
        }
        process.stdout.write(`${what}: found ${count - missed.length} of ${count}${missed.length === 0 ? "" : `, missed after ${missed.join(", ")} ms`}\n`);
    };
    await stage.page("stage.clear()");
    // Until the keeper knows that nothing fills the screen any more.
    await sleep(6_000);
    await flashesOf("an error for 0.4 to 1.6 s", flashes, (at) => 400 + (at % 4) * 400, 1_600);
    await stage.page("stage.plays(true)");
    await flashesOf("the same beside a film in a window", Math.ceil(flashes / 3), (at) => 400 + (at % 4) * 400, 1_600);
    const { p50, p95 } = readingOf(reads);
    process.stdout.write(`the list with its picture takes ${p50} ms (p95 ${p95}), ${Math.round(reads.reduce((all, { bytes }) => all + bytes, 0) / reads.length / 1_024)} KB\n`);
    keeper.close();
} finally {
    await stage.close();
    rmSync(root, { recursive: true, force: true });
}
