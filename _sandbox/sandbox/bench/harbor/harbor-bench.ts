#!/usr/bin/env bun
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { sleep } from "@intentic/base/async";
import { undefinedIfMissing } from "@intentic/base/errors";
import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { docker, dockerOk } from "../docker.js";
import { settingsOf } from "../intentic-box.js";
import { ARMS, type ArmName, agentConfig, CLAUDE_VERSION, credentialsFor, DEFAULT_ARMS, EFFORT, harborCommand, intenticKwargs, isArm } from "./harbor-arms.js";
import { report } from "./harbor-report.js";

// Paired Harbor runs: the same tasks for Harbor's own Claude Code (installed in each task's container), Claude Code alone
// reaching the task through the bridge, and Intentic as shipped through the same bridge (intentic_harbor/agents.py).
// Bridged Claude Code minus native Claude Code is what working through the bridge costs; Intentic minus bridged Claude
// Code is what Intentic's layer adds. FreeHand, Microsoft's harness, runs on the same tasks through its own adapter when
// named (intentic_harbor/freehand.py). Every arm runs Opus 5.5 at high effort, at once, so they share the machine's load.
//
// pnpm --filter @intentic/sandbox bench:harbor                      # the pilot: 10 TB 2.1 tasks x 3 arms x 1 trial
// pnpm --filter @intentic/sandbox bench:harbor --arms intentic --tasks fix-git,sqlite-db-truncate --trials 3
// pnpm --filter @intentic/sandbox bench:harbor --report tb21-pilot  # the table again, from the receipts
// pnpm --filter @intentic/sandbox bench:harbor --suite lhtb --arms intentic,claude-code-bridged   # Long-Horizon TB pilot
// pnpm --filter @intentic/sandbox bench:harbor --arms intentic,freehand                            # Intentic beside FreeHand
//
// Needs docker, uv and CLAUDE_CODE_OAUTH_TOKEN (claude setup-token prints one), ANTHROPIC_API_KEY for the freehand arm,
// and spends real tokens.

// Receipts go where the owner can open them, and where the docker engine sees the same path for its bind mounts.
const JOBS = join(WORKSPACE_ROOT, STATE_DIR, "records/artifacts/harbor/jobs");

// The TB 2.1 pilot's tasks: 3 easy, 4 medium and 3 hard from TB 2.1's 89, among those whose agent limit is at most 60
// minutes, each stratum ordered by sha256("intentic-harbor-pilot-1:<task>") and its first ones taken. Fixed here so a
// rerun measures the same tasks however the dataset moves.
const TB21_PILOT = [
    "prove-plus-comm",
    "fix-git",
    "cobol-modernization",
    "pytorch-model-recovery",
    "qemu-startup",
    "crack-7z-hash",
    "sqlite-db-truncate",
    "polyglot-rust-c",
    "fix-code-vulnerability",
    "video-processing",
] as const;

// The Long-Horizon TB pilot's tasks, from its 46 (all "hard"): those that fit two arms side by side on one machine (at
// most 2 CPUs and 4 GB, the task's own request), with the security ones left out (the safeguard fallback was measured on
// TB 2.1), split by whether the task runs until its limit (`continue_until_timeout`) and whether its environment has
// internet, each stratum ordered by sha256("intentic-lhtb-pilot-1:<task>"), at most one task of a family (the apex-*
// matters). Two from the two big strata, one from each small one.
const LHTB_PILOT = [
    "apex-management-consulting-matter", // ends by itself, offline
    "2048", // ends by itself, offline
    "gdal-proj-raster-regression", // runs until the limit, online
    "matpower-opf-regression", // runs until the limit, online
    "chess-mate", // ends by itself, online
    "spot-scheduler-traces", // runs until the limit, offline
] as const;

interface Suite {
    readonly dataset: string;
    readonly pilot: readonly string[];
    // The agent's limit for every task, in place of each task's own (a board's rule); absent keeps the task's.
    readonly agentTimeoutSec?: number;
    readonly verifierTimeoutMultiplier: string;
    // Leave every command on the network as the task gives it, with no apt cache as http_proxy (see ensureAptCache).
    readonly direct?: boolean;
}

const SUITES = {
    tb21: { dataset: "terminal-bench/terminal-bench-2-1", pilot: TB21_PILOT, verifierTimeoutMultiplier: "2" },
    // The board's own rules (zli12321.github.io/LHTB/leaderboard.html): 90 minutes for every task, no multipliers. The
    // dataset is pinned to the 46-task version its board ranks, not the 77-task 2.0 that shares its name.
    lhtb: {
        dataset: "silrlab/long-horizon-terminal-bench@sha256:3930551e9f2d21c4f96b8c36722e8ba62601b586fb05a5bb829a177e27c86855",
        pilot: LHTB_PILOT,
        agentTimeoutSec: 5400,
        verifierTimeoutMultiplier: "1",
        // Its verifiers install over https alone, which the cache never sees, and its tasks run their own HTTP services
        // beside the agent's container (chess-mate's `game:8080`): a client that honours http_proxy sent those to the
        // cache, which cannot reach them. 2026-12-02, the first pilot: `chess status` hung 180 s in both arms.
        direct: true,
    },
} as const satisfies Record<string, Suite>;
type SuiteName = keyof typeof SUITES;
const isSuite = (name: string): name is SuiteName => Object.hasOwn(SUITES, name);

// A run is named after the day it started, in UTC, so runs from different machines sort the same way.
const utcDay = new Date().toISOString().slice(0, 10);

const { values } = parseArgs({
    options: {
        suite: { type: "string", default: "tb21" },
        arms: { type: "string", default: DEFAULT_ARMS.join(",") },
        tasks: { type: "string", default: "pilot" },
        dataset: { type: "string" },
        trials: { type: "string", default: "1" },
        concurrency: { type: "string", default: "1" },
        prefix: { type: "string" },
        jobs: { type: "string", default: JOBS },
        // Grading installs its tools from public mirrors at test time; on TB 2.1 a longer grading limit keeps a slow
        // mirror from costing any arm a result. The agents' own limits stay as the suite sets them.
        "verifier-timeout-multiplier": { type: "string" },
        // Every task's agent limit in seconds, in place of the suite's (a smoke test of what happens at the limit).
        "agent-timeout": { type: "string" },
        // Leave apt traffic on the public mirrors instead of the local cache (apt-cache.Dockerfile).
        direct: { type: "boolean", default: false },
        // Hold a turn the provider's safety classifier stops, in every arm, instead of going on with the CLI's fallback
        // model, which is Claude Code's own default and the one the arms run on otherwise.
        "ask-on-flag": { type: "boolean", default: false },
        image: { type: "string" },
        dev: { type: "string" },
        report: { type: "string" },
        // Every model request the Intentic arm sends, saved whole beside an index of what each was charged (capture.py),
        // in `<prefix>-capture` beside the job: for finding where a conversation's prompt stopped matching the cache.
        capture: { type: "boolean", default: false },
        // Sandbox settings the Intentic arm's box pins before the turn, `key=value` comma-separated, with every experiment
        // held at a holdout of 0 (intentic-box.ts splitSettings): `--settings toolHotSetHoldout=1` runs without the hot set.
        settings: { type: "string" },
    },
});

// A report's columns may also be `arm@prefix`, one run of an arm (harbor-report.ts columnOf); a run takes arms alone.
const columns = values.arms.split(",");
for (const column of columns) {
    const arm = column.split("@")[0] ?? "";
    if (!isArm(arm)) {
        throw new Error(`unknown arm ${arm}; arms are ${Object.keys(ARMS).join(", ")}`);
    }
    if (column !== arm && values.report === undefined) {
        throw new Error(`${column}: only --report reads one run of an arm (arm@prefix)`);
    }
}
const arms = columns.filter(isArm);
if (!isSuite(values.suite)) {
    throw new Error(`unknown suite ${values.suite}; suites are ${Object.keys(SUITES).join(", ")}`);
}
const suite: Suite = values["agent-timeout"] === undefined ? SUITES[values.suite] : { ...SUITES[values.suite], agentTimeoutSec: Number(values["agent-timeout"]) };
const dataset = values.dataset ?? suite.dataset;
const prefix = values.prefix ?? `${values.suite}-pilot-${utcDay}`;
const verifierTimeoutMultiplier = values["verifier-timeout-multiplier"] ?? suite.verifierTimeoutMultiplier;
const tasks = values.tasks === "pilot" ? [...suite.pilot] : values.tasks === "all" ? [] : values.tasks.split(",");
const settings = settingsOf(values.settings?.split(",").filter((pair) => pair !== "") ?? []);
if (settings !== undefined && !arms.includes("intentic")) {
    throw new Error("--settings covers the intentic arm alone");
}

// The bridged arm's image: Claude Code alone at the pinned version, the ADEMark bench's own Dockerfile.
const ensureBareImage = async (): Promise<void> => {
    const context = join(import.meta.dirname, "../ademark");
    await docker(["build", "-q", "--build-arg", `CLAUDE_CODE_VERSION=${CLAUDE_VERSION}`, "-t", `ademark-bare-cli:${CLAUDE_VERSION}`, "-f", join(context, "bare-cli.Dockerfile"), context]);
};

const APT_CACHE = "harbor-apt-cache";
const APT_CACHE_PORT = 3142;
const APT_CACHE_FILES = ["apt-cache.Dockerfile", "apt-cache-nginx.conf"];
const APT_CACHE_LABEL = "intentic.harbor.apt-cache";

// The cache's own files, hashed onto its container: one started from other files is replaced, so a fix to them reaches a
// machine whose cache has been running since an earlier run (it restarts with the engine and is otherwise left up).
const aptCacheConfig = async (): Promise<string> => {
    const hash = createHash("sha256");
    for (const file of APT_CACHE_FILES) {
        hash.update(await readFile(join(import.meta.dirname, file)));
    }
    return hash.digest("hex").slice(0, 16);
};

// The apt cache every arm's task commands and every verifier reach as http_proxy (apt-cache.Dockerfile), on the engine's
// default bridge, published on its gateway address, which every compose network's containers reach as the host.
const ensureAptCache = async (): Promise<string> => {
    const gateway = (await docker(["network", "inspect", "bridge", "--format", "{{(index .IPAM.Config 0).Gateway}}"])).trim();
    const config = await aptCacheConfig();
    const current = (await docker(["ps", "-q", "--filter", `name=^${APT_CACHE}$`, "--filter", `label=${APT_CACHE_LABEL}=${config}`])).trim() !== "";
    if (!current) {
        await dockerOk(["rm", "-f", APT_CACHE]);
        await docker(["build", "-q", "-t", `${APT_CACHE}:local`, "-f", join(import.meta.dirname, "apt-cache.Dockerfile"), import.meta.dirname]);
        // Published on the gateway address alone: the engine's containers reach it, nothing outside this machine does.
        const publish = `${gateway}:${APT_CACHE_PORT}:${APT_CACHE_PORT}`;
        await docker(["run", "-d", "--name", APT_CACHE, "--label", `${APT_CACHE_LABEL}=${config}`, "--restart", "unless-stopped", "-p", publish, `${APT_CACHE}:local`]);
    }
    return `http://${gateway}:${APT_CACHE_PORT}`;
};

const EGRESS_NETWORK = "harbor-egress";
const EGRESS_PROXY = "harbor-egress-proxy";

// The internal network a bridged agent joins for a task without internet, and its one way out (egress-proxy.Dockerfile),
// reachable on that network by name. The bridged arms need it; Harbor's own agent gets its network from Harbor.
const ensureEgress = async (): Promise<void> => {
    if (!(await dockerOk(["network", "inspect", EGRESS_NETWORK]))) {
        await docker(["network", "create", "--internal", EGRESS_NETWORK]);
    }
    if ((await docker(["ps", "-q", "--filter", `name=^${EGRESS_PROXY}$`])).trim() !== "") {
        return;
    }
    await dockerOk(["rm", "-f", EGRESS_PROXY]);
    await docker(["build", "-q", "-t", `${EGRESS_PROXY}:local`, "-f", join(import.meta.dirname, "egress-proxy.Dockerfile"), import.meta.dirname]);
    await docker(["run", "-d", "--name", EGRESS_PROXY, "--restart", "unless-stopped", `${EGRESS_PROXY}:local`]);
    await docker(["network", "connect", EGRESS_NETWORK, EGRESS_PROXY]);
};

const CAPTURE = "harbor-capture";
const CAPTURE_IMAGE = "mitmproxy/mitmproxy:12.3.1";
const CAPTURE_CA = "/home/mitmproxy/.mitmproxy/mitmproxy-ca-cert.pem";

// The request capture (capture.py): mitmdump on the egress network, sending everything on through the egress proxy, so a
// captured box still reaches the model's API and nothing else. Answers its certificate's path here, for the box to trust.
const startCapture = async (): Promise<string> => {
    await dockerOk(["rm", "-f", CAPTURE]);
    await docker(["pull", "-q", CAPTURE_IMAGE]);
    const upstream = `upstream:http://${EGRESS_PROXY}:3128`;
    await docker(["create", "--name", CAPTURE, "--network", EGRESS_NETWORK, CAPTURE_IMAGE, "mitmdump", "--mode", upstream, "--listen-port", "8080", "-s", "/home/mitmproxy/capture.py"]);
    await docker(["cp", join(import.meta.dirname, "capture.py"), `${CAPTURE}:/home/mitmproxy/capture.py`]);
    await docker(["start", CAPTURE]);
    await docker(["exec", "-u", "0", CAPTURE, "sh", "-c", "mkdir -p /capture && chmod 777 /capture"]);
    for (let attempt = 0; attempt < 60 && !(await dockerOk(["exec", CAPTURE, "test", "-f", CAPTURE_CA])); attempt += 1) {
        await sleep(500);
    }
    const ca = join(await mkdtemp(join(tmpdir(), "harbor-capture-")), "ca.pem");
    await docker(["cp", `${CAPTURE}:${CAPTURE_CA}`, ca]);
    return ca;
};

// The arm's agent in a job config file (harbor-arms.ts says why a file).
const agentConfigFile = async (arm: ArmName): Promise<string> => {
    const file = join(await mkdtemp(join(tmpdir(), "harbor-config-")), `${arm}.json`);
    await writeFile(file, `${JSON.stringify({ agents: [agentConfig(arm, suite.agentTimeoutSec)] }, null, 2)}\n`);
    return file;
};

const runArm = async (arm: ArmName, credential: string, proxy: string | undefined, captureCa: string | undefined): Promise<number> => {
    const spec = ARMS[arm];
    const extra = arm === "intentic" ? intenticKwargs({ image: values.image, dev: values.dev, captureCa, settings }) : [];
    // Asked to hold on a flag: Harbor's own agent through the CLI's own switch, the bridged ones through their option.
    // FreeHand has nothing to switch: it never goes on with another model, a refusal ends its turn.
    const asking = !values["ask-on-flag"] || arm === "freehand" ? [] : arm === "claude-code" ? ["--ae", "CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK=1"] : ["--ak", "ask_on_flag=true"];
    const proxyEnv = proxy === undefined ? {} : { http_proxy: proxy };
    const env = Object.entries({ ...spec.env, ...proxyEnv, [spec.credential]: credential }).flatMap(([name, value]) => ["--ae", `${name}=${value}`]);
    const verifierEnv = proxy === undefined ? [] : ["--ve", `http_proxy=${proxy}`];
    const args = [
        ...harborCommand(arm),
        "run",
        "-c",
        await agentConfigFile(arm),
        "-d",
        dataset,
        // Harbor matches full task names (`terminal-bench/fix-git`) with fnmatch; a bare name matches under any org.
        ...tasks.flatMap((task) => ["-i", task.includes("/") ? task : `*/${task}`]),
        ...spec.kwargs.flatMap((kwarg) => ["--ak", kwarg]),
        ...extra,
        ...asking,
        "--ak",
        `reasoning_effort=${EFFORT}`,
        ...env,
        ...verifierEnv,
        "-k",
        values.trials,
        "-n",
        values.concurrency,
        "--verifier-timeout-multiplier",
        verifierTimeoutMultiplier,
        "-o",
        values.jobs,
        "--job-name",
        `${prefix}-${arm}`,
    ];
    return new Promise((resolve, reject) => {
        const child = spawn("uvx", args, { env: { ...process.env, PYTHONPATH: import.meta.dirname }, stdio: ["ignore", "inherit", "inherit"] });
        child.on("error", reject);
        child.on("close", (code) => resolve(code ?? 1));
    });
};

if (values.report !== undefined) {
    process.stdout.write(`${await report(values.jobs, values.report.split(","), columns)}\n`);
} else {
    const credentials = credentialsFor(arms, process.env);
    if (arms.includes("claude-code-bridged")) {
        await ensureBareImage();
    }
    if (arms.some((arm) => ARMS[arm].bridged)) {
        await ensureEgress();
    }
    if (values.capture && arms.some((arm) => arm !== "intentic")) {
        throw new Error("--capture covers the intentic arm alone");
    }
    const captureCa = values.capture ? await startCapture() : undefined;
    const proxy = values.direct || suite.direct === true ? undefined : await ensureAptCache();
    // Arms started at once can trip over each other fetching the same new tasks into Harbor's cache: an arm whose Harbor
    // fails before it has made its job folder (seen once, on the pilot's second batch) is started once more.
    const started = async ([arm, credential]: readonly [ArmName, string]): Promise<number> => {
        const code = await runArm(arm, credential, proxy, captureCa);
        const made = (await stat(join(values.jobs, `${prefix}-${arm}`)).catch(undefinedIfMissing)) !== undefined;
        return code === 0 || made ? code : runArm(arm, credential, proxy, captureCa);
    };
    const codes = await Promise.all(credentials.map(started));
    if (captureCa !== undefined) {
        await docker(["cp", `${CAPTURE}:/capture/.`, join(values.jobs, `${prefix}-capture`)]);
        await dockerOk(["rm", "-f", CAPTURE]);
    }
    arms.forEach((arm, at) => process.stderr.write(`${arm}: harbor exited ${codes[at]}\n`));
    process.stdout.write(`\n${await report(values.jobs, [prefix], arms)}\n`);
}
