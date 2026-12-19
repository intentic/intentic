import type { z } from "zod";
import { DOCKER_PANEL_KEY } from "../../ports/panel-keys.js";
import { CLEAN_PRUNES, createDockerStorage, type EngineCall, engineUsageOf, RELIEF_PRUNES } from "./docker-storage.js";

// The agents' Docker on the Storage card, against a fake engine: what its figures say, which prunes a clean and a short
// disk run, and that nothing is asked of an engine this daemon did not start.

const NOW = Date.UTC(2026, 11, 13, 12);
const DAY_S = 24 * 60 * 60;
const nowS = NOW / 1000;
const GB = 1e9;

const silent = { info: () => undefined, warn: () => undefined };

// An engine answering from a table of paths; every call is recorded, and a path the table lacks fails as a refusal would.
const fakeEngine = (answers: Readonly<Record<string, unknown>>) => {
    const asked: string[] = [];
    const call: EngineCall = async <T>(method: "GET" | "POST", path: string, _timeoutMs: number, schema: z.ZodType<T>): Promise<T> => {
        asked.push(`${method} ${path}`);
        const key = Object.keys(answers).find((prefix) => `${method} ${path}`.startsWith(prefix));
        if (key === undefined) {
            throw new Error(`docker ${method} ${path}: 404`);
        }
        return schema.parse(answers[key]);
    };
    return { call, asked };
};

const image = (over: { Id: string; Size: number; SharedSize?: number; Containers?: number; ageDays?: number; RepoTags?: string[] }) => ({
    Id: over.Id,
    RepoTags: over.RepoTags ?? [],
    Created: nowS - (over.ageDays ?? 30) * DAY_S,
    Size: over.Size,
    SharedSize: over.SharedSize ?? 0,
    Containers: over.Containers ?? 0,
});

describe("engineUsageOf", () => {
    test("counts layers once, takes what a clean would, and names the biggest parts", () => {
        const usage = engineUsageOf(
            {
                layersBytes: 20 * GB,
                images: [
                    image({ Id: "sha256:aaa", RepoTags: ["intentic-sandbox:dev"], Size: 9 * GB, SharedSize: 7 * GB, Containers: 1 }),
                    image({ Id: "sha256:bbb", RepoTags: ["sandbox:1.369.0"], Size: 8 * GB, SharedSize: 7 * GB }),
                    // Built an hour ago: an agent may be about to run it.
                    image({ Id: "sha256:ccc", RepoTags: ["<none>:<none>"], Size: 3 * GB, ageDays: 0.04 }),
                ],
                containers: [
                    { Created: nowS - 2 * DAY_S, State: "running", SizeRw: 1e6 },
                    { Created: nowS - 2 * DAY_S, State: "exited", SizeRw: 2e6 },
                ],
                volumes: [
                    { Name: "intentic-os-podman-store", UsageData: { Size: 3.7 * GB, RefCount: 0 } },
                    { Name: "a".repeat(64), UsageData: { Size: 0.8 * GB, RefCount: 1 } },
                    // The engine could not measure this one.
                    { Name: "broken", UsageData: { Size: -1, RefCount: 0 } },
                ],
                cache: [
                    { Size: 5 * GB, InUse: false, Shared: false },
                    { Size: 1 * GB, InUse: true, Shared: false },
                    // An image holds this layer: pruning the record frees nothing.
                    { Size: 4 * GB, InUse: false, Shared: true },
                ],
            },
            NOW,
        );
        expect(usage.bytes).toBe(20 * GB + 3e6 + 4.5 * GB + 6 * GB);
        // The old unused image's own layers, the stopped container, the unmounted volume and the idle cache.
        expect(usage.cleanableBytes).toBe(1 * GB + 2e6 + 3.7 * GB + 5 * GB);
        expect(usage.items.map((item) => item.path)).toEqual([
            "build cache",
            "volume intentic-os-podman-store",
            // Untagged: named by its id, as `docker images` would.
            "image ccc",
            "image intentic-sandbox:dev",
            "image sandbox:1.369.0",
            `volume ${"a".repeat(12)}`,
            "containers",
        ]);
    });

    test("without the volumes' sizes, the rest is still said", () => {
        const usage = engineUsageOf({ layersBytes: GB, images: [], containers: [], cache: [] }, NOW);
        expect(usage).toEqual({ bytes: GB, cleanableBytes: 0, items: [] });
    });
});

describe("createDockerStorage", () => {
    const running = (on: boolean) => ({ running: (key: string) => on && key === DOCKER_PANEL_KEY });

    test("an engine this daemon did not start is never asked anything", async () => {
        const engine = fakeEngine({});
        const docker = createDockerStorage({ processes: running(false), logger: silent, call: engine.call, now: () => NOW });
        expect(await docker.measure()).toBeUndefined();
        expect(await docker.clean()).toEqual({ freedBytes: 0, removed: 0, kept: 0, failed: 0 });
        expect(await docker.relief("/history").free(async () => false)).toBe(0);
        expect(engine.asked).toEqual([]);
    });

    test("measures sizes and volumes apart, and a volume sizing that fails leaves the rest", async () => {
        const engine = fakeEngine({
            "GET /system/df?type=image": {
                LayersSize: 2 * GB,
                Images: [image({ Id: "sha256:ddd", RepoTags: ["shop-api:dev"], Size: 2 * GB })],
                Containers: [],
                BuildCache: [{ Size: GB, InUse: false, Shared: false }],
            },
        });
        const docker = createDockerStorage({ processes: running(true), logger: silent, call: engine.call, now: () => NOW });
        expect(await docker.measure()).toEqual({
            bytes: 3 * GB,
            cleanableBytes: 3 * GB,
            items: [
                { path: "image shop-api:dev", bytes: 2 * GB },
                { path: "build cache", bytes: GB },
            ],
        });
        expect(engine.asked).toEqual(["GET /system/df?type=image&type=container&type=build-cache", "GET /system/df?type=volume"]);
    });

    test("reads a newer engine's usage summaries as well as the older lists", async () => {
        const engine = fakeEngine({
            "GET /system/df?type=image": {
                ImageUsage: { TotalSize: 5 * GB, Items: [image({ Id: "sha256:eee", RepoTags: ["onlyoffice:9.4"], Size: 5 * GB })] },
                BuildCacheUsage: { Items: [] },
            },
            "GET /system/df?type=volume": { VolumeUsage: { Items: [{ Name: "shop-db", UsageData: { Size: GB, RefCount: 0 } }] } },
        });
        const docker = createDockerStorage({ processes: running(true), logger: silent, call: engine.call, now: () => NOW });
        expect(await docker.measure()).toMatchObject({ bytes: 6 * GB, cleanableBytes: 6 * GB });
    });

    test("a clean prunes containers, images, volumes and then build cache, and says what it freed and kept", async () => {
        const engine = fakeEngine({
            "POST /v1.42/containers/prune": { ContainersDeleted: ["c1"], SpaceReclaimed: 10 },
            "POST /v1.42/images/prune": {
                ImagesDeleted: [{ Untagged: "sandbox:1.369.0" }, { Deleted: "sha256:1" }, { Deleted: "sha256:2" }],
                SpaceReclaimed: 8 * GB,
            },
            "POST /v1.42/volumes/prune": { VolumesDeleted: ["intentic-os-podman-store", "b"], SpaceReclaimed: 3 * GB },
            "POST /v1.42/build/prune": { CachesDeleted: ["x", "y", "z"], SpaceReclaimed: 5 * GB },
            "GET /v1.42/images/json": [{}, {}],
            "GET /v1.42/containers/json": [{}],
            "GET /v1.42/volumes": { Volumes: [{}] },
        });
        const docker = createDockerStorage({ processes: running(true), logger: silent, call: engine.call, now: () => NOW });
        expect(await docker.clean()).toEqual({ freedBytes: 16 * GB + 10, removed: 4, kept: 4, failed: 0 });
        expect(engine.asked.slice(0, 4)).toEqual(CLEAN_PRUNES.map((prune) => `POST ${prune.path}`));
        expect(decodeURIComponent(engine.asked[1] ?? "")).toContain(`{"dangling":["false"],"until":["24h"]}`);
        expect(decodeURIComponent(engine.asked[2] ?? "")).toContain(`{"all":["true"]}`);
    });

    test("a prune the engine refuses is counted failed, and the others still run", async () => {
        const engine = fakeEngine({
            "POST /v1.42/containers/prune": {},
            "POST /v1.42/volumes/prune": {},
            "POST /v1.42/build/prune": { SpaceReclaimed: 7 },
            "GET /v1.42/volumes": {},
            "GET /v1.42/": [],
        });
        const docker = createDockerStorage({ processes: running(true), logger: silent, call: engine.call, now: () => NOW });
        expect(await docker.clean()).toEqual({ freedBytes: 7, removed: 0, kept: 0, failed: 1 });
    });

    test("a short disk takes only what comes back by itself, never a volume, and stops once there is room", async () => {
        expect(RELIEF_PRUNES.some((prune) => prune.path.includes("volumes"))).toBe(false);
        const engine = fakeEngine({
            "GET /v1.42/info": { DockerRootDir: "/" },
            "POST /v1.42/build/prune": { SpaceReclaimed: GB },
            "POST /v1.42/images/prune": { SpaceReclaimed: 0 },
        });
        const docker = createDockerStorage({ processes: running(true), logger: silent, call: engine.call, now: () => NOW });
        let checks = 0;
        // Room after the first two prunes: the build cache, then the dangling images.
        expect(await docker.relief("/").free(async () => ++checks > 2)).toBe(1);
        expect(engine.asked).toEqual(["GET /v1.42/info", `POST ${RELIEF_PRUNES[0]?.path}`, `POST ${RELIEF_PRUNES[1]?.path}`]);
    });

    test("a short disk never takes a container of a compose stack, stopped or not, nor a volume", () => {
        const containerStep = RELIEF_PRUNES.find((prune) => prune.gone === "ContainersDeleted");
        const decoded = decodeURIComponent(containerStep?.path ?? "");
        expect(decoded).toContain(`"label!":["com.docker.compose.project"]`);
        expect(decoded).toContain(`"until":["24h"]`);
        // The card's own clean, which the owner confirms, is the one that takes every stopped container a day old.
        const cleanStep = CLEAN_PRUNES.find((prune) => prune.gone === "ContainersDeleted");
        expect(decodeURIComponent(cleanStep?.path ?? "")).not.toContain("label!");
    });

    test("an engine whose data is on another disk than the history volume is not pruned for it", async () => {
        const engine = fakeEngine({ "GET /v1.42/info": { DockerRootDir: "/nonexistent-docker-root" } });
        const docker = createDockerStorage({ processes: running(true), logger: silent, call: engine.call, now: () => NOW });
        expect(await docker.relief("/").free(async () => false)).toBe(0);
        expect(engine.asked).toEqual(["GET /v1.42/info"]);
    });
});
