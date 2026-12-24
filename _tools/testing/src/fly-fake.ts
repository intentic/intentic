/* Shared stateful Fly Machines API fake installed over globalThis.fetch; model exactly the hosted fly.ts client's routes.
 * Keep machine/volume/snapshot state coherent (including fork sizes and readiness); unknown requests fail loudly with 404.
 * Named faults deterministically exercise capacity, snapshot and startup failures instead of relying on timing/luck. */

/** A machine as this fake holds it; `exit` is what a probe or a killed process left behind. */
export interface FakeFlyMachine {
    readonly id: string;
    readonly app: string;
    region: string;
    state: string;
    config: Record<string, unknown>;
    createdAt: string;
    updatedAt: string;
    exit?: { exitCode?: number; oomKilled?: boolean };
    /** The memory snapshot a suspend left, until a stop, a config change or its resume spends it. */
    snapshot?: boolean;
    /** How its last start brought it up: from a snapshot, or by booting. */
    cameUp?: "resumed" | "booted";
}

export interface FakeFlyVolume {
    readonly id: string;
    readonly app: string;
    region: string;
    sizeGb: number;
    state: string;
    /** Bytes written, which a fork or a restore carries across and an extend leaves alone. */
    usedBytes: number;
}

export interface FakeFlySnapshot {
    readonly id: string;
    readonly volumeId: string;
    status: string;
    createdAt: string;
    sizeBytes: number;
}

/** One request the platform made, as the assertions read it: the method, the URL's path, and the decoded body. */
export interface FakeFlyCall {
    readonly method: string;
    readonly path: string;
    readonly url: string;
    readonly body?: unknown;
}

export interface FakeFlyFaults {
    /** Every `POST …/machines` and `POST …/volumes` is refused in Fly's own out-of-capacity words. */
    readonly atCapacity?: boolean;
    /** Snapshots are taken but never leave `running`, so nothing may be restored from one, and Fly takes no other. */
    readonly snapshotNeverFinishes?: boolean;
    /** A start is accepted and the machine stays where it was: the shape of a host that will not take it. */
    readonly machineWontStart?: boolean;
    /** A start of a machine whose config names this image is accepted and leaves it stopped: a new version that
     * will not boot, while the one before it still does. */
    readonly imageWontStart?: string;
    /** A start that takes leaves the machine `starting` for this many reads of it before it reads `started`; with
     * `Infinity` it never does. What a slow boot looks like to anything that needs `started` rather than a start. */
    readonly startingReads?: number;
    /** A start of a suspended machine is refused for as long as its snapshot stands; one without it boots. */
    readonly snapshotWontResume?: boolean;
    /** Every request answers this status with Fly's error envelope; for the "provider is down" branches. */
    readonly status?: number;
}

/** What a command run in a machine answered (`POST …/machines/{id}/exec`), in Fly's field names. */
export interface FakeFlyExecAnswer {
    readonly exit_code: number;
    readonly stdout: string;
    readonly stderr: string;
}

/** What a command run in a machine answers; a test replaces `answer` to play another planner. */
export interface FakeFlyCommands {
    answer: (machine: FakeFlyMachine, command: readonly string[]) => FakeFlyExecAnswer;
}

/** The planner line an image with a current conversion engine prints over data it can convert. */
export const CLEAR_STATE_PLAN = {
    plan: 1,
    version: "9.9.9",
    engine: 0,
    digest: "fake",
    ok: true,
    downgrade: false,
    failures: [],
    steps: [],
    converts: [],
    files: [],
};

const BASE = "https://api.machines.dev/v1";

const json = (payload: unknown, status = 200): Response =>
    new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
const refuse = (status: number, message: string): Response => json({ error: message }, status);

interface Route {
    readonly method: string;
    readonly pattern: RegExp;
    readonly handle: (match: RegExpExecArray, body: Record<string, unknown>) => Response;
}

/** What a command run in a machine answers until a test says otherwise: the state planner's clear plan. */
const clearPlanAnswer = (): FakeFlyExecAnswer => ({ exit_code: 0, stdout: `${JSON.stringify(CLEAR_STATE_PLAN)}\n`, stderr: "" });

/* POST /apps/{app}/machines/{id}/exec: Fly runs a command only in a machine that is running, and answers what the
 * test's `commands.answer` says it printed. */
const execRoute = (machines: ReadonlyMap<string, FakeFlyMachine>, commands: FakeFlyCommands): Route => ({
    method: "POST",
    pattern: /^\/v1\/apps\/[^/]+\/machines\/([^/]+)\/exec$/u,
    handle: (match, body) => {
        // SAFETY: the pattern's one capture group always matches, so `match[1]` is the id.
        const machine = machines.get(match[1] as string);
        if (machine === undefined) {
            return refuse(404, `Machine '${match[1] ?? ""}' not found`);
        }
        const command = Array.isArray(body["command"]) ? body["command"].map(String) : [];
        return machine.state === "started" ? json(commands.answer(machine, command)) : refuse(412, `machine ${machine.id} is ${machine.state}, not started`);
    },
});


let counter = 0;
const nextId = (prefix: string): string => {
    counter += 1;
    return `${prefix}_${counter.toString(16).padStart(6, "0")}`;
};

// The most memory a machine Fly suspends may have, in MB (docs.fly.io/reference/suspend-resume).
const SUSPEND_MAX_MB = 4_096;

const memoryMbOf = (machine: FakeFlyMachine): number => {
    const guest = machine.config["guest"] as { readonly memory_mb?: number } | undefined;
    return guest?.memory_mb ?? 256;
};

/* POST /apps/{app}/machines/{id}/suspend: a running machine within the size limit is frozen, its memory kept beside it. */
const suspendRoute = (machines: ReadonlyMap<string, FakeFlyMachine>, now: () => string): Route => ({
    method: "POST",
    pattern: /^\/v1\/apps\/[^/]+\/machines\/([^/]+)\/suspend$/u,
    handle: (match) => {
        // SAFETY: the pattern's one capture group always matches, so `match[1]` is the id.
        const machine = machines.get(match[1] as string);
        if (machine === undefined) {
            return refuse(404, `Machine '${match[1] ?? ""}' not found`);
        }
        if (machine.state !== "started") {
            return refuse(412, `failed_precondition: machine ${machine.id} is ${machine.state}, not started`);
        }
        if (memoryMbOf(machine) > SUSPEND_MAX_MB) {
            return refuse(412, `failed_precondition: machines with more than ${SUSPEND_MAX_MB}MB of memory can't be suspended`);
        }
        machine.state = "suspended";
        machine.snapshot = true;
        machine.updatedAt = now();
        return json({ ok: true });
    },
});

/* POST /apps/{app}/machines/{id}/start: a suspended machine resumes its snapshot, and any other boots. */
const start = (machine: FakeFlyMachine, faults: FakeFlyFaults, startingLeft: Map<string, number>, now: () => string): Response => {
    const wont = faults.machineWontStart === true || (faults.imageWontStart !== undefined && machine.config["image"] === faults.imageWontStart);
    const resumes = machine.state === "suspended" && machine.snapshot === true;
    if (resumes && faults.snapshotWontResume === true) {
        return refuse(500, `internal: could not resume machine ${machine.id} from its snapshot`);
    }
    machine.cameUp = resumes ? "resumed" : "booted";
    machine.snapshot = false;
    const reads = wont ? 0 : (faults.startingReads ?? 0);
    machine.state = wont ? "stopped" : "started";
    if (reads > 0) {
        machine.state = "starting";
        startingLeft.set(machine.id, reads);
    }
    machine.updatedAt = now();
    return json({ ok: true });
};

/* POST /apps/{app}/volumes/{id}/snapshots, answered as Fly answers it: the backup job it scheduled, whose `graph_id` is
 * the id the snapshot is listed under. Never the listed snapshot itself: answering that is how a client reading the
 * wrong shape passed every suite and failed every real migration. One at a time per volume: while one is unfinished,
 * Fly refuses the next with 412, which is what an earlier run's snapshot looks like to the next run. */
const snapshotRoute = (
    volumes: ReadonlyMap<string, FakeFlyVolume>,
    snapshots: Map<string, FakeFlySnapshot>,
    faults: () => FakeFlyFaults,
): Route => ({
    method: "POST",
    pattern: /^\/v1\/apps\/[^/]+\/volumes\/([^/]+)\/snapshots$/u,
    handle: (match) => {
        // SAFETY: the pattern's one capture group always matches, so `match[1]` is the id.
        const volume = volumes.get(match[1] as string);
        if (volume === undefined) {
            return refuse(404, `Volume '${match[1] ?? ""}' not found`);
        }
        const pending = [...snapshots.values()].find((held) => held.volumeId === volume.id && held.status !== "created");
        if (pending !== undefined) {
            return refuse(412, `failed_precondition: snapshot is already scheduled at ${pending.createdAt}`);
        }
        const snapshot: FakeFlySnapshot = {
            id: nextId("vs"),
            volumeId: volume.id,
            status: faults().snapshotNeverFinishes === true ? "running" : "created",
            createdAt: new Date().toISOString(),
            sizeBytes: volume.usedBytes,
        };
        snapshots.set(snapshot.id, snapshot);
        const backup = { id: nextId("backup"), state: "prepare", type: "BACKUP_TYPE_ON_DEMAND", created_at: snapshot.createdAt, finished_at: null };
        return json({ Msg: { backup: { ...backup, graph_id: snapshot.id } } });
    },
});

export interface FakeFly {
    /** Every call made, in order, so a teardown's ordering can be asserted and not just its fact. */
    readonly calls: FakeFlyCall[];
    readonly apps: Set<string>;
    readonly machines: Map<string, FakeFlyMachine>;
    readonly volumes: Map<string, FakeFlyVolume>;
    readonly snapshots: Map<string, FakeFlySnapshot>;
    /** Turns faults on and off mid-test, for the cases where a call succeeds and the next one must not. */
    fail: (faults: FakeFlyFaults) => void;
    /** What a command run in a started machine answers: the state planner by default, printing CLEAR_STATE_PLAN. */
    readonly commands: FakeFlyCommands;
    /** Seeds an app with one machine on one volume, which is what a provisioned sandbox is. */
    seedSandbox: (app: string, over?: { region?: string; sizeGb?: number; usedBytes?: number }) => { machine: FakeFlyMachine; volume: FakeFlyVolume };
    /** Only the calls matching this method and the END of the path; `/volumes/v/snapshots` is not a volume create. */
    called: (method: string, endsWith: string) => FakeFlyCall[];
    /** Where that call sits in the order, or -1; the one way to assert "after" rather than "also". */
    indexOf: (method: string, endsWith: string) => number;
}

/**
 * Installs the fake over `globalThis.fetch`. Requests to anything but Fly are passed through to the real one, so a
 * suite that also speaks to Stripe or an edge keeps working; `unstubAllGlobals()` takes it away again.
 */
export const installFakeFly = (
    stub: (name: string, value: unknown) => void,
    options: { readonly faults?: FakeFlyFaults; readonly passThrough?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> } = {},
): FakeFly => {
    const calls: FakeFlyCall[] = [];
    const apps = new Set<string>();
    const machines = new Map<string, FakeFlyMachine>();
    const volumes = new Map<string, FakeFlyVolume>();
    const snapshots = new Map<string, FakeFlySnapshot>();
    let faults: FakeFlyFaults = options.faults ?? {};
    // Reads left before a machine that is `starting` reads `started` (faults.startingReads).
    const startingLeft = new Map<string, number>();
    const commands: FakeFlyCommands = { answer: clearPlanAnswer };
    const passThrough = options.passThrough ?? globalThis.fetch;

    const now = (): string => new Date().toISOString();

    const wireMachine = (machine: FakeFlyMachine) => ({
        id: machine.id,
        state: machine.state,
        region: machine.region,
        created_at: machine.createdAt,
        updated_at: machine.updatedAt,
        config: machine.config,
        image_ref: { digest: `sha256:${machine.id}` },
        ...(machine.exit === undefined
            ? {}
            : {
                  events: [
                      {
                          type: "exit",
                          timestamp: 1,
                          request: { exit_event: { exit_code: machine.exit.exitCode, oom_killed: machine.exit.oomKilled } },
                      },
                  ],
              }),
    });

    const wireVolume = (volume: FakeFlyVolume) => ({
        id: volume.id,
        name: "data",
        size_gb: volume.sizeGb,
        state: volume.state,
        region: volume.region,
        block_size: 4096,
        blocks: Math.ceil((volume.sizeGb * 1024 ** 3) / 4096),
        blocks_avail: Math.ceil((volume.sizeGb * 1024 ** 3 - volume.usedBytes) / 4096),
    });

    // Fly lists a snapshot it is still taking under its zero time and no size; both arrive once it reads `created`.
    const wireSnapshot = (snapshot: FakeFlySnapshot) => ({
        id: snapshot.id,
        status: snapshot.status,
        created_at: snapshot.status === "created" ? snapshot.createdAt : "0001-01-01T00:00:00Z",
        size: snapshot.status === "created" ? snapshot.sizeBytes : 0,
    });

    /** Where a new volume's bytes come from: the volume it forks, or the one its snapshot was taken of. */
    const originOf = (body: Record<string, unknown>): FakeFlyVolume | undefined => {
        const forked = volumes.get(String(body["source_volume_id"] ?? ""));
        if (forked !== undefined) {
            return forked;
        }
        const from = snapshots.get(String(body["snapshot_id"] ?? ""));
        return from === undefined ? undefined : volumes.get(from.volumeId);
    };

    /** Why Fly would refuse this volume create, in its own words; undefined when it would take it. */
    const volumeRefusal = (body: Record<string, unknown>, origin: FakeFlyVolume | undefined): string | undefined => {
        if (faults.atCapacity === true) {
            return "insufficient capacity to create the volume";
        }
        const from = snapshots.get(String(body["snapshot_id"] ?? ""));
        if (from !== undefined && from.status !== "created") {
            return `snapshot ${from.id} is not ready to restore from`;
        }
        // Fly restores and forks only into an equal-or-larger volume; this is what makes a downgrade keep its disk.
        return origin !== undefined && Number(body["size_gb"] ?? 0) < origin.sizeGb
            ? "volume size must be greater than or equal to the source"
            : undefined;
    };

    /* POST /apps/{app}/volumes: a create, a fork (`source_volume_id`) or a restore (`snapshot_id`). The copy carries
     * the source's used bytes across, which is what makes "did the data move" answerable from outside the guest. */
    const createVolume = (app: string, body: Record<string, unknown>): Response => {
        const origin = originOf(body);
        const refusal = volumeRefusal(body, origin);
        if (refusal !== undefined) {
            return refuse(422, refusal);
        }
        const volume: FakeFlyVolume = {
            id: nextId("vol"),
            app,
            region: String(body["region"] ?? origin?.region ?? "iad"),
            sizeGb: Number(body["size_gb"] ?? 0),
            state: "created",
            usedBytes: origin?.usedBytes ?? 0,
        };
        volumes.set(volume.id, volume);
        return json(wireVolume(volume));
    };

    const createMachine = (app: string, body: Record<string, unknown>): Response => {
        if (faults.atCapacity === true) {
            return refuse(422, "reached the limit of machines for this organization");
        }
        const machine: FakeFlyMachine = {
            id: nextId("m"),
            app,
            region: String(body["region"] ?? "iad"),
            // Created and running, which is what Fly answers for a machine with no `skip_launch`.
            state: faults.machineWontStart === true ? "created" : "started",
            config: (body["config"] ?? {}) as Record<string, unknown>,
            createdAt: now(),
            updatedAt: now(),
        };
        machines.set(machine.id, machine);
        return json(wireMachine(machine));
    };

    const deleteApp = (app: string): Response => {
        apps.delete(app);
        for (const [key, machine] of machines) {
            if (machine.app === app) {
                machines.delete(key);
            }
        }
        for (const [key, volume] of volumes) {
            if (volume.app === app) {
                volumes.delete(key);
            }
        }
        return new Response("", { status: 202 });
    };

    /* A ROUTE TABLE RATHER THAN A CHAIN OF IFS, in the order fly.ts asks them. `found` narrows the id to the thing
     * it names or answers Fly's own 404, so no handler below repeats that. */
    const found = <T>(held: Map<string, T>, id: string, what: string, handle: (item: T) => Response): Response => {
        const item = held.get(id);
        return item === undefined ? refuse(404, `${what} '${id}' not found`) : handle(item);
    };


    const routes: Route[] = [
        { method: "GET", pattern: /^\/v1\/apps$/u, handle: () => json({ apps: [...apps].map((name) => ({ name })) }) },
        {
            method: "POST",
            pattern: /^\/v1\/apps$/u,
            handle: (_match, body) => {
                apps.add(String(body["app_name"] ?? ""));
                return json({ id: nextId("app") });
            },
        },
        {
            method: "GET",
            pattern: /^\/v1\/apps\/([^/]+)$/u,
            handle: (match) => (apps.has(match[1] as string) ? json({ name: match[1] }) : refuse(404, `App '${match[1] ?? ""}' not found`)),
        },
        { method: "DELETE", pattern: /^\/v1\/apps\/([^/]+)$/u, handle: (match) => deleteApp(match[1] as string) },

        {
            method: "GET",
            pattern: /^\/v1\/apps\/([^/]+)\/volumes$/u,
            handle: (match) => json([...volumes.values()].filter((volume) => volume.app === match[1]).map(wireVolume)),
        },
        { method: "POST", pattern: /^\/v1\/apps\/([^/]+)\/volumes$/u, handle: (match, body) => createVolume(match[1] as string, body) },
        {
            method: "GET",
            pattern: /^\/v1\/apps\/[^/]+\/volumes\/([^/]+)$/u,
            handle: (match) => found(volumes, match[1] as string, "Volume", (volume) => json(wireVolume(volume))),
        },
        {
            method: "DELETE",
            pattern: /^\/v1\/apps\/[^/]+\/volumes\/([^/]+)$/u,
            handle: (match) =>
                found(volumes, match[1] as string, "Volume", (volume) => {
                    volumes.delete(volume.id);
                    return new Response("", { status: 200 });
                }),
        },
        {
            method: "PUT",
            pattern: /^\/v1\/apps\/[^/]+\/volumes\/([^/]+)\/extend$/u,
            handle: (match, body) =>
                found(volumes, match[1] as string, "Volume", (volume) => {
                    const sizeGb = Number(body["size_gb"] ?? 0);
                    if (sizeGb < volume.sizeGb) {
                        return refuse(422, "volumes can only be extended");
                    }
                    volume.sizeGb = sizeGb;
                    return json({ volume: wireVolume(volume), needs_restart: true });
                }),
        },
        {
            method: "GET",
            pattern: /^\/v1\/apps\/[^/]+\/volumes\/([^/]+)\/snapshots$/u,
            handle: (match) => json([...snapshots.values()].filter((snapshot) => snapshot.volumeId === match[1]).map(wireSnapshot)),
        },
        snapshotRoute(volumes, snapshots, () => faults),

        {
            method: "GET",
            pattern: /^\/v1\/apps\/([^/]+)\/machines$/u,
            handle: (match) => json([...machines.values()].filter((machine) => machine.app === match[1]).map(wireMachine)),
        },
        { method: "POST", pattern: /^\/v1\/apps\/([^/]+)\/machines$/u, handle: (match, body) => createMachine(match[1] as string, body) },
        {
            method: "GET",
            pattern: /^\/v1\/apps\/[^/]+\/machines\/([^/]+)$/u,
            handle: (match) =>
                found(machines, match[1] as string, "Machine", (machine) => {
                    const left = startingLeft.get(machine.id);
                    if (machine.state === "starting" && left !== undefined) {
                        startingLeft.set(machine.id, left - 1);
                        if (left - 1 <= 0) {
                            startingLeft.delete(machine.id);
                            machine.state = "started";
                        }
                    }
                    return json(wireMachine(machine));
                }),
        },
        {
            method: "POST",
            pattern: /^\/v1\/apps\/[^/]+\/machines\/([^/]+)$/u,
            handle: (match, body) =>
                // A config replacement leaves a stopped machine stopped; the caller's own start is the real operation.
                found(machines, match[1] as string, "Machine", (machine) => {
                    machine.config = (body["config"] ?? machine.config) as Record<string, unknown>;
                    machine.snapshot = false;
                    machine.updatedAt = now();
                    return json(wireMachine(machine));
                }),
        },
        {
            method: "DELETE",
            pattern: /^\/v1\/apps\/[^/]+\/machines\/([^/]+)$/u,
            handle: (match) =>
                found(machines, match[1] as string, "Machine", (machine) => {
                    machines.delete(machine.id);
                    return new Response("", { status: 200 });
                }),
        },
        {
            method: "POST",
            pattern: /^\/v1\/apps\/[^/]+\/machines\/([^/]+)\/start$/u,
            handle: (match) =>
                found(machines, match[1] as string, "Machine", (machine) => start(machine, faults, startingLeft, now)),
        },
        {
            method: "POST",
            pattern: /^\/v1\/apps\/[^/]+\/machines\/([^/]+)\/stop$/u,
            handle: (match) =>
                found(machines, match[1] as string, "Machine", (machine) => {
                    machine.state = "stopped";
                    machine.snapshot = false;
                    machine.updatedAt = now();
                    return json({ ok: true });
                }),
        },
        suspendRoute(machines, now),
        execRoute(machines, commands),
        { method: "POST", pattern: /^\/v1\/apps\/[^/]+\/machines\/[^/]+\/metadata\/[^/]+$/u, handle: () => json({ ok: true }) },
    ];

    // An unmatched request is a loud 404 naming it, never a cheerful `{ ok: true }`: a fake that answers everything
    // is a fake that hides the call you got wrong.
    const answer = (method: string, path: string, body: Record<string, unknown>): Response => {
        for (const route of routes) {
            const match = route.method === method ? route.pattern.exec(path) : null;
            if (match !== null) {
                return route.handle(match, body);
            }
        }
        return refuse(404, `fake fly: nothing is mounted at ${method} ${path}`);
    };

    const urlOf = (input: RequestInfo | URL): string => {
        if (typeof input === "string") {
            return input;
        }
        return input instanceof URL ? input.href : input.url;
    };

    stub("fetch", (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = urlOf(input);
        if (!url.startsWith(BASE)) {
            return passThrough(input as RequestInfo, init);
        }
        const method = init?.method ?? "GET";
        const sent = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
        const { pathname } = new URL(url);
        calls.push({ method, path: pathname, url, ...(sent === undefined ? {} : { body: sent }) });
        return Promise.resolve(
            faults.status === undefined
                ? answer(method, pathname, sent ?? {})
                : refuse(faults.status, `fake fly: refusing every call with ${faults.status}`),
        );
    });

    const matches = (call: FakeFlyCall, method: string, endsWith: string): boolean => call.method === method && call.path.endsWith(endsWith);

    return {
        calls,
        apps,
        machines,
        volumes,
        snapshots,
        fail: (next) => {
            faults = next;
        },
        commands,
        seedSandbox: (app, over = {}) => {
            apps.add(app);
            const volume: FakeFlyVolume = {
                id: nextId("vol"),
                app,
                region: over.region ?? "iad",
                sizeGb: over.sizeGb ?? 10,
                state: "created",
                usedBytes: over.usedBytes ?? 2 * 1024 ** 3,
            };
            volumes.set(volume.id, volume);
            const machine: FakeFlyMachine = {
                id: nextId("m"),
                app,
                region: volume.region,
                state: "started",
                config: { image: "registry.test/sandbox:seeded", mounts: [{ volume: volume.id, path: "/data" }] },
                createdAt: now(),
                updatedAt: now(),
            };
            machines.set(machine.id, machine);
            return { machine, volume };
        },
        called: (method, endsWith) => calls.filter((call) => matches(call, method, endsWith)),
        indexOf: (method, endsWith) => calls.findIndex((call) => matches(call, method, endsWith)),
    };
};
