import { createHash } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { readTextIfExists, writeFileAtomic } from "@intentic/base/fs";
import { parseJsonWith } from "@intentic/base/json";
import {
    DeployStackToolArgsSchema,
    type StackOperation,
    StackOperationBackSchema,
    StackOperationIdSchema,
    StackOperationSchema,
    StackOperationWentBackSchema,
} from "@intentic/sandbox-contract/schemas/device-stacks";
import { z } from "zod";
import { baseDir } from "../../../../config.js";

/* THE OPERATIONS THIS COMPUTER HOLDS, one file each, `~/.intentic/machine/stack-operations/<sandbox>/<id>.json`. Written
   whole and flushed to the disk before the step it names begins, so after any stop the file says how far the operation can
   have come. It holds no secret: of the `.env` its digest, of the logins nothing, and what was printed with every value
   taken out (stack-state.ts hideSecrets).

   A file goes when its sandbox has collected it, leaving a stub for a week so the same id is never carried out twice; one
   nobody collects is kept three months. */

export const STEPS = ["accepted", "saving", "placing", "placed", "preDeploy", "pull", "up", "health", "postDeploy", "finishing"] as const;
export type Step = (typeof STEPS)[number];
export const reached = (step: Step, other: Step): boolean => STEPS.indexOf(step) >= STEPS.indexOf(other);

const ServiceImageSchema = z.object({ service: z.string(), ref: z.string(), id: z.string(), pin: z.string() });

const StoredSchema = z.object({
    id: StackOperationIdSchema,
    owner: z.string(),
    // What to run, its two secret parts taken out.
    deploy: DeployStackToolArgsSchema.omit({ env: true, registries: true }),
    // The digest of the `.env` it brings; none when it brings none.
    bringsEnv: z.string().optional(),
    back: StackOperationBackSchema.optional(),
    secretMarks: z.record(z.string(), z.string()).optional(),
    state: StackOperationSchema.shape.state,
    step: z.enum(STEPS),
    revision: z.number(),
    startedAt: z.number(),
    deadlineAt: z.number(),
    endedAt: z.number().optional(),
    // Read before anything changed: whether a deploy was there, whether it is the one `back` names, whether a stopped project
    // of another tool is taken over, and the image each service ran.
    found: z
        .object({ deployed: z.boolean(), goesBack: z.boolean(), takesOver: z.boolean(), envDigest: z.string().optional(), images: z.array(ServiceImageSchema) })
        .optional(),
    // While its files are being put back: how far that has to go. `files` for a deploy no container has felt, `all` for one
    // whose `up` had begun.
    undoing: z.enum(["files", "all"]).optional(),
    path: z.string(),
    output: z.string(),
    digests: z.record(z.string(), z.string()).optional(),
    envDigest: z.string().optional(),
    healthySeconds: z.number().optional(),
    error: z.string().optional(),
    wentBack: StackOperationWentBackSchema.optional(),
    // The process it runs right now, for an agent that finds it here after this one died (operation-process.ts).
    child: z.number().optional(),
    // Ended, and what was kept of the version before is gone.
    tidied: z.boolean().optional(),
});
export type StoredOperation = z.infer<typeof StoredSchema>;

const CollectedSchema = z.object({ id: StackOperationIdSchema, collectedAt: z.number() });
type Collected = z.infer<typeof CollectedSchema>;

export const isOver = (operation: Pick<StoredOperation, "state">): boolean => operation.state === "succeeded" || operation.state === "failed";

// As the sandbox reads it. One putting its files back with no version to go back to has simply not ended yet.
export const publicOf = (stored: StoredOperation): StackOperation => ({
    id: stored.id,
    name: stored.deploy.name,
    commit: stored.deploy.commit,
    state: stored.state,
    step: stored.step,
    revision: stored.revision,
    startedAt: stored.startedAt,
    deadlineAt: stored.deadlineAt,
    ...(stored.endedAt === undefined ? {} : { endedAt: stored.endedAt }),
    path: stored.path,
    output: stored.output,
    ...(stored.digests === undefined ? {} : { digests: stored.digests }),
    ...(stored.envDigest === undefined ? {} : { envDigest: stored.envDigest }),
    ...(stored.healthySeconds === undefined ? {} : { healthySeconds: stored.healthySeconds }),
    ...(stored.error === undefined ? {} : { error: stored.error }),
    ...(stored.wentBack === undefined ? {} : { back: stored.wentBack }),
    ...(stored.secretMarks === undefined ? {} : { secretMarks: stored.secretMarks }),
});

const COLLECTED_KEEP_MS = 7 * 24 * 60 * 60_000;
const UNCOLLECTED_KEEP_MS = 90 * 24 * 60 * 60_000;

const operationsRoot = (): string => join(baseDir, "stack-operations");
// By the whole address, hashed: two sandboxes share no folder however alike their names are.
const folderOf = (root: string, owner: string): string => join(root, createHash("sha256").update(owner).digest("hex").slice(0, 16));

export type Known = { readonly kind: "operation"; readonly operation: StoredOperation } | { readonly kind: "collected"; readonly at: number };

export interface OperationStore {
    readonly get: (owner: string, id: string) => Promise<Known | undefined>;
    readonly put: (operation: StoredOperation) => Promise<void>;
    readonly collect: (owner: string, id: string, at: number) => Promise<void>;
    readonly forget: (operation: Pick<StoredOperation, "owner" | "id">) => Promise<void>;
    // Every operation here, whoever's, for an agent that starts: what a write cut off half-way left behind goes first. A
    // file that does not read as an operation is a newer agent's, and is left alone.
    readonly all: () => Promise<readonly StoredOperation[]>;
    // Removes what was collected or never asked for past its keeping.
    readonly prune: (now: number) => Promise<void>;
}

export const operationStore = (root: string = operationsRoot()): OperationStore => {
    const fileOf = (owner: string, id: string): string => join(folderOf(root, owner), `${id}.json`);
    const write = async (path: string, value: StoredOperation | Collected): Promise<void> =>
        await writeFileAtomic(path, `${JSON.stringify(value)}\n`, 0o600, { durable: true, syncUpTo: baseDir });
    const read = async (path: string): Promise<Known | undefined> => {
        const text = await readTextIfExists(path);
        if (text === undefined) {
            return undefined;
        }
        const collected = parseJsonWith(text, CollectedSchema);
        if (collected !== undefined) {
            return { kind: "collected", at: collected.collectedAt };
        }
        const operation = parseJsonWith(text, StoredSchema);
        return operation === undefined ? undefined : { kind: "operation", operation };
    };
    const every = async (): Promise<string[]> => {
        const folders = (await readdir(root).catch(undefinedIfMissing)) ?? [];
        const listed = await Promise.all(folders.map(async (folder) => ((await readdir(join(root, folder)).catch(() => [])) as string[]).map((name) => join(root, folder, name))));
        return listed.flat();
    };
    // A write cut off half-way leaves its staging file, `.<id>.json.<random>.tmp` (base/fs.ts stagingOf).
    const files = async (): Promise<string[]> => (await every()).filter((path) => path.endsWith(".json"));
    const leftovers = async (): Promise<string[]> => (await every()).filter((path) => path.endsWith(".tmp"));
    return {
        get: async (owner, id) => {
            const known = await read(fileOf(owner, id));
            return known?.kind === "operation" && known.operation.owner !== owner ? undefined : known;
        },
        put: async (operation) => await write(fileOf(operation.owner, operation.id), operation),
        collect: async (owner, id, at) => await write(fileOf(owner, id), { id, collectedAt: at }),
        forget: async ({ owner, id }) => await rm(fileOf(owner, id), { force: true }),
        all: async () => {
            for (const path of await leftovers()) {
                await rm(path, { force: true });
            }
            const known = await Promise.all((await files()).map(read));
            return known.flatMap((one) => (one?.kind === "operation" ? [one.operation] : [])).toSorted((a, b) => a.startedAt - b.startedAt);
        },
        prune: async (now) => {
            for (const path of await files()) {
                const known = await read(path);
                const expired =
                    known?.kind === "collected"
                        ? now - known.at >= COLLECTED_KEEP_MS
                        : known?.operation !== undefined && isOver(known.operation) && now - (known.operation.endedAt ?? now) >= UNCOLLECTED_KEEP_MS;
                if (expired) {
                    await rm(path, { force: true });
                }
            }
        },
    };
};
