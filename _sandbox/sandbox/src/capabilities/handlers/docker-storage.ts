import { stat } from "node:fs/promises";
import { undefinedIfMissing } from "@intentic/base/errors";
import { request } from "node:http";
import type { StorageCleanResult, StorageItem } from "@intentic/sandbox-contract/schemas/metrics";
import type { Logger } from "pino";
import { z } from "zod";
import { DOCKER_PANEL_KEY } from "../../ports/panel-keys.js";
// Type only: a value import from system/ would close a cycle between the subsystems (daemon-boundaries).
import type { PressureRelief } from "../../system/resources/storage/disk-pressure.js";
import type { EngineUsage } from "../../system/resources/storage/storage-scan.js";
import { AGENTS_DOCKER_HOST, STACK_LABEL } from "./docker-prune.js";

/* THE AGENTS' DOCKER ON THE STORAGE CARD (2026-12-13). On a local device the nested engine keeps its data root on a
   mount of its own, which the Storage walk never reaches: on the intentic sandbox on rog that was 98 GB of the disk's
   811 GB used (66 GB of images, 2 of 65 in use; 11.4 GB of volumes, 57 of 58 mounted by nothing; 20.5 GB of build cache),
   all of it missing from the card, which offered no way to free any. The daily prune (docker-prune.ts) keeps tagged
   images, every volume and 5 GB of build cache by design, so none of it ever went.

   The engine says what it holds, through its own API on the socket the docker capability's dockerd listens on, and only
   while that dockerd runs under this daemon: a socket some other engine answers on (a host's, mounted in) is never
   measured, pruned or relieved from here. Three uses:
   - the scan's `docker` category: what the engine holds and what a clean would free now;
   - the card's clean, which the owner confirms: stopped containers and unused images a day old, every volume no
     container mounts (with what it holds), and all unused build cache, last so that what the pruned images shared goes too;
   - a disk-pressure relief, taken unasked, so only what comes back by itself: unused build cache, dangling images,
     stopped containers a day old and unused images a week old. Never a volume: what one holds is nobody's to guess, and
     never a container of a compose project (2026-12-19): a stack stopped for a day is a deployment asleep, and its
     `compose start` finds its containers where they were. With those left, the image prune takes none of the stack's
     images either, since docker never removes an image any container, stopped or not, was made from. */

const SOCKET = AGENTS_DOCKER_HOST.replace(/^unix:\/\//u, "");

// Pinned so a prune's filters mean what they say here: from 1.42 a volume prune takes anonymous volumes only unless
// told `all`, where an older default took named ones too. An engine too old for it refuses, and nothing is pruned.
const PRUNE_API = "/v1.42";

// Images and stopped containers younger than this stay: one an agent just built or stopped may be about to run again.
const FRESH = "24h";

// The engine sizes every volume by walking it: 65 s for 58 volumes on rog. Everything else answers in seconds.
const VOLUMES_TIMEOUT_MS = 110_000;
const SIZES_TIMEOUT_MS = 30_000;
const PRUNE_TIMEOUT_MS = 10 * 60_000;
const LIST_TIMEOUT_MS = 30_000;

// Parts listed on the card, as the walk lists a category's.
const ITEMS_SHOWN = 8;

// One call to the engine, its JSON body read by `schema` (an empty body as `{}`); throws on no answer, a refusal or a
// body the schema refuses.
export type EngineCall = <T>(method: "GET" | "POST", path: string, timeoutMs: number, schema: z.ZodType<T>) => Promise<T>;

const callEngine: EngineCall = (method, path, timeoutMs, schema) =>
    new Promise((resolve, reject) => {
        const asked = request({ socketPath: SOCKET, method, path, timeout: timeoutMs, headers: { host: "docker" } }, (response) => {
            const chunks: Buffer[] = [];
            response.on("data", (chunk: Buffer) => chunks.push(chunk));
            response.on("end", () => {
                const body = Buffer.concat(chunks).toString("utf8");
                const status = response.statusCode ?? 0;
                if (status < 200 || status >= 300) {
                    reject(new Error(`docker ${method} ${path}: ${String(status)} ${body.slice(0, 300)}`));
                    return;
                }
                try {
                    resolve(schema.parse(body.trim() === "" ? {} : JSON.parse(body)));
                } catch (error) {
                    reject(error instanceof Error ? error : new Error(String(error)));
                }
            });
            response.on("error", reject);
        });
        asked.on("timeout", () => asked.destroy(new Error(`docker ${method} ${path}: no answer in ${String(timeoutMs)} ms`)));
        asked.on("error", reject);
        asked.end();
    });

const filters = (value: Readonly<Record<string, readonly string[]>>): string => `filters=${encodeURIComponent(JSON.stringify(value))}`;

// What `GET /system/df` answers, as far as this reads it. Newer engines say each kind twice, as a top-level list and as
// a `…Usage` summary holding the same items; either is read.
const ImageSchema = z.object({
    Id: z.string(),
    RepoTags: z.array(z.string()).nullish(),
    Created: z.number(),
    Size: z.number(),
    // -1 where the engine did not work it out.
    SharedSize: z.number(),
    Containers: z.number(),
});
const ContainerSchema = z.object({ Created: z.number(), State: z.string(), SizeRw: z.number().nullish() });
const VolumeSchema = z.object({
    Name: z.string(),
    // Size -1 where the engine could not measure it.
    UsageData: z.object({ Size: z.number(), RefCount: z.number() }).nullish(),
});
const CacheSchema = z.object({ Size: z.number(), InUse: z.boolean(), Shared: z.boolean() });
const itemsOf = <T extends z.ZodType>(item: T) => z.object({ Items: z.array(item).nullish() }).nullish();
const DiskUsageSchema = z.object({
    LayersSize: z.number().nullish(),
    Images: z.array(ImageSchema).nullish(),
    Containers: z.array(ContainerSchema).nullish(),
    Volumes: z.array(VolumeSchema).nullish(),
    BuildCache: z.array(CacheSchema).nullish(),
    ImageUsage: z.object({ Items: z.array(ImageSchema).nullish(), TotalSize: z.number().nullish() }).nullish(),
    ContainerUsage: itemsOf(ContainerSchema),
    VolumeUsage: itemsOf(VolumeSchema),
    BuildCacheUsage: itemsOf(CacheSchema),
});
type DiskUsage = z.infer<typeof DiskUsageSchema>;

export interface EngineDiskUse {
    readonly layersBytes: number;
    readonly images: readonly z.infer<typeof ImageSchema>[];
    readonly containers: readonly z.infer<typeof ContainerSchema>[];
    // Absent when the engine did not finish sizing them in time: the rest is still worth saying.
    readonly volumes?: readonly z.infer<typeof VolumeSchema>[];
    readonly cache: readonly z.infer<typeof CacheSchema>[];
}

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + Math.max(0, value), 0);

const diskUseOf = (sizes: DiskUsage, volumes: DiskUsage | undefined): EngineDiskUse => {
    const images = sizes.ImageUsage?.Items ?? sizes.Images ?? [];
    const use = {
        layersBytes: sizes.ImageUsage?.TotalSize ?? sizes.LayersSize ?? sum(images.map((image) => image.Size)),
        images,
        containers: sizes.ContainerUsage?.Items ?? sizes.Containers ?? [],
        cache: sizes.BuildCacheUsage?.Items ?? sizes.BuildCache ?? [],
    };
    if (volumes === undefined) {
        return use;
    }
    return { ...use, volumes: volumes.VolumeUsage?.Items ?? volumes.Volumes ?? [] };
};

// What only this image holds: the layers it shares with another image stay while that one does.
const uniqueBytes = (image: z.infer<typeof ImageSchema>): number => Math.max(0, image.Size - Math.max(0, image.SharedSize));

const imageName = (image: z.infer<typeof ImageSchema>): string =>
    image.RepoTags?.find((tag) => tag !== "<none>:<none>") ?? image.Id.replace(/^sha256:/u, "").slice(0, 12);

// A volume docker named itself is 64 hex digits; twelve tell it apart, as `docker volume ls` would.
const volumeName = (name: string): string => (/^[0-9a-f]{64}$/u.test(name) ? name.slice(0, 12) : name);

const DAY_S = 24 * 60 * 60;
const RUNNING_STATES = new Set(["running", "paused", "restarting"]);

// The engine's figures as the card shows them: everything it holds, what the card's clean would take now by the same
// rules its prunes apply, and its biggest parts by name. The images' share undercounts where two unused images share a
// layer, and the build cache's where a pruned image held a record: a clean frees at least this.
export const engineUsageOf = (use: EngineDiskUse, nowMs: number): EngineUsage => {
    const nowS = nowMs / 1000;
    const settled = (createdS: number): boolean => nowS - createdS >= DAY_S;
    const volumeBytes = (volume: z.infer<typeof VolumeSchema>): number => Math.max(0, volume.UsageData?.Size ?? 0);
    const containerBytes = sum(use.containers.map((container) => container.SizeRw ?? 0));
    const cacheBytes = sum(use.cache.filter((record) => !record.Shared).map((record) => record.Size));
    const volumes = use.volumes ?? [];
    const cleanable =
        sum(use.images.filter((image) => image.Containers === 0 && settled(image.Created)).map(uniqueBytes)) +
        sum(use.containers.filter((container) => !RUNNING_STATES.has(container.State) && settled(container.Created)).map((container) => container.SizeRw ?? 0)) +
        sum(volumes.filter((volume) => volume.UsageData?.RefCount === 0).map(volumeBytes)) +
        sum(use.cache.filter((record) => !record.InUse && !record.Shared).map((record) => record.Size));
    const items: StorageItem[] = [
        ...use.images.map((image) => ({ path: `image ${imageName(image)}`, bytes: uniqueBytes(image) })),
        ...volumes.map((volume) => ({ path: `volume ${volumeName(volume.Name)}`, bytes: volumeBytes(volume) })),
        { path: "build cache", bytes: cacheBytes },
        { path: "containers", bytes: containerBytes },
    ];
    return {
        bytes: use.layersBytes + containerBytes + sum(volumes.map(volumeBytes)) + cacheBytes,
        cleanableBytes: cleanable,
        items: items
            .filter((item) => item.bytes > 0)
            .toSorted((left, right) => right.bytes - left.bytes || left.path.localeCompare(right.path))
            .slice(0, ITEMS_SHOWN),
    };
};

// One prune as the engine's API takes it, and what its answer lists as gone.
interface EnginePrune {
    readonly what: string;
    readonly path: string;
    readonly gone: "ContainersDeleted" | "ImagesDeleted" | "VolumesDeleted" | "CachesDeleted";
}

const containersPrune = (until: string): EnginePrune => ({
    what: "stopped containers",
    path: `${PRUNE_API}/containers/prune?${filters({ until: [until] })}`,
    gone: "ContainersDeleted",
});
const strayContainersPrune = (until: string): EnginePrune => ({
    what: "stopped containers no stack owns",
    path: `${PRUNE_API}/containers/prune?${filters({ until: [until], "label!": [STACK_LABEL] })}`,
    gone: "ContainersDeleted",
});
const imagesPrune = (until: string): EnginePrune => ({
    what: "unused images",
    path: `${PRUNE_API}/images/prune?${filters({ dangling: ["false"], until: [until] })}`,
    gone: "ImagesDeleted",
});
const CACHE_PRUNE: EnginePrune = { what: "build cache", path: `${PRUNE_API}/build/prune?all=true`, gone: "CachesDeleted" };

// The card's clean, in order: containers first, so the images and volumes only they held go with the prunes after them;
// build cache last, so the records the pruned images shared go too.
export const CLEAN_PRUNES: readonly EnginePrune[] = [
    containersPrune(FRESH),
    imagesPrune(FRESH),
    { what: "unused volumes", path: `${PRUNE_API}/volumes/prune?${filters({ all: ["true"] })}`, gone: "VolumesDeleted" },
    CACHE_PRUNE,
];

// What a short disk gives up unasked, cheapest to make again first. Untagged images by docker's own definition of dangling.
export const RELIEF_PRUNES: readonly EnginePrune[] = [
    CACHE_PRUNE,
    { what: "dangling images", path: `${PRUNE_API}/images/prune`, gone: "ImagesDeleted" },
    strayContainersPrune(FRESH),
    { ...imagesPrune("168h"), what: "unused images a week old" },
    CACHE_PRUNE,
];

const PruneAnswerSchema = z.object({
    SpaceReclaimed: z.number().nullish(),
    ContainersDeleted: z.array(z.unknown()).nullish(),
    ImagesDeleted: z.array(z.object({ Untagged: z.string().nullish(), Deleted: z.string().nullish() })).nullish(),
    VolumesDeleted: z.array(z.unknown()).nullish(),
    CachesDeleted: z.array(z.unknown()).nullish(),
});

export interface DockerStorageDeps {
    // services.processes: whether the dockerd session (DOCKER_PANEL_KEY) is running, started or adopted at boot.
    readonly processes: { readonly running: (key: string) => boolean };
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly call?: EngineCall;
    readonly now?: () => number;
}

export interface DockerStorage {
    // Undefined while the engine is not this daemon's or not running: there is nothing here to measure.
    readonly measure: () => Promise<EngineUsage | undefined>;
    readonly clean: () => Promise<Omit<StorageCleanResult, "category">>;
    readonly relief: (historyRoot: string) => PressureRelief;
}

const NOTHING: Omit<StorageCleanResult, "category"> = { freedBytes: 0, removed: 0, kept: 0, failed: 0 };

export const createDockerStorage = (deps: DockerStorageDeps): DockerStorage => {
    const call = deps.call ?? callEngine;
    const now = deps.now ?? Date.now;
    const ours = (): boolean => deps.processes.running(DOCKER_PANEL_KEY);

    // Each prune's answer: what it reclaimed and how many things it lists gone; undefined where it failed.
    const prune = async (step: EnginePrune): Promise<{ readonly bytes: number; readonly gone: number } | undefined> => {
        try {
            const answer = await call("POST", step.path, PRUNE_TIMEOUT_MS, PruneAnswerSchema);
            // An image removal lists every tag it untagged and every layer it deleted; an untagged image only the latter.
            const gone =
                step.gone === "ImagesDeleted"
                    ? (answer.ImagesDeleted ?? []).filter((entry) => entry.Untagged != null).length ||
                      (answer.ImagesDeleted ?? []).filter((entry) => entry.Deleted != null).length
                    : (answer[step.gone]?.length ?? 0);
            const bytes = answer.SpaceReclaimed ?? 0;
            deps.logger.info({ what: step.what, bytes, gone }, "docker: pruned for the Storage card");
            return { bytes, gone };
        } catch (error) {
            deps.logger.warn({ err: error, what: step.what }, "docker: a Storage prune failed");
            return undefined;
        }
    };

    // Images, containers and volumes the engine still lists after a clean: kept because something uses them or they
    // are from the last day. Build cache records are not counted: they are hundreds, and none of them is a thing to name.
    const remaining = async (): Promise<number> => {
        const listed = z.array(z.object({}));
        const [images, containers, volumes] = await Promise.all([
            call("GET", `${PRUNE_API}/images/json`, LIST_TIMEOUT_MS, listed),
            call("GET", `${PRUNE_API}/containers/json?all=true`, LIST_TIMEOUT_MS, listed),
            call("GET", `${PRUNE_API}/volumes`, LIST_TIMEOUT_MS, z.object({ Volumes: listed.nullish() })),
        ]);
        return images.length + containers.length + (volumes.Volumes?.length ?? 0);
    };

    return {
        measure: async () => {
            if (!ours()) {
                return undefined;
            }
            const read = (query: string, timeoutMs: number): Promise<DiskUsage> => call("GET", `/system/df?${query}`, timeoutMs, DiskUsageSchema);
            const [sizes, volumes] = await Promise.all([
                read("type=image&type=container&type=build-cache", SIZES_TIMEOUT_MS),
                read("type=volume", VOLUMES_TIMEOUT_MS).catch((error: Error) => {
                    deps.logger.warn({ err: error }, "docker: the engine did not size its volumes; Storage shows the rest");
                    return undefined;
                }),
            ]);
            return engineUsageOf(diskUseOf(sizes, volumes), now());
        },
        clean: async () => {
            if (!ours()) {
                return NOTHING;
            }
            let freedBytes = 0;
            let removed = 0;
            let failed = 0;
            for (const step of CLEAN_PRUNES) {
                const done = await prune(step);
                freedBytes += done?.bytes ?? 0;
                removed += step === CACHE_PRUNE ? 0 : (done?.gone ?? 0);
                failed += done === undefined ? 1 : 0;
            }
            const kept = await remaining().catch((error: Error) => {
                deps.logger.warn({ err: error }, "docker: could not count what the clean kept");
                return 0;
            });
            return { freedBytes, removed, kept, failed };
        },
        relief: (historyRoot) => ({
            name: "the agents' Docker: build cache and unused images",
            free: async (enough) => {
                if (!ours() || !(await sharesDisk(call, historyRoot))) {
                    return 0;
                }
                let freed = 0;
                for (const step of RELIEF_PRUNES) {
                    if (await enough()) {
                        break;
                    }
                    freed += ((await prune(step))?.bytes ?? 0) > 0 ? 1 : 0;
                }
                return freed;
            },
        }),
    };
};

// Whether the engine's data root is on the history volume's filesystem, so that pruning it gives that volume room.
const sharesDisk = async (call: EngineCall, historyRoot: string): Promise<boolean> => {
    // allow(silent-catch): an engine that will not say where its data is gives the volume nothing anyone can count on
    const info = await call("GET", `${PRUNE_API}/info`, LIST_TIMEOUT_MS, z.object({ DockerRootDir: z.string() })).catch(() => undefined);
    if (info === undefined) {
        return false;
    }
    const [root, history] = await Promise.all([stat(info.DockerRootDir).catch(undefinedIfMissing), stat(historyRoot).catch(undefinedIfMissing)]);
    return root !== undefined && history !== undefined && root.dev === history.dev;
};
