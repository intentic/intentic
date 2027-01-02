import { stat } from "node:fs/promises";
import { join } from "node:path";
import { keyedLock } from "@intentic/base/async";
import { insideRel } from "@intentic/base/contained";
import { cachedAsync } from "@intentic/base/held";
import { parseJsonWith } from "@intentic/base/json";
import { clipText } from "@intentic/base/process";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import {
    type DeviceStack,
    type DeviceStacks,
    STACK_LOG_TAIL_DEFAULT,
    type StackContainerState,
    StackContainerStateSchema,
    StackNameSchema,
    type StackOp,
    StackRestartSchema,
    type StackService,
} from "@intentic/sandbox-contract/schemas/device-stacks";
import { z } from "zod";
import { baseDir } from "../../../config.js";
import { type ExecResult, runProcess } from "../../../sync/exec.js";
import { assertScope } from "../../policy.js";
import { jsonLines } from "../json-lines.js";
import { createDockerEngine, type EngineInspect } from "./docker-engine.js";
import { engineProjects, engineRows, LABELS } from "./engine-rows.js";
import { readDeployRecord, refuseOtherOwner } from "./stack-folder.js";
import { stackDockerConfig } from "./stack-state.js";

/* DOCKER COMPOSE STACKS ON THIS MACHINE (schemas/device-stacks.ts), for the Deployments board's own backend: a server
   the owner paired is deployed to over the link this agent already holds, with no second agent (a Komodo Periphery)
   beside it. The agent runs `docker compose` itself, against the engine every docker it spawns reaches (engine-env.ts),
   and checks its own switches: reading and driving a stack is "Run commands"; a deploy also runs what the sandbox sent,
   so it needs "Run programs this sandbox sends" too. Nothing here takes a stack down or deletes a volume: the ops are a
   closed list, and `down`, `rm` and `-v` are the owner's to run by hand. */

// Where a deployed stack lives, `<root>/<name>`: beside the agent's other state, and kept by `uninstall --purge` as the
// person's data (uninstall/plan.ts), since a service's bind-mounted data may be in it.
export const stacksRoot = (): string => join(baseDir, "stacks");

// How docker is run: the agent's one bounded runner, which inherits the Intentic engine's environment, or a test's fake.
// `env` is laid over that environment (a stack's own DOCKER_CONFIG), never in its place.
export type Docker = (
    args: readonly string[],
    options: { readonly cwd?: string | undefined; readonly timeoutMs: number; readonly env?: Readonly<Record<string, string>> | undefined },
) => Promise<ExecResult>;
export const machineDocker: Docker = async (args, { cwd, timeoutMs, env }) =>
    await runProcess("docker", args, { cwd, timeoutMs, env: env === undefined ? undefined : { ...process.env, ...env } });

// (2026-12-29) What the boards poll of this machine's stacks, one read for all of them: held for five seconds, and no
// longer than until the engine says a container changed or this agent changes a stack itself.
const LISTING_MS = 5_000;
// allow(module-state): facts of this machine's one engine, by the endpoint docker is pointed at
const listings = cachedAsync<string, DeviceStacks>({ ttlMs: LISTING_MS });
/** Something was done to this machine's stacks: nothing listed before it is given after it. */
export const stacksChanged = (): void => listings.clear();
/** This machine's engine over its own socket, asked in `machineDocker`'s place where it can be (docker-engine.ts); a
 *  docker handed in by a caller is run as it is. */
export const machineEngine = createDockerEngine({ changed: stacksChanged });

// A read is a lookup followed by a sample, an inspect, or a log. The daemon waits a minute for the pair
// (_sandbox/sandbox hosts/stacks/device-stacks.ts), so each stays under half of that.
export const READ_TIMEOUT_MS = 25_000;
// A pull, or an `up` that builds an image a service names, takes minutes on a home connection. Ten minutes for the
// whole op (a pull and the up after it share them), as long as any device command runs (run_command's longest).
const STACK_OP_TIMEOUT_MS = 10 * 60_000;
// What compose printed, kept to a size an answer carries: its start says what it did, its end how it ended.
const MAX_OUTPUT_CHARS = 200_000;

export const PROJECT_LABEL = LABELS.project;

// Each container as one JSON object, every label read by name. `{{json .}}` gives the labels as one "k=v,k=v" string,
// which a project of several compose files makes ambiguous: compose joins their paths with commas in its label.
const CONTAINER_FIELDS = {
    id: ".ID",
    container: ".Names",
    ports: ".Ports",
    image: ".Image",
    state: ".State",
    status: ".Status",
    project: `(.Label "${PROJECT_LABEL}")`,
    service: `(.Label "${LABELS.service}")`,
    workingDir: `(.Label "${LABELS.workingDir}")`,
    configFiles: `(.Label "${LABELS.configFiles}")`,
    kind: `(.Label "${LABELS.kind}")`,
} as const;
export const CONTAINERS_FORMAT = `{${Object.entries(CONTAINER_FIELDS)
    .map(([key, field]) => `"${key}":{{json ${field}}}`)
    .join(",")}}`;

const COMPOSE_LS_ARGS: readonly string[] = ["compose", "ls", "--all", "--format", "json"];
const CONTAINERS_ARGS: readonly string[] = ["ps", "-a", "--no-trunc", "--filter", `label=${PROJECT_LABEL}`, "--format", CONTAINERS_FORMAT];

const ComposeLsRowSchema = z.object({ Name: z.string(), Status: z.string().catch(""), ConfigFiles: z.string().catch("") });

const ContainerRowSchema = z.object({
    id: z.string().catch(""),
    container: z.string(),
    ports: z.string().catch(""),
    image: z.string().catch(""),
    state: z.string().catch(""),
    status: z.string().catch(""),
    project: z.string(),
    service: z.string().catch(""),
    workingDir: z.string().catch(""),
    configFiles: z.string().catch(""),
    kind: z.string().catch(""),
});
type Details = Pick<StackService, "restart" | "exitCode" | "startedAt" | "finishedAt">;
export type ContainerRow = z.infer<typeof ContainerRowSchema> & { readonly details?: Details };

// The full id from ps --no-trunc joins an inspect to the same container even if compose replaced it in the meantime.
const INSPECT_FORMAT =
    '{"id":{{json .Id}},"restart":{{json .HostConfig.RestartPolicy.Name}},"exitCode":{{json .State.ExitCode}},"startedAt":{{json .State.StartedAt}},"finishedAt":{{json .State.FinishedAt}}}';
const InspectRowSchema = z.object({
    id: z.string(),
    restart: StackRestartSchema.optional().catch(undefined),
    exitCode: z.number(),
    startedAt: z.string(),
    finishedAt: z.string(),
});

const realTime = (time: string): boolean => time !== "" && time !== "0001-01-01T00:00:00Z";

const inspectedContainers = (rows: ContainerRow[], inspects: readonly EngineInspect[]): ContainerRow[] => {
    const byId = new Map(inspects.map((read) => [read.id, read]));
    return rows.map((row) => {
        const found = byId.get(row.id);
        if (found === undefined) {
            return row;
        }
        const details: Details = {};
        if (found.restart !== undefined) {
            details.restart = found.restart;
        }
        if (realTime(found.startedAt)) {
            details.startedAt = found.startedAt;
        }
        if (row.state.toLowerCase() !== "running") {
            details.exitCode = found.exitCode;
            if (realTime(found.finishedAt)) {
                details.finishedAt = found.finishedAt;
            }
        }
        return { ...row, details };
    });
};

export interface ComposeProject {
    readonly name: string;
    readonly status: string;
    readonly configFiles: readonly string[];
}

// Compose joins a project's files with commas, in `ls` and in its label alike.
const splitFiles = (joined: string): string[] =>
    joined
        .split(",")
        .map((file) => file.trim())
        .filter((file) => file !== "");

// Docker's JSON read as what was asked for, or a failure quoting what came instead: an empty listing in its place would
// say there is nothing on this machine.
const readJson = <T>(what: string, text: string, schema: z.ZodType<T>): T => {
    const value = parseJsonWith(text, schema);
    if (value === undefined) {
        throw new Error(`${what} answered with something other than what was asked for: ${JSON.stringify(text.slice(0, 300))}`);
    }
    return value;
};

// `docker compose ls --format json` is one JSON array; an engine with no project is `[]`, which some releases print as
// nothing or `null`. A row without a name is one this reading cannot place, and is left out rather than failing the rest.
const ComposeLsAnswerSchema = z.array(z.unknown()).nullable();
export const parseComposeLs = (stdout: string): ComposeProject[] => {
    const text = stdout.trim();
    const rows = text === "" ? [] : (readJson("docker compose ls", text, ComposeLsAnswerSchema) ?? []);
    return rows.flatMap((row) => {
        const read = ComposeLsRowSchema.safeParse(row);
        return read.success ? [{ name: read.data.Name, status: read.data.Status, configFiles: splitFiles(read.data.ConfigFiles) }] : [];
    });
};

// One object per line, as CONTAINERS_FORMAT prints them; a line of any other shape means the format was not applied.
export const parseContainers = (stdout: string): ContainerRow[] =>
    stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line !== "")
        .map((line) => readJson("docker ps", line, ContainerRowSchema))
        .filter((row) => row.project !== "");

// Docker's own state words; one a newer engine says that the contract does not know is `unknown`, not a failed listing.
const STACK_CONTAINER_STATES: ReadonlyMap<string, StackContainerState> = new Map(StackContainerStateSchema.options.map((value) => [value, value]));
const stateOf = (state: string): StackContainerState => STACK_CONTAINER_STATES.get(state.toLowerCase()) ?? "unknown";

export const labelledFiles = (rows: readonly ContainerRow[]): string[] => splitFiles(rows.find((row) => row.configFiles !== "")?.configFiles ?? "");

// The healthcheck's verdict as Docker's status prose carries it: "Up 3 hours (healthy)", "Up 5 seconds (health: starting)".
export const healthOf = (status: string): StackService["health"] =>
    status.includes("(healthy)")
        ? "healthy"
        : status.includes("(unhealthy)")
          ? "unhealthy"
          : status.includes("(health: starting)")
            ? "starting"
            : undefined;

// `.Names` lists a container's legacy link aliases after its own name.
export const containerName = (row: ContainerRow): string => row.container.split(",")[0] ?? row.container;

const serviceOf = (row: ContainerRow): StackService => {
    const health = healthOf(row.status);
    const container = containerName(row);
    const service: StackService = {
        service: row.service === "" ? container : row.service,
        container,
        image: row.image,
        state: stateOf(row.state),
        status: row.status,
        ...row.details,
    };
    if (row.ports !== "") {
        service.ports = row.ports.split(", ");
    }
    if (health !== undefined) {
        service.health = health;
    }
    return service;
};

// Compose's summary for a project `ls` did not list, built as `ls` builds it (compose's combinedStatus): each state with
// how many containers are in it, the states in alphabetical order.
const combinedStatus = (states: readonly string[]): string => {
    const counts = new Map<string, number>();
    for (const state of states) {
        counts.set(state, (counts.get(state) ?? 0) + 1);
    }
    return [...counts]
        .toSorted(([a], [b]) => a.localeCompare(b))
        .map(([state, count]) => `${state}(${count})`)
        .join(", ");
};

// Strictly inside: a project run from the root itself is no deployed stack. Lexical, on the path as compose recorded it,
// under the rules of the platform that recorded it.
const insideRoot = (root: string, workingDir: string, platform: NodeJS.Platform): boolean => {
    const rel = insideRel(root, workingDir, { platform, foldCase: platform === "darwin" });
    return rel !== undefined && rel !== "";
};

const stackOf = (
    root: string,
    name: string,
    listed: ComposeProject | undefined,
    rows: readonly ContainerRow[],
    platform: NodeJS.Platform,
): DeviceStack => {
    const workingDir = rows.find((row) => row.workingDir !== "")?.workingDir;
    const stack: DeviceStack = {
        name,
        status: listed !== undefined && listed.status !== "" ? listed.status : combinedStatus(rows.map((row) => row.state)),
        configFiles: listed !== undefined && listed.configFiles.length > 0 ? [...listed.configFiles] : labelledFiles(rows),
        managed: workingDir !== undefined && insideRoot(root, workingDir, platform),
        sandbox: rows.some((row) => row.kind !== ""),
        services: rows.map(serviceOf).toSorted((a, b) => a.service.localeCompare(b.service) || a.container.localeCompare(b.container)),
    };
    if (workingDir !== undefined) {
        stack.workingDir = workingDir;
    }
    return stack;
};

// Every project either read names: one `ls` lists with no container left still shows, with no services; containers of
// a project `ls` did not list (it changed between the two reads) still show, their summary built from their states.
export const mergeStacks = (
    root: string,
    projects: readonly ComposeProject[],
    containers: readonly ContainerRow[],
    platform: NodeJS.Platform = process.platform,
): DeviceStacks => {
    const listed = new Map<string, ComposeProject>();
    const names = new Set<string>();
    for (const project of projects) {
        listed.set(project.name, project);
        names.add(project.name);
    }
    const byProject = new Map<string, ContainerRow[]>();
    for (const row of containers) {
        const project = row.project;
        names.add(project);
        const bucket = byProject.get(project);
        if (bucket === undefined) {
            byProject.set(project, [row]);
        } else {
            bucket.push(row);
        }
    }
    const stacks = [...names]
        // A name compose itself would not make cannot be named back to it through these tools' arguments.
        .filter((name) => StackNameSchema.safeParse(name).success)
        .toSorted((a, b) => a.localeCompare(b))
        .map((name) => stackOf(root, name, listed.get(name), byProject.get(name) ?? [], platform));
    return { root, stacks };
};

// Everything a run printed, stdout then stderr: compose writes its progress to stderr.
export const outputOf = (result: ExecResult): string =>
    [result.stdout, result.stderr]
        .map((text) => text.trimEnd())
        .filter((text) => text !== "")
        .join("\n");

export const clipped = (text: string): string => clipText(text, MAX_OUTPUT_CHARS).text;

// Why a docker run gave no answer, in words: no docker here, a run stopped before it finished, or its own exit with
// what it printed. `earlier` is what the steps before it printed, so a failed `up` after a pull keeps the pull's output.
export const dockerFailure = (what: string, result: ExecResult, timeoutMs: number, earlier = ""): string => {
    if (result.spawnCode === "ENOENT") {
        return `Docker is not installed on this device, or docker is not on the agent's PATH: ${result.stderr.trim()}`;
    }
    const output = [earlier, outputOf(result)].filter((text) => text !== "").join("\n");
    const said = output === "" ? "" : `\n\n${clipped(output)}`;
    return result.status === null
        ? `${what} did not finish: it was stopped at its ${Math.round(timeoutMs / 1000)} s deadline, or by a signal, with everything it started.${said}`
        : `${what} failed (exit ${result.status}).${said}`;
};

export const answered = (what: string, result: ExecResult, timeoutMs: number): string => {
    if (result.status !== 0) {
        throw new Error(dockerFailure(what, result, timeoutMs));
    }
    return result.stdout;
};

const readProjects = async (docker: Docker) => {
    const told = docker === machineDocker ? await machineEngine.containers() : undefined;
    if (told !== undefined) {
        return { projects: engineProjects(told, combinedStatus), rows: engineRows(told) };
    }
    const [ls, ps] = await Promise.all([
        docker(COMPOSE_LS_ARGS, { timeoutMs: READ_TIMEOUT_MS }),
        docker(CONTAINERS_ARGS, { timeoutMs: READ_TIMEOUT_MS }),
    ]);
    const projects = parseComposeLs(answered("docker compose ls", ls, READ_TIMEOUT_MS));
    return { projects, rows: parseContainers(answered("docker ps", ps, READ_TIMEOUT_MS)) };
};

// Undefined for one that failed: it is optional, and (a container just removed fails it too) leaves the listing intact.
const readInspects = async (docker: Docker, ids: readonly string[]): Promise<readonly EngineInspect[] | undefined> => {
    const told = docker === machineDocker ? await machineEngine.inspected(ids) : undefined;
    if (told !== undefined) {
        return told;
    }
    // a docker that cannot be run fails the listing before this, in its own words
    const result = await docker(["inspect", "--format", INSPECT_FORMAT, ...ids], { timeoutMs: READ_TIMEOUT_MS }).catch(() => undefined);
    return result?.status === 0 ? jsonLines(result.stdout, InspectRowSchema) : undefined;
};

// Only list_stacks needs the extra details. Logs, deploys, inspections and ops keep their single lookup.
export const readStacks = async (docker: Docker = machineDocker, details = false): Promise<DeviceStacks> => {
    const { projects, rows } = await readProjects(docker);
    const ids = rows.map((row) => row.id).filter(Boolean);
    const inspects = details && ids.length > 0 ? await readInspects(docker, ids) : undefined;
    return mergeStacks(stacksRoot(), projects, inspects === undefined ? rows : inspectedContainers(rows, inspects));
};

// (2026-11-25) Each managed stack with the sandbox its record names, and whether that is the one asking.
const withOwners = async (listing: DeviceStacks, caller: string): Promise<DeviceStacks> => ({
    ...listing,
    stacks: await Promise.all(
        listing.stacks.map(async (stack) => {
            const owner = stack.managed ? (await readDeployRecord(join(listing.root, stack.name)))?.owner : undefined;
            return owner === undefined ? stack : { ...stack, owner: { sandbox: owner, you: owner === caller } };
        }),
    ),
});

export const listStacks = async (scopes: DeviceScopes, caller: string, docker: Docker = machineDocker): Promise<string> => {
    assertScope(scopes, "shell");
    const read = () => readStacks(docker, true);
    // Whose a stack is depends on who asks, so that is read for each.
    return JSON.stringify(await withOwners(await (docker === machineDocker ? listings.get(process.env["DOCKER_HOST"] ?? "", read) : read()), caller));
};

// The stack by its name, once the caller may act on it: a managed stack another sandbox deployed is refused.
export const findStack = async (name: string, caller: string, docker: Docker) => {
    const { projects, rows } = await readProjects(docker);
    const listed = projects.find((project) => project.name === name);
    const containers = rows.filter((row) => row.project === name);
    if (listed === undefined && containers.length === 0) {
        throw new Error(`There is no compose stack called "${name}" on this device; list_stacks names them.`);
    }
    const stack = stackOf(stacksRoot(), name, listed, containers, process.platform);
    if (stack.managed) {
        refuseOtherOwner(name, await readDeployRecord(join(stacksRoot(), name)), caller);
    }
    return { stack, containers };
};

// The environment an op on a managed stack runs with: its own docker config, so a `pull` reaches the registries its
// deploy logged in to.
const stackEnv = async (stack: DeviceStack): Promise<Readonly<Record<string, string>> | undefined> => {
    const config = stack.managed ? await stackDockerConfig(join(stacksRoot(), stack.name)) : undefined;
    return config === undefined ? undefined : { DOCKER_CONFIG: config };
};

// The stack's compose files when every one is still on this disk: compose refuses a missing `-f` outright, and a
// project started from files since deleted (or from the other side of a WSL boundary) still runs.
const filesOnDisk = async (files: readonly string[]): Promise<readonly string[] | undefined> => {
    // a file that cannot be read here is one compose could not read either
    const present = await Promise.all(files.map(async (file) => (await stat(file).catch(() => undefined))?.isFile() === true));
    return files.length > 0 && present.every(Boolean) ? files : undefined;
};

// The folder compose recorded, when it is still there: a working directory that is gone fails the spawn itself, with an
// ENOENT that would read as docker missing.
const existingDir = async (dir: string | undefined): Promise<string | undefined> =>
    // a folder that cannot be read is no folder to run in, and compose runs without one
    dir !== undefined && (await stat(dir).catch(() => undefined))?.isDirectory() === true ? dir : undefined;

// `docker compose` aimed at one project by its name, with its files where they are known.
export const composeArgs = (name: string, files: readonly string[]): string[] => ["compose", "-p", name, ...files.flatMap((file) => ["-f", file])];

// What each op runs, in order. `up` (and the pull's `up`) applies the files as they are and removes the containers of
// services no longer in them; nothing here runs `down`, `rm` or anything with `-v`.
const OP_COMMANDS = {
    up: [["up", "-d", "--remove-orphans"]],
    pull: [["pull"], ["up", "-d", "--remove-orphans"]],
    restart: [["restart"]],
    start: [["start"]],
    stop: [["stop"]],
} as const satisfies Readonly<Record<StackOp, readonly (readonly string[])[]>>;
const NEEDS_FILES: ReadonlySet<StackOp> = new Set(["up", "pull"]);

export const stackOpArgs = (name: string, op: StackOp, files: readonly string[]): string[][] =>
    OP_COMMANDS[op].map((command) => [...composeArgs(name, files), ...command]);

const stackLogsArgs = (name: string, tail: number, files: readonly string[]): string[] => [
    ...composeArgs(name, files),
    "logs",
    "--no-color",
    "--tail",
    String(tail),
];

// One change to a stack at a time: two deploys of one name copying into one folder, or a stop racing an up, would each
// leave whatever the other half did.
export const inStackTurn = keyedLock<string>();

// Where a run of steps is and how long it has: one deadline shared by every step, and the environment each runs with.
export interface StepRun {
    readonly cwd: string | undefined;
    readonly env?: Readonly<Record<string, string>> | undefined;
    readonly deadline: number;
    readonly now: () => number;
}

// The steps of one op, sharing one deadline, stopped at the first that fails with everything printed so far, `earlier`
// (what ran before them: a deploy's hook) first. `what` names a failed step in the refusal.
export const runSteps = async (
    steps: readonly (readonly string[])[],
    run: StepRun,
    docker: Docker,
    what: (step: readonly string[]) => string,
    earlier: readonly string[] = [],
): Promise<string> => {
    const printed = [...earlier];
    for (const args of steps) {
        const timeoutMs = Math.max(run.deadline - run.now(), 1_000);
        // in order: the `up` after a pull applies what the pull fetched
        const result = await docker(args, { cwd: run.cwd, env: run.env, timeoutMs });
        if (result.status !== 0) {
            throw new Error(dockerFailure(what(args), result, timeoutMs, printed.join("\n")));
        }
        const output = outputOf(result);
        if (output !== "") {
            printed.push(output);
        }
    }
    return clipped(printed.slice(earlier.length).join("\n"));
};

export const stackAction = async (
    name: string,
    op: StackOp,
    scopes: DeviceScopes,
    caller: string,
    docker: Docker = machineDocker,
): Promise<string> => {
    assertScope(scopes, "shell");
    return await inStackTurn(name, async () => {
        const { stack } = await findStack(name, caller, docker);
        if (stack.sandbox) {
            throw new Error(
                `"${name}" belongs to an Intentic sandbox on this device: the Devices view drives sandboxes (manage_sandbox), not stack_action.`,
            );
        }
        const files = await filesOnDisk(stack.configFiles);
        if (files === undefined && NEEDS_FILES.has(op)) {
            const which =
                stack.configFiles.length === 0
                    ? `Compose no longer knows the files "${name}" was started from`
                    : `"${name}" was started from compose files that are gone (${stack.configFiles.join(", ")})`;
            throw new Error(
                `${which}, so \`${op}\` cannot run on it: start, stop and restart still work on its containers as they are. Deploy it again, or bring it up from its own folder.`,
            );
        }
        const run = {
            cwd: await existingDir(stack.workingDir),
            env: await stackEnv(stack),
            deadline: Date.now() + STACK_OP_TIMEOUT_MS,
            now: Date.now,
        };
        return await runSteps(stackOpArgs(name, op, files ?? []), run, docker, () => `docker compose ${op} for ${name}`).finally(stacksChanged);
    });
};

// The end of the logs, which is what was asked for; a cut is said where it is.
const lastOf = (text: string): string =>
    text.length <= MAX_OUTPUT_CHARS ? text : `… [${text.length - MAX_OUTPUT_CHARS} characters cut] …\n${text.slice(-MAX_OUTPUT_CHARS)}`;

export const stackLogs = async (
    name: string,
    tail: number | undefined,
    scopes: DeviceScopes,
    caller: string,
    docker: Docker = machineDocker,
): Promise<string> => {
    assertScope(scopes, "shell");
    const { stack } = await findStack(name, caller, docker);
    const files = (await filesOnDisk(stack.configFiles)) ?? [];
    const args = stackLogsArgs(name, tail ?? STACK_LOG_TAIL_DEFAULT, files);
    const result = await docker(args, { cwd: await existingDir(stack.workingDir), timeoutMs: READ_TIMEOUT_MS });
    return lastOf(answered(`docker compose logs for ${name}`, result, READ_TIMEOUT_MS));
};
