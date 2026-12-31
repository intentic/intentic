import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { dirname, join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { heldImage, overlaidImage, partsEnv, removeAbandonedRuns, removeRun, versionIn } from "@intentic/testing/sandbox-box";
import { conclude, publish, recordingRefusal, rerecordOf, type Reading } from "../baseline.js";
import { SANDBOX_BUDGETS } from "./sandbox-budgets.js";
import { SANDBOX_SCENARIOS } from "./sandbox-scenarios.js";

// Run from source by bun, unlike the counting tracks: the throwaway sandboxes it shares with the fault suite
// (@intentic/testing/sandbox-box) are not built either.

const RELEASED = "ghcr.io/intentic/sandbox:stable";

const USAGE = `perf:sandbox [--image <ref>] [--checkout] [--parts <list>] [--only a,b] [--json <file>] [--update]

  Measures what a whole sandbox costs, in throwaway containers of one image: its memory, its CPU time, and how long it
  stops answering for. Fails only on a budget (src/sandbox/sandbox-budgets.ts); the diff against baselines/sandbox.json
  is a report. --update re-records it, in the record workflow only. One scenario runs at a time, about four minutes in all.

  --image <ref>    the sandbox image (${RELEASED}, or PERF_SANDBOX_IMAGE)
  --checkout       runs this checkout's built daemon and netd over the image's own, as a dev sandbox does
  --parts <list>   rebuilt parts of the daemon to switch: -name keeps one off, none all of them (or PERF_SANDBOX_PARTS)

  scenarios:
${SANDBOX_SCENARIOS.map(({ name, about }) => `    ${name.padEnd(12)} ${about}`).join("\n")}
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
const refusal = args.includes("--update") ? recordingRefusal(process.env, rerecordOf("sandbox")) : undefined;
if (refusal !== undefined) {
    process.stderr.write(refusal);
    process.exit(2);
}
const only = flag("--only")?.split(",");
const unknown = only?.filter((name) => !SANDBOX_SCENARIOS.some((scenario) => scenario.name === name)) ?? [];
if (unknown.length > 0) {
    process.stderr.write(`unknown scenario ${unknown.join(", ")}; have ${SANDBOX_SCENARIOS.map((scenario) => scenario.name).join(", ")}\n`);
    process.exit(2);
}
const image = flag("--image") ?? process.env["PERF_SANDBOX_IMAGE"] ?? RELEASED;
const parts = flag("--parts") ?? process.env["PERF_SANDBOX_PARTS"] ?? "";
const checkout = args.includes("--checkout");

const run = `perf-${randomBytes(3).toString("hex")}`;
// Each scenario is a run of its own to Docker: its sandboxes would go on using the machine the next one is measured on.
const runOf = (scenario: string): string => `${run}-${scenario}`;
const cleanUp = async (): Promise<void> => {
    for (const label of [...SANDBOX_SCENARIOS.map(({ name }) => runOf(name)), run]) {
        await removeRun(label);
    }
};
for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => void cleanUp().finally(() => process.exit(130)));
}

const measured: Record<string, Reading> = {};
let version = "";
try {
    await removeAbandonedRuns();
    const held = await heldImage(image);
    const measuredImage = checkout ? await overlaidImage(held, repoRoot(import.meta.dirname), run) : held;
    version = await versionIn(measuredImage, run);
    for (const { name, measure } of SANDBOX_SCENARIOS.filter((scenario) => only?.includes(scenario.name) ?? true)) {
        const since = Date.now();
        measured[name] = await measure({ image: measuredImage, run: runOf(name), env: partsEnv(parts) });
        await removeRun(runOf(name));
        process.stderr.write(`  ${name}: ${((Date.now() - since) / 1000).toFixed(0)}s\n`);
    }
} finally {
    await cleanUp();
}

const subject = `${image} (${version})${checkout ? " with this checkout's daemon" : ""}${parts === "" ? "" : `, parts: ${parts}`}`;
const jsonFile = flag("--json");
if (jsonFile !== undefined) {
    mkdirSync(dirname(jsonFile), { recursive: true });
    writeFileSync(jsonFile, `${JSON.stringify({ image, version, checkout, parts, measured }, undefined, 4)}\n`);
}
const outcome = conclude({
    path: join(import.meta.dirname, "..", "..", "baselines", "sandbox.json"),
    measured,
    host: { cpu: cpus()[0]?.model.trim() ?? "unknown", platform: `${process.platform}-${process.arch}`, sandbox: version },
    // Memory moves by a tenth with what V8 has collected when it is read, the times with whatever else the machine does.
    tolerance: (metric) => (metric.startsWith("memory.") ? 0.12 : 0.3),
    budgets: SANDBOX_BUDGETS,
    trial: parts !== "",
    update: args.includes("--update"),
    complete: only === undefined,
    binding: ["cpu", "platform"],
    rerecord: rerecordOf("sandbox"),
});
process.stdout.write(`${subject}\n\n${outcome.text}\n`);
publish(`perf:sandbox, ${subject}`, outcome);
process.exit(outcome.ok ? 0 : 1);
