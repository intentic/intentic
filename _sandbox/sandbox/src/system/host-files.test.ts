import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HISTORY_ROOT } from "@intentic/constants";
import { packageRoot } from "@intentic/constants/node";
import { logsRoot } from "../logs/log-files.js";
import { WORK_SIGNAL_PATH, workSignalBody } from "../workload/work-signal.js";
import { bootFailureDocument } from "./boot/boot-failure.js";
import { type ExitMarker, MARKER_FILE } from "./boot/restarts/boot-marker.js";
import { RESTART_ACTIONS, RESTART_INITIATORS, RESTART_SIDES, RestartIntentSchema } from "@intentic/sandbox-contract/schemas/restart-intent";
import { RESTART_INTENT_FILE } from "./boot/restarts/restart-record.js";
import { restartResumeDocument } from "./restart-resume.js";
import { updateOutcomeDocument, updatePreparingDocument } from "./updates/staged-update.js";
import { SLEEP_SOCKET_PATH } from "./sleep/sleep-socket.js";

// The files the host and this daemon share across the container's edge, spelled once here: `ic` writes some for the
// daemon to read and reads the rest, by path and field name, from Rust. golden/host-files.json is each one's path in
// the container and, for the ones whose shape is defined here, an example as JSON; ic's test
// (_hosts/ic/src/sandbox/host_files_tests.blood) holds its own paths, what it writes and what it reads to it. The update
// markers' shapes are the contract's, so their examples are its golden files. A change here that the committed file
// does not carry fails, naming the file; `INTENTIC_WRITE_GOLDEN=1` rewrites it, and ic's test then says whether ic still
// agrees.

const GOLDEN = join(packageRoot(import.meta.url), "golden", "host-files.json");

const AT = 1_791_240_330_000;

const files = {
    // ic writes it before a restart it makes, and the next boot reads it once (restart-resume.ts).
    restartResume: { path: join(HISTORY_ROOT, restartResumeDocument.path), example: restartResumeDocument.schema.parse({ askedAt: AT }) },
    // ic writes both; their examples are the contract's golden/update-outcome.json and golden/update-preparing.json.
    updateOutcome: { path: join(HISTORY_ROOT, updateOutcomeDocument.path) },
    updatePreparing: { path: join(HISTORY_ROOT, updatePreparingDocument.path) },
    // A boot that failed leaves it, and ic reads why a version it started never came up.
    bootFailure: {
        path: join(HISTORY_ROOT, bootFailureDocument.path),
        example: bootFailureDocument.schema.parse({
            at: AT,
            version: "1.400.0",
            error: "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'ssh2' imported from /opt/sandbox/dist/capabilities/credentials/ssh-keys.js\n    at Object.getPackageJSONURL (node:internal/modules/package_json_reader:331:9)",
            step: "Reading the configuration",
        }),
    },
    // Every boot claims it; ic counts daemon starts off `startedAt` and distinguishes container restarts with PID 1's start ticks.
    daemonExit: {
        path: join(logsRoot(HISTORY_ROOT), MARKER_FILE),
        example: { pid: 41, startTimeTicks: 1_208_311, state: "running", startedAt: AT, containerStartTicks: 1_000_000 } satisfies ExitMarker,
    },
    // Whoever is about to stop or restart the sandbox (ic, the device keeper, the desktop app, the daemon) writes it
    // first, and the next boot files it with how the previous run ended (restart-record.ts). The contract's
    // RestartIntentSchema is its one shape: the example is parsed by it, and the words a writer may use (who acts, what
    // it does, which side it runs on) are the contract's, which ic's host_files_tests.blood and the keeper's test hold their
    // writers to.
    restartIntent: {
        path: join(logsRoot(HISTORY_ROOT), RESTART_INTENT_FILE),
        example: RestartIntentSchema.parse({
            at: new Date(AT).toISOString(),
            by: "keeper",
            host: "rog",
            side: "wsl",
            action: "restart",
            reason: "the sandbox's /health stopped answering",
            checks: ["health"],
        }),
        initiators: RESTART_INITIATORS,
        actions: RESTART_ACTIONS,
        sides: RESTART_SIDES,
    },
    // How much a restart would cut, which ic asks before a restart it would make unasked.
    workSignal: {
        path: WORK_SIGNAL_PATH,
        example: JSON.parse(
            workSignalBody(2, AT, {
                bootedAt: AT - 60_000,
                previousBootAt: AT - 3_600_000,
                bootsInWindow: 2,
                storm: false,
                restartAskedAt: AT - 90_000,
            }, { quietSince: AT - 30_000, unattendedSince: AT - 2_400_000, nextWakeAt: AT + 7_200_000, personAt: AT - 20_000, activeAt: AT - 2_400_000, workedAt: AT - 3_600_000 }),
        ) as unknown,
    },
    // The host asks for a fresh work signal here immediately before sleep; failure means leave it awake.
    sleepProbe: { path: SLEEP_SOCKET_PATH },
};

test("golden/host-files.json is each shared file's path and example, as the host reads and writes them", () => {
    const expected = `${JSON.stringify(files, undefined, 2)}\n`;
    if (process.env["INTENTIC_WRITE_GOLDEN"] === "1") {
        writeFileSync(GOLDEN, expected);
    }
    expect(readFileSync(GOLDEN, "utf8")).toBe(expected);
});
