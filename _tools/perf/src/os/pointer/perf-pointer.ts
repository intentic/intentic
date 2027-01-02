import { spawn } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, loadavg, release } from "node:os";
import { closeHands, desktop, ElementRefs, FrameLog } from "@intentic/desktop-automation";
import { screenTools } from "@intentic/desktop-automation/screen-tools";
import { type Bench, NotOffered, SCENARIOS, type Scenario, type Try } from "./scenarios.js";
import { type Report, type Result, summarize, table } from "./summary.js";
import { waylandTarget } from "./target-wayland.js";
import { x11Target } from "./target-x11.js";

const USAGE = `perf:pointer [--only a,b] [--runs <n>] [--hands <command>] [--person <command>] [--label <name>] [--json <file>] [--before <file>]

  Points, clicks, drags, scrolls and makes gestures as an agent does, on a target that fills every screen, and says how long
  each took and how often it missed. On Intentic OS, on any other wlroots desktop, and on X11. The pointer is its own
  meanwhile: nobody should be at the computer.

  --only <names>    only these
  --runs <n>        this many tries of each, instead of each one's own number
  --hands <command> the program that lends a pointer on Intentic OS ("ic os hands")
  --person <command> holds a button of a mouse of the computer's own down for half a second, and says "down" once it is:
                    "python3 hold-button.py" where /dev/uinput may be written
  --label <name>    what the table calls this run ("after")
  --json <file>     writes the report there, for a later --before
  --before <file>   shows an earlier report beside this one

${SCENARIOS.map(({ name, about, runs }) => `    ${name.padEnd(16)} ${String(runs).padStart(4)}×  ${about}`).join("\n")}
`;

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
    const index = args.indexOf(name);
    return index === -1 ? undefined : args[index + 1];
};
if (args.includes("--help")) {
    process.stdout.write(USAGE);
    process.exit(0);
}
const hands = (flag("--hands") ?? "ic os hands").split(" ");

// The first tries start the helper, open the sockets and warm the code, which a call in the middle of an agent's work does not.
const WARM_UPS = 10;
const WARM_MS = 2_000;

const open = () => desktop({ hands });

// The part of this program that is killed: a drag, and nothing else.
if (args[0] === "--drag") {
    const [fromX = 0, fromY = 0, toX = 0, toY = 0] = args.slice(1, 5).map(Number);
    await open().drag([
        { x: fromX, y: fromY },
        { x: toX, y: toY },
    ]);
    process.exit(0);
}

// The processes another one started, by what Linux says of every process.
const childrenOf = (parent: number): number[] =>
    readdirSync("/proc")
        .filter((name) => /^\d+$/.test(name))
        .map(Number)
        .filter((pid) => {
            try {
                return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]?.split(" ")[1] === String(parent);
            } catch {
                // it ended meanwhile
                return false;
            }
        });

const apart: Bench["apart"] = (from, to) => {
    // Run from source, this program is bun's first argument; built into one file, it is the program itself.
    const self = import.meta.path.startsWith("/$bunfs/") ? [] : [import.meta.path];
    const child = spawn(
        process.execPath,
        [...process.execArgv, ...self, "--drag", ...[from.x, from.y, to.x, to.y].map(String), "--hands", hands.join(" ")],
        { stdio: "ignore" },
    );
    return {
        agent: () => void child.kill("SIGKILL"),
        helper: () => {
            const helpers = child.pid === undefined ? [] : childrenOf(child.pid);
            for (const pid of helpers) {
                process.kill(pid, "SIGKILL");
            }
            return helpers.length > 0;
        },
    };
};

const [hold, ...holdArgs] = flag("--person")?.split(" ") ?? [];
const person: Bench["person"] =
    hold === undefined
        ? undefined
        : async () => {
              const child = spawn(hold, holdArgs, { stdio: ["ignore", "pipe", "inherit"] });
              const up = new Promise<void>((resolve, reject) => {
                  child.once("error", reject);
                  child.once("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${hold} ended with ${code}`))));
              });
              await Promise.race([new Promise((resolve) => child.stdout.once("data", resolve)), up]);
              return { up };
          };

const measure = async (scenario: Scenario, bench: Bench, runs: number): Promise<Result> => {
    const tries: Try[] = [];
    try {
        const began = performance.now();
        for (let warm = 0; warm < Math.min(WARM_UPS, runs) && performance.now() - began < WARM_MS; warm += 1) {
            await scenario.once(bench);
        }
        for (let run = 0; run < runs; run += 1) {
            tries.push(await scenario.once(bench));
        }
    } catch (error) {
        if (!(error instanceof NotOffered)) {
            throw error;
        }
        return { runs: 0, failures: 0, notOffered: error.message };
    }
    return summarize(tries);
};

const wayland = process.env["WAYLAND_DISPLAY"] !== undefined;
const screen = open();
const target = await (wayland ? waylandTarget(process.env, await screen.frame()) : x11Target(process.env));
const frames = new FrameLog();
const tool = screenTools<undefined>(
    {
        open: async () => ({ screen }),
        frames,
        refs: new ElementRefs(),
        pointerTool: "input",
        place: "this computer",
        displays: true,
        readsClipboard: false,
    },
    { drive: () => undefined },
).pointer;
const bench: Bench = { target, screen, frames, tool, apart, person };

const only = flag("--only")?.split(",");
const chosen = SCENARIOS.filter(({ name }) => only?.includes(name) ?? true);
const results: Record<string, Result> = {};
for (const scenario of chosen) {
    results[scenario.name] = await measure(scenario, bench, Number(flag("--runs") ?? scenario.runs));
    process.stderr.write(`  ${scenario.name}: ${JSON.stringify(results[scenario.name])}\n`);
}
target.close();
closeHands();

const report: Report = {
    label: flag("--label") ?? "after",
    where: {
        cpu: cpus()[0]?.model.trim() ?? "unknown",
        system: `${process.platform} ${release()}`,
        load: loadavg()
            .map((load) => load.toFixed(2))
            .join(" "),
        desktop: wayland ? "wayland" : "x11",
        screens: target.screens.map(({ name, x, y, width, height }) => `${name} ${width}×${height} at ${x},${y}`).join("; "),
    },
    results,
};
const jsonFile = flag("--json");
if (jsonFile !== undefined) {
    writeFileSync(jsonFile, `${JSON.stringify(report, undefined, 4)}\n`);
}
const beforeFile = flag("--before");
// SAFETY: a report this program wrote, named by whoever runs it.
const before = beforeFile === undefined ? undefined : (JSON.parse(readFileSync(beforeFile, "utf8")) as Report);
process.stdout.write(
    `${Object.entries(report.where)
        .map(([what, value]) => `${what}: ${value}`)
        .join("\n")}\n\n${table(report, before, Object.fromEntries(SCENARIOS.map(({ name, about }) => [name, about])))}\n`,
);
process.exit(0);
