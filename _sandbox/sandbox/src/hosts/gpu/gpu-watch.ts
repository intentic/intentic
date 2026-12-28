import { join } from "node:path";
import { startPeriodic } from "@intentic/base/async";
import type { Logger } from "pino";
import type { Services } from "../../composition.js";
import { logsRoot } from "../../seams/logs-root.js";
import { devices } from "../device-reports.js";
import { hostRunningSelf } from "../self-host.js";
import { gpuHere, keepGpuState, refreshGpuDevice } from "./gpu-state.js";
import { createGpuUseRecorder, GPU_SAMPLE_MS, GPU_USE_FILE, sampleGpuUse } from "./gpu-use.js";
import { createCrashWatch, liftsUnheldPause } from "./host-crashes.js";
import { whileHostsConnected } from "../connected/while-hosts.js";

// How often the heartbeats' crash reports are read: a heartbeat is every 30 s, and a pause a minute after the computer
// is back is in time for the next GPU job, which a restarted sandbox's agents are only now starting.
const CRASH_PASS_MS = 60_000;

// A pause written before the daemon knew who had the GPU, in a sandbox with no GPU of its own, lifted once at boot.
const liftUnheldPause = async (services: Services, logger: Pick<Logger, "warn">): Promise<void> => {
    const pausedFor = await services.gpuPause.reason();
    // A missing mount on a GPU-enabled sandbox is insufficient evidence to clear a pause.
    if (process.env["SANDBOX_GPU"] === "all" || !liftsUnheldPause(pausedFor, gpuHere())) {
        return;
    }
    await services.gpuPause.set(undefined);
    logger.warn(`gpu: GPU work resumed: it was paused for a GPU reset on the computer this sandbox runs on (${String(pausedFor)}), and this sandbox has no GPU to have caused it`);
};

/**
 * The host GPU's part of boot (2026-11-03): gpu-run's state file kept in step with the settings and the pause, the record of what
 * used a GPU from here (gpu-use.ts), and the host's crash reports kept and acted on (host-crashes.ts). Answers the stop.
 * A daemon with no history volume (dev, tests) keeps the state file only.
 */
export const startGpuWatch = (services: Services, logger: Pick<Logger, "warn">): (() => void) => {
    const stopState = keepGpuState(services.sandboxSettings, services.gpuPause, (message) => logger.warn(message));
    if (services.config.historyRoot === "") {
        return stopState;
    }
    const logsDir = logsRoot(services.config.historyRoot);
    void liftUnheldPause(services, logger).catch((error: Error) => logger.warn({ err: error }, "gpu: a pause from before the GPU-use record could not be lifted"));
    const use = createGpuUseRecorder({
        file: join(logsDir, GPU_USE_FILE),
        sample: async () => sampleGpuUse({ devices: await refreshGpuDevice() }),
        warn: (message) => logger.warn(message),
    });
    const sample = (): (() => void) => {
        // allow(product-polling): which processes hold a GPU device node open has no event to wait on; a /proc scan of ~20 ms.
        const sampler = startPeriodic({
            warmupMs: 0,
            everyMs: GPU_SAMPLE_MS,
            run: use.tick,
            onError: (error) => logger.warn({ err: error }, "gpu: what uses the GPU could not be read; the next sample tries again"),
        });
        return () => {
            sampler.dispose();
            use.stop();
        };
    };
    // Only while something could use a GPU from here: always in a sandbox with a GPU of its own, else while one of the
    // owner's computers is connected, the only place a `gpu-run --on` run can go. A sandbox with neither has nothing to
    // record and does not wake for it (bootstrap/idle.integration.test.ts).
    const stopSampling = gpuHere() ? sample() : whileHostsConnected(() => services.hostHub.connected(), sample);
    const pass = createCrashWatch({
        logsDir,
        self: async () => hostRunningSelf(services),
        // a listing that failed leaves the machine unknown, and the next pass asks again
        findSelf: () => void devices(services).catch(() => undefined),
        pinged: (door) => services.hostHub.state(door).pinged,
        connected: () => services.hostHub.connected(),
        pause: services.gpuPause,
        gpuUse: () => use.spans(),
        log: logger,
    });
    // Only while a computer is connected: the reports ride its heartbeats, so with none there is nothing to read.
    const stopPasses = whileHostsConnected(
        () => services.hostHub.connected(),
        () => {
            // allow(product-polling): crash reports ride each host heartbeat (30 s), and the peer hub offers no per-beat hook to hear one land; only while a computer is connected.
            const timer = setInterval(() => {
                void pass().catch((error: Error) => logger.warn({ err: error }, "host: the host's crash reports could not be kept; the next pass tries again"));
            }, CRASH_PASS_MS);
            timer.unref();
            return () => clearInterval(timer);
        },
    );
    return () => {
        stopSampling();
        use.stop();
        stopPasses();
        stopState();
    };
};
