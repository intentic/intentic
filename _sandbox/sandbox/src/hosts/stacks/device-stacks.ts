import { createReadStream } from "node:fs";
import { errorMessage } from "@intentic/base/errors";
import { sizeLabel } from "@intentic/base/format";
import { ARTIFACT_CHUNK_BYTES } from "@intentic/sandbox-contract/schemas/device-artifacts";
import {
    type DeployStackToolArgs,
    type DeployStackToolResult,
    DeployStackToolResultSchema,
    type DeviceStackDeployInput,
    type DeviceStackDeployResult,
    type DeviceStackInput,
    type DeviceStackLogsInput,
    type DeviceStackOpInput,
    type DeviceStackPathInput,
    type DeviceStackServiceInput,
    type DeviceStacks,
    DeviceStacksSchema,
    type HostStats,
    HostStatsSchema,
    type StackConfig,
    StackConfigSchema,
    type StackDiff,
    StackDiffSchema,
    type StackFile,
    StackFileSchema,
    type StackFiles,
    StackFilesSchema,
    type StackInspectToolArgs,
    type StackLogs,
    type StackOpResult,
    type StackStats,
    StackStatsSchema,
} from "@intentic/sandbox-contract/schemas/device-stacks";
import {
    DEVICE_FEATURE_HOST_STATS,
    DEVICE_FEATURE_PROGRAMS,
    DEVICE_FEATURE_STACKS,
    DEVICE_FEATURE_STACKS_INSPECT,
    DEVICE_FEATURE_STACKS_MANAGED,
    DEVICE_FEATURE_STACKS_OPERATIONS,
    deviceSupports,
} from "@intentic/sandbox-contract/schemas/hosts";
import { ORPCError } from "@orpc/server";
import { z } from "zod";
import type { Services } from "../../composition.js";
import { DEVICE_ANSWER_MARGIN_MS, DEVICE_CALL_CEILING_MS, QUICK_CALL_MS } from "../../peers/device-call-deadline.js";
import { type DeviceNeed, deviceClientFor, parsedToolAnswer, relayTool } from "../devices/device-tool-relay.js";
import { committedStack, type PackedTree, repoFolder, withPackedTree } from "./device-stack-bundle.js";
import { createDevicePolls, type DevicePolls } from "../runs/device-runs.js";
import { alreadyStaged, type StagedBundle, stageBundle, type StagingDeadlines } from "../runs/device-staging.js";
import type { HostClient } from "../host-peer.js";

// DOCKER COMPOSE STACKS ON ONE OF THE OWNER'S COMPUTERS (schemas/device-stacks.ts), for the Deployments board: relayed
// to the machine's own tools (`list_stacks`, `stack_action`, `stack_logs`, `stack_inspect`, `deploy_stack`), which check
// the computer's switches themselves. The daemon adds no judgement of its own past the routes' floor: it refuses only
// what the machine could not answer (offline, an agent too old to have the tools), and passes a refusal on in the
// machine's words, which name the switch to flip. A deploy also packs the repository here and carries it over the
// link first (device-stack-bundle.ts, ../runs/device-staging.ts).

export type StackServices = Pick<Services, "hostHub" | "workspace">;

// Bounds on waiting for each tool, each past the machine's own bound on the work (tools/stacks/stacks.ts in _devices/machine),
// so a compose that overran arrives as the machine's answer saying so, and only a computer gone quiet is cut here. A
// read stops there at 25 s; the minute leaves room for a loaded machine to answer at all (device-commands.ts measured
// a 20 s budget cut mid-read at load 19.5).
const READ_DEADLINE_MS = 60_000;
// `pull` fetches images and `up` may build one: the machine stops either at ten minutes.
const OP_DEADLINE_MS = 10 * 60_000 + DEVICE_ANSWER_MARGIN_MS;
// A deploy copies the tree into the stack's folder and then builds and starts it, which the machine stops at ten
// minutes: the hub's ceiling on any one device call covers both.
const DEPLOY_DEADLINE_MS = DEVICE_CALL_CEILING_MS;
// Carrying the tree: a 2 MiB chunk that takes two minutes means the computer went quiet, and the commit unpacks the tar
// under the machine's own ten-minute bound (tools/programs/artifacts.ts in _devices/machine).
const STAGING_DEADLINES: StagingDeadlines = { chunkMs: QUICK_CALL_MS, commitMs: 10 * 60_000 + DEVICE_ANSWER_MARGIN_MS };

// What each part of this needs of the computer's agent, and how a refusal says what it could not do.
const STACKS: DeviceNeed = { feature: DEVICE_FEATURE_STACKS, to: "read or drive Docker compose stacks" };
const STACKS_INSPECT: DeviceNeed = { feature: DEVICE_FEATURE_STACKS_INSPECT, to: "inspect a Docker compose stack" };
const PROGRAMS: DeviceNeed = { feature: DEVICE_FEATURE_PROGRAMS, to: "receive what this sandbox sends" };
// (2026-11-25) A managed deploy's fields (a rendered `.env`, registry logins, hooks, health, pins): an older agent's args
// are strict and would refuse them, so it is refused here first, saying to update it.
const STACKS_MANAGED: DeviceNeed = { feature: DEVICE_FEATURE_STACKS_MANAGED, to: "take a stack this sandbox manages (its .env, registry logins, hooks, health checks and image pins)" };

// What the boards poll of each computer, one read shared by all of them (../runs/device-runs.ts createDevicePolls).
interface StackPolls {
    readonly stacks: DevicePolls<DeviceStacks>;
    readonly host: DevicePolls<HostStats>;
    readonly stackStats: DevicePolls<StackStats>;
    readonly stackConfig: DevicePolls<StackConfig>;
}

const POLL_FRESH_MS = 5_000;
const POLL_STALE_MS = 30_000;
const STACK_STATS_FRESH_MS = 3_000;
const STACK_STATS_STALE_MS = 15_000;
// A call that got no answer, or none that reads as one. A switched-off tool or an old agent has words of its own.
const unanswered = (_id: string, error: Error): boolean => error instanceof ORPCError && error.code === "BAD_GATEWAY";

// Kept per hub, whose connections they are read over: a daemon has one, and each suite's fake its own.
const pollsOfHub = new WeakMap<StackServices["hostHub"], StackPolls>();
const pollsOf = ({ hostHub }: Pick<StackServices, "hostHub">): StackPolls => {
    const held = pollsOfHub.get(hostHub);
    if (held !== undefined) {
        return held;
    }
    const options = { freshMs: POLL_FRESH_MS, staleMs: POLL_STALE_MS, silent: unanswered };
    const polls: StackPolls = {
        stacks: createDevicePolls(options),
        host: createDevicePolls(options),
        stackStats: createDevicePolls({ freshMs: STACK_STATS_FRESH_MS, staleMs: STACK_STATS_STALE_MS, silent: unanswered }),
        stackConfig: createDevicePolls(options),
    };
    pollsOfHub.set(hostHub, polls);
    return polls;
};

const forgetDeviceStacks = (polls: StackPolls, id: string): void => {
    polls.stacks.forget(id);
    polls.stackStats.forgetPrefix(`${id}\0`);
    polls.stackConfig.forgetPrefix(`${id}\0`);
};

// Something done to a computer's stacks: no listing read before it ended is given after it, however it ended.
export const changingStacks = async <T>(services: StackServices, id: string, change: () => Promise<T>): Promise<T> => {
    const polls = pollsOf(services);
    forgetDeviceStacks(polls, id);
    try {
        return await change();
    } finally {
        forgetDeviceStacks(polls, id);
    }
};

// Every compose project on the computer, as `list_stacks` reads them.
export const deviceStacks = async (services: StackServices, id: string): Promise<DeviceStacks> => {
    const client = deviceClientFor(services, id, [STACKS]);
    const ask = async () => parsedToolAnswer(id, "list_stacks", await relayTool(services, id, "list_stacks", {}, READ_DEADLINE_MS), DeviceStacksSchema);
    return await pollsOf(services).stacks.read(id, ask, client);
};

// (2026-11-25) How full the computer is (`host_stats`): its Docker and stacks disks, memory and load, for the Deployments
// extension's monitor (`GET /system/devices/{id}/host-stats`).
const HOST_STATS: DeviceNeed = { feature: DEVICE_FEATURE_HOST_STATS, to: "say how full its disks and memory are" };
export const deviceHostStats = async (services: StackServices, id: string): Promise<HostStats> => {
    const client = deviceClientFor(services, id, [HOST_STATS]);
    const ask = async () => parsedToolAnswer(id, "host_stats", await relayTool(services, id, "host_stats", {}, READ_DEADLINE_MS), HostStatsSchema);
    return await pollsOf(services).host.read(id, ask, client);
};

export const deviceStackOp = async (services: StackServices, input: DeviceStackOpInput): Promise<StackOpResult> => {
    deviceClientFor(services, input.id, [STACKS]);
    const act = () => relayTool(services, input.id, "stack_action", { name: input.name, op: input.op }, OP_DEADLINE_MS);
    return { output: await changingStacks(services, input.id, act) };
};

export const deviceStackLogs = async (services: StackServices, input: DeviceStackLogsInput): Promise<StackLogs> => {
    deviceClientFor(services, input.id, [STACKS]);
    const args = input.tail === undefined ? { name: input.name } : { name: input.name, tail: input.tail };
    return { text: await relayTool(services, input.id, "stack_logs", args, READ_DEADLINE_MS) };
};

// The machine checks ownership and resolves the service on every read. No caller-supplied container id or host path.
const inspectStack = async <T>(services: StackServices, id: string, args: StackInspectToolArgs, schema: z.ZodType<T>): Promise<T> => {
    deviceClientFor(services, id, [STACKS_INSPECT]);
    return parsedToolAnswer(id, "stack_inspect", await relayTool(services, id, "stack_inspect", args, READ_DEADLINE_MS), schema);
};

export const deviceStackStats = async (services: StackServices, { id, name }: DeviceStackInput): Promise<StackStats> => {
    const client = deviceClientFor(services, id, [STACKS_INSPECT]);
    const ask = async () => parsedToolAnswer(id, "stack_inspect", await relayTool(services, id, "stack_inspect", { name, view: "stats" }, READ_DEADLINE_MS), StackStatsSchema);
    return await pollsOf(services).stackStats.read(`${id}\0${name}`, ask, client);
};

export const deviceStackConfig = async (services: StackServices, { id, name }: DeviceStackInput): Promise<StackConfig> => {
    const client = deviceClientFor(services, id, [STACKS_INSPECT]);
    const ask = async () => parsedToolAnswer(id, "stack_inspect", await relayTool(services, id, "stack_inspect", { name, view: "config" }, READ_DEADLINE_MS), StackConfigSchema);
    return await pollsOf(services).stackConfig.read(`${id}\0${name}`, ask, client);
};

export const deviceStackFiles = async (services: StackServices, { id, name, service, path }: DeviceStackPathInput): Promise<StackFiles> =>
    await inspectStack(services, id, { name, view: "files", service, path }, StackFilesSchema);

export const deviceStackFile = async (services: StackServices, { id, name, service, path }: DeviceStackPathInput): Promise<StackFile> =>
    await inspectStack(services, id, { name, view: "file", service, path }, StackFileSchema);

export const deviceStackDiff = async (services: StackServices, { id, name, service }: DeviceStackServiceInput): Promise<StackDiff> =>
    await inspectStack(services, id, { name, view: "diff", service }, StackDiffSchema);

// What `deploy_stack` answers: the folder the stack now runs from, and what `docker compose up` printed.
const DeployedSchema = z.object({ path: z.string(), output: z.string() });

// A staging failure: the machine's own refusal (its "Run programs this sandbox sends" switch) in its words, anything
// else the link, with how far the bytes got.
const stagingFailure = (id: string, failure: Error, sent: number, size: number): ORPCError<string, unknown> =>
    failure instanceof ORPCError && failure.code === "FORBIDDEN"
        ? new ORPCError("FORBIDDEN", { message: failure.message })
        : new ORPCError("BAD_GATEWAY", { message: `Carrying the repository to "${id}" stopped after ${sizeLabel(sent)} of ${sizeLabel(size)}: ${errorMessage(failure)}` });

// The packed tree in the machine's staging, unpacked; answered from what is already there when this exact tree was
// carried before (a redeploy of the same commit sends nothing). The staging name is the stack's, cut to what the
// machine's folder names allow: it is only where the copy is taken from.
const staged = async (client: HostClient, id: string, name: string, packed: PackedTree): Promise<string> => {
    const bundle: StagedBundle = { name: `stack-${name}`.slice(0, 64), kind: "tar", fileName: `${name}.tar`, size: packed.size, sha256: packed.sha256 };
    const had = await alreadyStaged(client, bundle, QUICK_CALL_MS).catch((error: Error) => {
        throw stagingFailure(id, error, 0, packed.size);
    });
    if (had !== undefined) {
        return had;
    }
    const outcome = await stageBundle(client, bundle, createReadStream(packed.file, { highWaterMark: ARTIFACT_CHUNK_BYTES }), STAGING_DEADLINES);
    if ("failure" in outcome) {
        throw stagingFailure(id, outcome.failure, outcome.sent, packed.size);
    }
    return outcome.path;
};

// A workspace repository's last commit, run on the computer as a compose stack: packed here, carried into the
// machine's staging, then copied into the stack's folder there and brought up with `--build` by `deploy_stack`. The
// staging and the tool call both go to `input.id`'s own connection (the hub's `client` and `mcp` read the same entry,
// and nothing reroutes either), because the machine takes as `source` only a build staged in this sandbox's runs folder
// on that very agent: the WSL side of a PC cannot answer for its Windows side here.
export const deployDeviceStack = async (services: StackServices, input: DeviceStackDeployInput): Promise<DeviceStackDeployResult> => {
    const client = deviceClientFor(services, input.id, [STACKS, PROGRAMS]);
    const dir = await repoFolder(services.workspace.root, input.repo);
    const { commit, composeFile } = await committedStack(dir, input.repo, input.composeFile);
    const source = await withPackedTree(dir, input.repo, commit, (packed) => staged(client, input.id, input.name, packed));
    const args: DeployStackToolArgs = { source, name: input.name, composeFile, commit };
    const text = await changingStacks(services, input.id, () => relayTool(services, input.id, "deploy_stack", args, DEPLOY_DEADLINE_MS));
    const deployed = parsedToolAnswer(input.id, "deploy_stack", text, DeployedSchema);
    return { stack: input.name, path: deployed.path, commit, output: deployed.output };
};

// (2026-11-25) MANAGED DEPLOYS (managed-deploy.ts): the computer's client once its agent can take every part of one,
// refused before anything is packed or carried otherwise, in the hub's words (offline) or saying which update it needs.
// The deploy reads next whose stack it would replace, so the boards' last listing does not stand for it.
export const managedStackClient = (services: StackServices, id: string): HostClient => {
    const client = deviceClientFor(services, id, [STACKS, PROGRAMS, STACKS_MANAGED]);
    forgetDeviceStacks(pollsOf(services), id);
    return client;
};

// (2026-12-31) The same computer, asked whether it finishes a deploy by itself (`stackOperation`): one connected and able to
// take a managed stack may still be deployed to a step at a time, as before.
export const carriesOperations = (services: StackServices, id: string): boolean => deviceSupports(services.hostHub.state(id).facts, DEVICE_FEATURE_STACKS_OPERATIONS);

// What the managed deploy hands the machine besides the tree: the managed fields of deploy_stack's args, rendered already.
export type ManagedStackFields = Omit<DeployStackToolArgs, "source" | "name" | "composeFile" | "commit">;

export interface ManagedStackDeploy {
    // The device's connection key, as the hub keys it.
    readonly id: string;
    readonly name: string;
    readonly repo: string;
    // Already-resolved repository folder from `repoFolder`, when the caller resolved it for commit lookup.
    readonly dir?: string;
    // A full sha the repository holds (device-stack-bundle.ts exactCommit), and the compose file inside it.
    readonly commit: string;
    readonly composeFile: string;
    readonly fields: ManagedStackFields;
}

// The commit's tree in the machine's staging, and all of deploy_stack's arguments for it.
export const stagedDeploy = async (services: StackServices, input: ManagedStackDeploy): Promise<{ readonly client: HostClient; readonly args: DeployStackToolArgs }> => {
    const client = managedStackClient(services, input.id);
    const dir = input.dir ?? (await repoFolder(services.workspace.root, input.repo));
    const source = await withPackedTree(dir, input.repo, input.commit, (packed) => staged(client, input.id, input.name, packed));
    return { client, args: { source, name: input.name, composeFile: input.composeFile, commit: input.commit, ...input.fields } };
};

// The commit's tree, carried into the machine's staging (a tree it already holds is not sent again) and run there by
// `deploy_stack` with the managed fields, over `input.id`'s own connection throughout, as `deployDeviceStack` is. How it
// can end, by status, so a caller tells a refusal from a broken stack (the Deployments extension rolls back only on
// 422): nothing reached the stack on 400 (the repository), 403 (a switch the machine refused, in its words) or 409 (an
// agent offline or too old); 502 is a link that dropped while carrying (nothing ran) or while the machine deployed (it
// may have run), or an answer that could not be read; and 422 UNPROCESSABLE_CONTENT is the machine's own word that the
// deploy failed there (compose, a hook, health). `mask` puts every value the deploy carried back as its reference in
// whatever the machine said, the failure included.
export const deployManagedStack = async (services: StackServices, input: ManagedStackDeploy, mask: (text: string) => string): Promise<DeployStackToolResult> => {
    const { args } = await stagedDeploy(services, input);
    let text: string;
    try {
        text = await changingStacks(services, input.id, () => relayTool(services, input.id, "deploy_stack", args, DEPLOY_DEADLINE_MS));
    } catch (error) {
        // relayTool says FORBIDDEN for every answer the machine marked an error, which for deploy_stack is the deploy
        // failing there (its switches and the stack's owner were read by the stack list and the staging before this),
        // and BAD_GATEWAY for a link that dropped under the call.
        const said = error instanceof ORPCError && error.code === "FORBIDDEN";
        throw new ORPCError(said ? "UNPROCESSABLE_CONTENT" : "BAD_GATEWAY", { message: mask(errorMessage(error)) });
    }
    try {
        const result = parsedToolAnswer(input.id, "deploy_stack", text, DeployStackToolResultSchema);
        return { ...result, output: mask(result.output) };
    } catch (error) {
        // It ran and answered something else: what it did is unknown, as with a dropped link.
        throw new ORPCError("BAD_GATEWAY", { message: mask(errorMessage(error)) });
    }
};
