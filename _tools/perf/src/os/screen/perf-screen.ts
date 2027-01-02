import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, hostname, loadavg } from "node:os";
import { dirname, resolve } from "node:path";
import { closeHands, closeSway, closeX11, desktop } from "@intentic/desktop-automation";
import { OPERATIONS, seatOn } from "./operations.js";
import { type Reading, readingOf, type Run, tableOf } from "./readings.js";
import { type Kind, openStage, type Size } from "./stage.js";

// Run from source by bun, like the sandbox's: what it measures is the agent's own code, as this checkout has it.

const USAGE = `perf:screen [--on sway|x11|here] [--screens 1920x1080,3840x2160@2] [--runs <n>] [--only a,b]
            [--sway <program>] [--ic <program>] [--os-root <dir>] [--no-hands] [--json <file>] [--against <file>]

  Times every way an agent sees a screen, from the tool's call to its answer: p50, p95, failures, size, tokens. It never
  fails on a time; compare two builds on one machine in one sitting, with --json and --against.

  --on sway      Intentic OS's sway without a monitor, started for it (--sway, or sway on the PATH). Needs ic (--ic) for
                 \`ic os hands\`; --no-hands measures the way without it
  --os-root      what ic takes for Intentic OS's root, on a computer that is no Intentic OS
  --on x11       an X display of the kind a sandbox has, started for it
  --on here      the desktop this runs on, with the page's window on it. On Intentic OS it takes ic by itself
  --screens      the screens, width x height @ scale
  --runs         runs of the quickest operations (100); slow ones take a part of it

  operations:
${OPERATIONS.map(({ name, about }) => `    ${name.padEnd(20)} ${about}`).join("\n")}
`;

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
    const at = args.indexOf(name);
    return at === -1 ? undefined : args[at + 1];
};
const KINDS: readonly Kind[] = ["here", "sway", "x11"];
const kind = KINDS.find((one) => one === (flag("--on") ?? "x11"));
const only = flag("--only")?.split(",");
if (args.includes("--help") || kind === undefined || only?.some((name) => !OPERATIONS.some((operation) => operation.name === name)) === true) {
    process.stdout.write(USAGE);
    process.exit(args.includes("--help") ? 0 : 2);
}
const screens: Size[] = (flag("--screens") ?? (kind === "x11" ? "1280x800" : "1920x1080")).split(",").map((said) => {
    const [width = 1920, height = 1080, scale = 1] = said.split(/[x@]/).map(Number);
    return { width, height, scale };
});
const runs = Number(flag("--runs") ?? 100);
const ic = flag("--ic") ?? (kind === "here" ? "/usr/bin/ic" : undefined);

// Read first: a run takes minutes, and a name that is wrong is better known before them.
const against = flag("--against");
// SAFETY: a file this program wrote, below.
const before = against === undefined ? undefined : (JSON.parse(readFileSync(against, "utf8")) as { measured: Record<string, Reading> }).measured;

const stage = await openStage(kind, flag("--sway") ?? "sway", screens);
const measured: Record<string, Reading> = {};
try {
    const hands = ic === undefined || args.includes("--no-hands") || kind === "x11" ? undefined : [resolve(ic), "os", "hands"];
    const screen = desktop({ env: { ...stage.env, ...(flag("--os-root") === undefined ? {} : { INTENTIC_OS_ROOT: flag("--os-root") }) }, ...(hands === undefined ? {} : { hands }) });
    const seat = seatOn(stage, screen);
    for (const operation of OPERATIONS.filter(({ name }) => only?.includes(name) ?? true)) {
        const done: Run[] = [];
        for (let at = -2; at < Math.max(5, Math.round(runs * operation.share)); at += 1) {
            await operation.before?.(seat);
            const run = await operation.run(seat);
            // the first two start what stays running, and compile what runs
            if (at >= 0) {
                done.push(run);
            }
        }
        await stage.page("stage.clear()");
        measured[operation.name] = readingOf(done);
        process.stderr.write(`  ${operation.name}\n`);
    }
} finally {
    closeHands();
    closeSway();
    closeX11();
    await stage.close();
}

process.stdout.write(`${kind} ${screens.map(({ width, height, scale }) => `${width}x${height}@${scale}`).join(",")} on ${hostname()}, ${cpus().length} × ${cpus()[0]?.model ?? "?"}, load ${loadavg()[0]?.toFixed(1) ?? "?"}\n`);
process.stdout.write(`${tableOf(measured, before)}\n`);
const json = flag("--json");
if (json !== undefined) {
    mkdirSync(dirname(resolve(json)), { recursive: true });
    writeFileSync(json, `${JSON.stringify({ kind, screens, at: new Date().toISOString(), measured }, null, 4)}\n`);
}
process.exit(0);
