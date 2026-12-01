import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { docker, dockerOk, exec, remove } from "../docker.js";
import { ensureNetwork, NETWORK } from "./network.js";
import { sleep } from "@intentic/base/async";

// The capture sidecar: mitmdump running ADEMark's own addon (bench/capture/addon.py), the same one their Track B used,
// so every model request either arm sends is recorded the way theirs were. One change, made on a copy: the addon reads
// macOS's CLOCK_UPTIME_RAW, which Linux lacks; CLOCK_MONOTONIC is the same kind of clock (no wall-clock jumps).

export const CAPTURE = "ademark-capture";
const IMAGE = "mitmproxy/mitmproxy:12.3.1";
const PORT = 8080;
const CA_IN_IMAGE = "/home/mitmproxy/.mitmproxy/mitmproxy-ca-cert.pem";

// What an arm's container needs to send its traffic through the sidecar and trust its certificate.
export const PROXY_ENV = {
    HTTPS_PROXY: `http://${CAPTURE}:${PORT}`,
    https_proxy: `http://${CAPTURE}:${PORT}`,
    NO_PROXY: "127.0.0.1,localhost,::1",
    no_proxy: "127.0.0.1,localhost,::1",
} as const;

const UPTIME_CLOCK = `    try:
        return time.clock_gettime_ns(time.CLOCK_UPTIME_RAW)
    except (AttributeError, ValueError):
        raise RuntimeError("CLOCK_UPTIME_RAW unavailable")`;
const MONOTONIC_CLOCK = `    # ADEMark-on-Linux: CLOCK_UPTIME_RAW is macOS-only; CLOCK_MONOTONIC is the same kind of clock.
    return time.clock_gettime_ns(time.CLOCK_MONOTONIC)`;

export interface Capture {
    // The sidecar's CA certificate on this machine, copied into every arm's container.
    readonly caPath: string;
    // Empties the capture before a repetition, so a collected folder holds that repetition's requests alone.
    readonly reset: () => Promise<void>;
    // Copies capture.jsonl and the request bodies into `dir`.
    readonly collect: (dir: string) => Promise<void>;
}

export const startCapture = async (ademark: string): Promise<Capture> => {
    await ensureNetwork();
    await remove(CAPTURE);
    const staging = await mkdtemp(join(tmpdir(), "ademark-capture-"));
    const addon = join(staging, "addon");
    await mkdir(addon);
    await cp(join(ademark, "bench/capture/parse.py"), join(addon, "parse.py"));
    const source = await readFile(join(ademark, "bench/capture/addon.py"), "utf8");
    if (!source.includes(UPTIME_CLOCK)) {
        throw new Error("ADEMark's addon.py no longer reads CLOCK_UPTIME_RAW the way this port patches it; check the pinned commit");
    }
    await writeFile(join(addon, "addon.py"), source.replace(UPTIME_CLOCK, MONOTONIC_CLOCK));
    await mkdir(join(staging, "capture"));

    await docker(["pull", "-q", IMAGE]);
    await docker([
        "create",
        "--name",
        CAPTURE,
        "--network",
        NETWORK,
        "-e",
        "ADEMARK_CAPTURE_OUT=/capture/capture.jsonl",
        IMAGE,
        "mitmdump",
        "--mode",
        "regular",
        "--listen-host",
        "0.0.0.0",
        "--listen-port",
        String(PORT),
        "-s",
        "/addon/addon.py",
    ]);
    await docker(["cp", addon, `${CAPTURE}:/addon`]);
    await docker(["cp", join(staging, "capture"), `${CAPTURE}:/capture`]);
    await docker(["start", CAPTURE]);
    await exec(CAPTURE, ["chmod", "777", "/capture"], { user: "0" });
    for (let attempt = 0; attempt < 60 && !(await dockerOk(["exec", CAPTURE, "test", "-f", CA_IN_IMAGE])); attempt += 1) {
        await sleep(500);
    }
    const caPath = join(staging, "mitm-ca.pem");
    await docker(["cp", `${CAPTURE}:${CA_IN_IMAGE}`, caPath]);

    return {
        caPath,
        reset: async () => {
            await exec(CAPTURE, ["sh", "-c", ": > /capture/capture.jsonl; : > /capture/capture.jsonl.requests; rm -rf /capture/bodies"]);
        },
        collect: async (dir) => {
            await rm(dir, { recursive: true, force: true });
            await mkdir(dir, { recursive: true });
            await docker(["cp", `${CAPTURE}:/capture/.`, dir]);
        },
    };
};
