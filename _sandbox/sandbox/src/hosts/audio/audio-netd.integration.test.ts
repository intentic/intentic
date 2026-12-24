import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { access, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import type { RemoteAllow, RemoteStartInput, RemoteStartResult } from "@intentic/sandbox-contract/schemas/device-remote";
import { opusPcmDecoder } from "@intentic/speech/opus";
import { waitFor } from "@intentic/testing/bun";
import { requires } from "@intentic/testing/requires";
import { z } from "zod";
import { connectNetd, type DeviceUplinksReport, type NetdLink } from "../../netd/netd-link.js";
import { netdUplinks } from "../remote/netd-uplinks.js";
import { type CardHears, createRemoteAccess, type RemoteAccess, type RemoteLink } from "../remote/remote-access.js";
import { fileRemoteKeys, uplinkIdOf } from "../remote/remote-keys.js";
import { remotedControl, socketOf } from "../remote/remoted-control.js";
import { type AudioBroker, createAudioBroker } from "./audio-broker.js";
import type { AudioItem } from "./audio-reader.js";
import { remotedAudio } from "./remoted-audio.js";

/* A COMPUTER'S SOUND, END TO END ON THE REAL BINARIES (2026-12-02). The real netd and the real intentic-remoted dialling
   it over its WebSocket + yamux uplink, remoted capturing a private PulseAudio's null sink while a tone plays into it,
   and the daemon's own code on this side: remote-access.ts taking the broker's audio hold through a stand-in machine
   agent that writes remoted.json as device/remote/remote.ts does, and the broker reading netd's per-device socket. Two
   readers share one device stream; the card's hearing switch turned off in remoted.json ends both `revoked` and closes
   the capture on the "computer". audio.integration.test.ts covers the daemon's side against a fake remoted on a socket;
   this is the uplink and netd in between, which the first end-to-end run of hearing never went through.

   The same run with the Windows remoted on a real PC, and the speech listener transcribing, is a harness of its own;
   this file keeps to what a Linux box with PulseAudio has. */

const ROOT = repoRoot(import.meta.url);
const NETD = process.env["INTENTIC_NETD_BINARY"] ?? join(ROOT, "_sandbox/netd/dist-bin/intentic-netd");
const REMOTED = process.env["INTENTIC_REMOTED_BINARY"] ?? join(ROOT, "_devices/remoted/dist-bin/intentic-remoted-linux-amd64");
const has = (program: string): boolean => spawnSync("sh", ["-c", `command -v ${program}`]).status === 0;
const built = requires(
    existsSync(NETD) && existsSync(REMOTED) && has("pulseaudio") && has("paplay") && has("pactl"),
    `netd's and intentic-remoted's builds at ${NETD} and ${REMOTED} (_tools/blood/build.sh linux-x64 netd.main _sandbox/netd/dist-bin/intentic-netd, and build-remoted.sh linux-x64), and PulseAudio's pulseaudio, paplay and pactl`,
    { absentOnCi: "the netd lane builds both binaries but its runner has no PulseAudio; the sandbox image carries it" },
);

const DEVICE = "e2e-pc";
const PATIENCE_MS = 15_000;
const NO_PEOPLE: RemoteAllow = { view: false, control: false, terminal: false };
const sleep = async (ms: number): Promise<void> => await new Promise((resolve) => setTimeout(resolve, ms));

// Until `ready` says true: waitFor retries a callback until it stops throwing, so a false answer throws.
const until = async (what: string, ready: () => boolean | Promise<boolean>, ms: number = PATIENCE_MS): Promise<void> => {
    await waitFor(
        async () => {
            if (!(await ready())) {
                throw new Error(`waited ${ms} ms for ${what}`);
            }
        },
        { timeout: ms, interval: 20 },
    );
};

const freePort = async (): Promise<number> =>
    await new Promise((resolve, reject) => {
        const server = createServer();
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            server.close(() => resolve(z.object({ port: z.number() }).parse(address).port));
        });
    });

const accepts = async (port: number): Promise<boolean> =>
    await new Promise((resolve) => {
        const socket = connect(port, "127.0.0.1");
        socket.once("connect", () => {
            socket.destroy();
            resolve(true);
        });
        socket.once("error", () => resolve(false));
    });

// A 440 Hz tone at -12 dBFS, 48 kHz stereo, as a WAV paplay plays.
const toneWav = (seconds: number): Buffer => {
    const rate = 48_000;
    const frames = rate * seconds;
    const data = Buffer.alloc(frames * 4);
    for (let index = 0; index < frames; index++) {
        const sample = Math.round(Math.sin((2 * Math.PI * 440 * index) / rate) * 0.25 * 32_767);
        data.writeInt16LE(sample, index * 4);
        data.writeInt16LE(sample, index * 4 + 2);
    }
    const header = Buffer.alloc(44);
    header.write("RIFF", 0);
    header.writeUInt32LE(36 + data.length, 4);
    header.write("WAVEfmt ", 8);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(2, 22);
    header.writeUInt32LE(rate, 24);
    header.writeUInt32LE(rate * 4, 28);
    header.writeUInt16LE(4, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36);
    header.writeUInt32LE(data.length, 40);
    return Buffer.concat([header, data]);
};

const rms = (pcm: Int16Array): number => Math.sqrt(pcm.reduce((sum, sample) => sum + sample * sample, 0) / Math.max(1, pcm.length));

let dir: string;
let pulseEnv: NodeJS.ProcessEnv;
let netd: ChildProcess | undefined;
let link: NetdLink | undefined;
let remoted: ChildProcess | undefined;
let player: ChildProcess | undefined;
let daemonPort: number;
let reported: DeviceUplinksReport | undefined;
let hearing: ((report: DeviceUplinksReport) => void) | undefined;

const connectedIn = (device: string): boolean => reported?.uplinks.some((uplink) => uplink.device === device && uplink.connected) === true;
const captures = (): string => spawnSync("pactl", ["list", "short", "source-outputs"], { env: pulseEnv, encoding: "utf8" }).stdout.trim();

beforeAll(async () => {
    if (!built.runs) {
        return;
    }
    dir = await mkdtemp(join(tmpdir(), "intentic-audio-netd-"));
    pulseEnv = { ...process.env, XDG_RUNTIME_DIR: join(dir, "pa/run"), HOME: join(dir, "pa/home"), PULSE_RUNTIME_PATH: join(dir, "pa/run/pulse") };
    delete pulseEnv["PULSE_SERVER"];
    await mkdir(join(dir, "pa/run"), { recursive: true });
    await mkdir(join(dir, "pa/home"), { recursive: true });
    // A private sound server whose default output is a null sink: what is played there is what "the computer plays".
    const started = spawnSync(
        "pulseaudio",
        ["--start", "--exit-idle-time=-1", "-n", "--load=module-native-protocol-unix", "--load=module-null-sink sink_name=e2e sink_properties=device.description=E2E-Speakers"],
        { env: pulseEnv, encoding: "utf8" },
    );
    if (started.status !== 0) {
        throw new Error(`the private PulseAudio did not start: ${started.stderr}`);
    }
    spawnSync("pactl", ["set-default-sink", "e2e"], { env: pulseEnv });
    await writeFile(join(dir, "tone.wav"), toneWav(60));
    player = spawn("paplay", [join(dir, "tone.wav")], { env: pulseEnv, stdio: "ignore" });

    netd = spawn(NETD, ["--run-dir", dir, "--", "sleep", "3600"], { stdio: "ignore", env: { ...process.env, NETD_LOG: "warn" } });
    const deadline = Date.now() + PATIENCE_MS;
    const dial = async (): Promise<NetdLink> => {
        try {
            return await connectNetd({
                path: join(dir, "netd.sock"),
                answer: () => Promise.reject(new Error("not asked here")),
                onTunnel: () => undefined,
                onDeviceUplinks: (report) => {
                    reported = report;
                    hearing?.(report);
                },
                onClose: () => undefined,
                onFault: () => undefined,
            });
        } catch (error) {
            if (Date.now() > deadline) {
                throw new Error("netd never took a connection on its control socket", { cause: error });
            }
            await sleep(20);
            return await dial();
        }
    };
    link = await dial();
    daemonPort = await freePort();
    link.tell({ kind: "listen", config: { daemon: { host: "127.0.0.1", port: daemonPort }, frameAncestors: [], previewProbePath: "/__probe" } });
    link.tell({ kind: "hello", build: "test", pid: process.pid });
    await until("netd's daemon listener", async () => await accepts(daemonPort));
    await until("netd's first device report", () => reported !== undefined);
    await writeFile(join(dir, "remoted.json"), JSON.stringify({ paused: false, notBefore: 0, uplinks: [] }), { mode: 0o600 });
    remoted = spawn(REMOTED, ["run", "--config", join(dir, "remoted.json"), "--parent-stdin"], {
        stdio: ["pipe", "ignore", "inherit"],
        env: { ...pulseEnv, RUST_LOG: "warn" },
    });
});

afterAll(async () => {
    player?.kill("SIGKILL");
    remoted?.stdin?.end();
    remoted?.kill("SIGKILL");
    link?.close();
    netd?.kill("SIGKILL");
    if (dir !== undefined) {
        spawnSync("pulseaudio", ["--kill"], { env: pulseEnv });
        await rm(dir, { recursive: true, force: true });
    }
});

// The machine agent as device/remote/remote.ts is: the link's uplink written into remoted.json a generation on, the
// card's hearing switches in its `allow`, and the answer once netd has the uplink.
const standInAgent = (hears: { current: CardHears }) => {
    let generation = 0;
    let uplink: RemoteStartInput | undefined;
    const starts: string[] = [];
    const write = async (): Promise<void> => {
        if (uplink === undefined) {
            return;
        }
        generation += 1;
        const { device, uplinkToken, mediaKey } = uplink;
        const config = join(dir, "remoted.json");
        const body = { paused: false, notBefore: 0, uplinks: [{ id: "http://e2e.test", url: `http://127.0.0.1:${daemonPort}`, device, uplinkToken, mediaKey, allow: { ...NO_PEOPLE, ...hears.current }, generation }] };
        await writeFile(`${config}.tmp`, JSON.stringify(body), { mode: 0o600 });
        await rename(`${config}.tmp`, config);
    };
    const agent: RemoteLink = {
        refusal: () => undefined,
        online: () => true,
        start: async (_device, input): Promise<RemoteStartResult> => {
            starts.push(input.device);
            uplink = input;
            await write();
            await until(`${input.device}'s uplink at netd`, () => connectedIn(input.device));
            return { version: "e2e", allow: { ...NO_PEOPLE, ...hears.current }, monitors: [], environments: ["native"] };
        },
        service: async () => await Promise.reject(new Error("the lock-screen service is not this suite's")),
        cardAllows: async () => NO_PEOPLE,
        environments: () => ({ own: "native", ownConnections: new Set() }),
        audioRefusal: () => undefined,
        cardHears: async () => hears.current,
    };
    return { agent, starts, write };
};

// Reads until `done` says so or the reader ends; what it read.
const readUntil = async (reader: { next: () => Promise<AudioItem | undefined> }, done: (items: readonly AudioItem[]) => boolean): Promise<AudioItem[]> => {
    const items: AudioItem[] = [];
    for (;;) {
        const item = await reader.next();
        if (item === undefined) {
            return items;
        }
        items.push(item);
        if (done(items)) {
            return items;
        }
    }
};
const loudPcm = (items: readonly AudioItem[]): number =>
    items.filter((item): item is Extract<AudioItem, { type: "pcm" }> => item.type === "pcm" && rms(item.pcm) > 1_000).length;

test.skipIf(!built.runs)(
    built.title("a hold starts remoted through the agent, two readers share one stream through netd's uplink, and the switch going off ends both revoked with the capture closed"),
    async () => {
        const hears = { current: { hearOutput: true, hearMic: false } };
        const { agent, starts, write } = standInAgent(hears);
        const audit: AuditEvent[] = [];
        const logger = { info: () => undefined, warn: () => undefined };
        const devices = join(dir, "devices");
        const remote: RemoteAccess = createRemoteAccess({
            link: agent,
            keys: fileRemoteKeys(join(dir, "keys")),
            control: (uplinkId) => remotedControl(socketOf(uplinkId, devices)),
            iceServers: async () => [],
            audit: (event) => audit.push(event),
            logger,
        });
        hearing = (report) => remote.heard(report);
        const uplinks = netdUplinks((message) => link?.tell(message));
        remote.useNetd(uplinks);
        link?.tell({ kind: "hello", build: "test", pid: process.pid });
        const broker: AudioBroker = createAudioBroker({
            devices: async () => [DEVICE],
            refusal: () => undefined,
            cardHears: async () => hears.current,
            listed: async (device) => {
                const socket = socketOf(uplinkIdOf(device), devices);
                const up = await access(socket).then(
                    () => true,
                    () => false,
                );
                return up ? await remotedAudio(socket).sources() : undefined;
            },
            hold: (device) => remote.holdAudio(device),
            remoted: (uplinkId) => remotedAudio(socketOf(uplinkId, devices)),
            decoder: opusPcmDecoder,
            audit: (event) => audit.push(event),
            logger,
        });
        try {
            // As a daemon that just started: the uplinks are usable once netd's report after the hello has arrived.
            await until("netd's report of the uplinks", () => uplinks.supported());
            // Before anything holds it, the card alone answers: granted, not live, remoted not yet started.
            expect((await broker.sources()).find((source) => source.ref === `${DEVICE}:output`)).toMatchObject({ granted: true, live: false });
            expect(starts).toEqual([]);

            const first = await broker.open(`${DEVICE}:output`, { rate: 16_000, channels: 1, silence: "skip" });
            const heard = await readUntil(first, (items) => loudPcm(items) >= 10);
            expect(heard[0]).toMatchObject({ type: "start", label: "E2E-Speakers" });
            expect(loudPcm(heard)).toBeGreaterThanOrEqual(10);
            expect(starts).toEqual([DEVICE]);
            expect(captures()).not.toBe("");

            // A second reader shares the device stream; remoted is not started again.
            const second = await broker.open(`${DEVICE}:output`, { rate: 48_000, channels: 2, silence: "skip" });
            expect(loudPcm(await readUntil(second, (items) => loudPcm(items) >= 5))).toBeGreaterThanOrEqual(5);
            expect(broker.streams()).toEqual([expect.objectContaining({ ref: `${DEVICE}:output`, live: true, readers: 2 })]);
            expect(starts).toEqual([DEVICE]);
            const listed = (await broker.sources()).find((source) => source.ref === `${DEVICE}:output`);
            expect(listed).toMatchObject({ label: "E2E-Speakers", live: true, readers: 2 });

            // The card's switch off: the agent rewrites remoted.json, remoted ends the stream, both readers hear why.
            hears.current = { hearOutput: false, hearMic: false };
            await write();
            const [endFirst, endSecond] = await Promise.all(
                [first, second].map(async (reader) => (await readUntil(reader, (items) => items.at(-1)?.type === "end")).at(-1)),
            );
            expect(endFirst).toMatchObject({ type: "end", reason: "revoked" });
            expect(endSecond).toMatchObject({ type: "end", reason: "revoked" });
            await until("the capture closed on the computer", () => captures() === "", 3_000);
            expect(broker.streams()).toEqual([]);
            // And refused at once now, by the card.
            expect(await broker.open(`${DEVICE}:output`).catch((error: unknown) => (error instanceof Error ? error.message : error))).toContain("Hear what this computer plays");
            expect(audit.map((event) => [event.action, event.details?.["reason"]])).toEqual([
                ["device.audio.stream.open", undefined],
                ["device.audio.stream.close", "revoked"],
            ]);
        } finally {
            hearing = undefined;
            remote.stop();
        }
    },
    60_000,
);
