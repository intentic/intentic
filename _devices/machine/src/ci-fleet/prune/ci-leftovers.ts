import type { PruneConfig } from "./prune-config.js";

/* WHAT IN DOCKER IS CI'S TO REMOVE, chosen here from what docker lists and then removed by name, never by one of docker's
   own prunes over everything: those cannot say "CI's" and one of them breaks jobs (see IMAGES). Pure over their inputs.

   NEVER, whatever the disk says: a container labelled `dev.intentic.kind` (a sandbox or a runner, running or asleep), one of
   a compose project, an image any container was made from or a compose stack names (compose-images.ts), an image `ic`
   keeps for a sandbox (`intentic-sandbox*`: its environment builds and the pins a rollback returns to), a buildx builder,
   a named volume that testcontainers did not make. On z440 a prune by age alone took a sandbox the keeper had put to
   sleep (2026-11-12, 1.3 GB) and a stack's data after a reboot (2026-11-17, 9.7 GB).

   CI'S BY NAME: a job's or service's container as the runner names it, a testcontainers one, a smoke test's, one made from a
   ghcr.io/intentic image, and those images. An image a registry holds is also taken once unused for long enough, whoever
   pulled it: it can be pulled again. Everything else (a container the owner stopped, an image built here) is left and named
   in the pass, unless the computer's Docker was handed over whole (`wholeDocker`). */

const HOUR_MS = 3_600_000;
// How long a stopped CI container is kept.
const CONTAINER_KEEP_MS = 24 * HOUR_MS;

const COMPOSE_LABEL = "com.docker.compose.project";
const TESTCONTAINERS_LABEL = "org.testcontainers";

const rowsOf = (stdout: string): string[][] =>
    stdout
        .split(/\r?\n/u)
        .filter((line) => line.trim() !== "")
        .map((line) => line.split("\t"));

/** docker's CreatedAt, "2026-11-17 10:27:39 -0500 EST" (a network's with a fraction), in ms; undefined when it does not read. */
export const createdAtMs = (text: string): number | undefined => {
    const match = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)(?:\.\d+)? ([+-])(\d\d)(\d\d)\b/u.exec(text.trim());
    if (match === null) {
        return undefined;
    }
    const [, day, time, sign, hours, minutes] = match;
    const ms = Date.parse(`${day}T${time}${sign}${hours}:${minutes}`);
    return Number.isNaN(ms) ? undefined : ms;
};

/* -- CONTAINERS ---------------------------------------------------------------------------------------------------- */

export const CONTAINER_LS_ARGS: readonly string[] = [
    "container",
    "ls",
    "-a",
    "--no-trunc",
    "--filter",
    "status=exited",
    "--filter",
    "status=created",
    "--filter",
    "status=dead",
    "--format",
    `{{.ID}}\t{{.CreatedAt}}\t{{.Names}}\t{{.Image}}\t{{.Label "${COMPOSE_LABEL}"}}\t{{.Label "dev.intentic.kind"}}\t{{.Label "${TESTCONTAINERS_LABEL}"}}`,
];

// The runner's own name for a job or service container, then what the smoke scripts name theirs (_tools/scripts).
const CI_CONTAINER = /^(?:[0-9a-f]{32}_[^\s/]+_[0-9a-f]{6}|intentic-(?:smoke|desktop-smoke|desktop-setup-smoke|desktop-update)(?:-.*)?)$/u;
const CI_IMAGE = /^ghcr\.io\/intentic\//u;
const BUILDER_CONTAINER = /^buildx_buildkit_/u;

export interface ContainerPlan {
    readonly remove: { readonly id: string; readonly name: string }[];
    // Stopped for as long, no deployment's, and not CI's by anything it carries.
    readonly notOurs: string[];
}

/** The stopped containers to remove. One whose date does not read counts as young and stays. */
export const planContainers = (stdout: string, now: number, config: Pick<PruneConfig, "wholeDocker">): ContainerPlan => {
    const plan: ContainerPlan = { remove: [], notOurs: [] };
    for (const [id = "", created = "", name = "", image = "", project = "", kind = "", testcontainers = ""] of rowsOf(stdout)) {
        const at = createdAtMs(created);
        if (id === "" || project !== "" || kind !== "" || BUILDER_CONTAINER.test(name) || at === undefined || at >= now - CONTAINER_KEEP_MS) {
            continue;
        }
        if (config.wholeDocker || testcontainers !== "" || CI_CONTAINER.test(name) || CI_IMAGE.test(image)) {
            plan.remove.push({ id, name });
        } else {
            plan.notOurs.push(name);
        }
    }
    return plan;
};

/* -- NETWORKS ------------------------------------------------------------------------------------------------------ */

// `dangling=true` is one no container is on.
export const NETWORK_LS_ARGS: readonly string[] = [
    "network",
    "ls",
    "--no-trunc",
    "--filter",
    "dangling=true",
    "--format",
    `{{.ID}}\t{{.CreatedAt}}\t{{.Name}}\t{{.Label "${COMPOSE_LABEL}"}}\t{{.Label "${TESTCONTAINERS_LABEL}"}}`,
];

/** The unused networks to remove: a job's, as the runner names it, or testcontainers', a day old; on a whole Docker any
 *  no compose project owns. */
export const networksToRemove = (stdout: string, now: number, config: Pick<PruneConfig, "wholeDocker">): string[] =>
    rowsOf(stdout).flatMap(([id = "", created = "", name = "", project = "", testcontainers = ""]) => {
        const at = createdAtMs(created);
        const ours = config.wholeDocker || testcontainers !== "" || /^github_network_[0-9a-f]{32}$/u.test(name);
        const builtIn = name === "bridge" || name === "host" || name === "none";
        return id !== "" && !builtIn && project === "" && ours && at !== undefined && at < now - CONTAINER_KEEP_MS ? [id] : [];
    });

/* -- IMAGES ---------------------------------------------------------------------------------------------------------
   Removed one by one with `docker image rm`, NEVER with `docker image prune`. On the containerd image store that prune
   first deletes the lease of every image operation in flight, whoever's (moby daemon/containerd/image_prune.go), and what
   the operation was writing is collected under it: a job's pull on 2026-11-05 and 2026-11-25, `ic`'s 8.7 GB load on
   2026-11-17, a base image's commit on 2026-12-16. So every image prune had to wait for an idle host, and a host CI keeps
   busy round the clock was never pruned. `image rm` touches the names it is given and no lease
   (daemon/containerd/image_delete.go), and it refuses an image a container was made from, so it may run beside any job. */

export interface ImageRecord {
    readonly id: string;
    // Its tags, and the digest references it was pulled by.
    readonly refs: readonly string[];
    readonly createdAt: number;
    // When it was last pulled or tagged; undefined where the store does not say (the classic store, for a pull).
    readonly taggedAt: number | undefined;
    readonly bytes: number;
    // Whether a registry holds it: undefined where docker cannot say.
    readonly pulled: boolean | undefined;
}

interface InspectedImage {
    readonly Id?: unknown;
    readonly Created?: unknown;
    readonly Size?: unknown;
    readonly RepoTags?: unknown;
    readonly RepoDigests?: unknown;
    readonly Metadata?: { readonly LastTagTime?: unknown } | null;
    readonly Identity?: { readonly Pull?: unknown; readonly Build?: unknown } | null;
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : []);

// Go's timestamps carry nanoseconds, and its zero time (0001-01-01) stands for "never".
const goTimeMs = (value: unknown): number | undefined => {
    if (typeof value !== "string") {
        return undefined;
    }
    const ms = Date.parse(value.replace(/(\.\d{3})\d+/u, "$1"));
    return Number.isNaN(ms) || ms <= 0 ? undefined : ms;
};

/** One line of `docker image inspect --format '{{json .}}'`; undefined for one that does not read. */
export const imageOf = (line: string, containerdStore: boolean): ImageRecord | undefined => {
    let raw: InspectedImage;
    try {
        raw = JSON.parse(line) as InspectedImage;
    } catch {
        // allow(silent-catch): a line docker cut short is an image this pass leaves alone
        return undefined;
    }
    const createdAt = goTimeMs(raw.Created);
    if (typeof raw.Id !== "string" || raw.Id === "") {
        return undefined;
    }
    // Docker 29's Identity says where the bytes came from, and a build made here can carry both (its base's registry under
    // `Pull`): only one with no `Build` can be fetched again. The classic store writes a digest only for what a registry
    // holds; the containerd store writes one for every image, so without an Identity it cannot tell a pull from a build.
    const identity = raw.Identity ?? undefined;
    const entries = (value: unknown): number => (Array.isArray(value) ? value.length : 0);
    const fromRegistry = entries(identity?.Pull) > 0 && entries(identity?.Build) === 0;
    const pulled = identity !== undefined ? fromRegistry : containerdStore ? undefined : strings(raw.RepoDigests).length > 0;
    const tags = strings(raw.RepoTags).filter((ref) => !ref.includes("<none>"));
    return {
        id: raw.Id,
        // The classic store keeps an image pulled by digest alone without a tag; it is named all the same.
        refs: tags.length > 0 ? tags : strings(raw.RepoDigests).filter((ref) => !ref.includes("<none>")),
        createdAt: createdAt ?? 0,
        taggedAt: goTimeMs(raw.Metadata?.LastTagTime),
        bytes: typeof raw.Size === "number" ? raw.Size : 0,
        pulled,
    };
};

// A reference's repository: `ghcr.io/intentic/sandbox:1.468.0` and `…@sha256:…` are both `ghcr.io/intentic/sandbox`.
export const repositoryOf = (ref: string): string => {
    const named = ref.split("@")[0] ?? ref;
    const colon = named.lastIndexOf(":");
    return colon > named.lastIndexOf("/") ? named.slice(0, colon) : named;
};

const KEPT_BY_IC = /^intentic-sandbox(?:-.*)?$/u;

export interface ImageRemoval {
    readonly image: ImageRecord;
    // What `docker image rm` is given: every name the image has, or its id when it has none.
    readonly names: readonly string[];
    readonly why: string;
}

export interface ImagePlan {
    readonly remove: ImageRemoval[];
    // Unused and old, but built here under a name that is not CI's: nobody can fetch it again.
    readonly notOurs: ImageRecord[];
    // Due, but the store does not say when they were pulled, and a job is running: left for an idle moment.
    readonly waiting: number;
}

export interface ImageCircumstances {
    readonly now: number;
    readonly config: Pick<PruneConfig, "wholeDocker" | "imageAgeHours" | "imageGraceHours" | "keepReleases">;
    // The drive is under its line: everything a job can fetch again goes, whatever its age past the grace.
    readonly short: boolean;
    readonly jobsRunning: boolean;
}

// The images that are among the `keep` newest of any ghcr.io/intentic repository they are named in.
const newestReleases = (images: readonly ImageRecord[], keep: number): Set<string> => {
    const kept = new Map<string, Set<string>>();
    for (const image of images.toSorted((a, b) => b.createdAt - a.createdAt)) {
        for (const repository of new Set(image.refs.filter((ref) => CI_IMAGE.test(ref)).map(repositoryOf))) {
            const newest = kept.get(repository) ?? new Set<string>();
            if (newest.size < keep) {
                newest.add(image.id);
            }
            kept.set(repository, newest);
        }
    }
    return new Set([...kept.values()].flatMap((ids) => [...ids]));
};

// How many hours ago it was last pulled or tagged, or built where the store does not say.
const idleHoursOf = (image: ImageRecord, now: number): number => (now - (image.taggedAt ?? image.createdAt)) / HOUR_MS;

const isCi = (image: ImageRecord): boolean => image.refs.some((ref) => CI_IMAGE.test(ref));

// Kept whatever the disk says: a container's or a compose stack's, one `ic` keeps for a sandbox, one pulled or tagged a moment ago.
const isKept = (image: ImageRecord, used: ReadonlySet<string>, at: ImageCircumstances): boolean =>
    used.has(image.id) || image.refs.some((ref) => KEPT_BY_IC.test(repositoryOf(ref))) || idleHoursOf(image, at.now) < at.config.imageGraceHours;

const isOld = (image: ImageRecord, at: ImageCircumstances): boolean => idleHoursOf(image, at.now) >= at.config.imageAgeHours;

// Why an unused image is due now, or undefined while it is not.
const dueBecause = (image: ImageRecord, newest: ReadonlySet<string>, at: ImageCircumstances): string | undefined => {
    if (image.refs.length === 0) {
        return "it has no name left";
    }
    if (at.short) {
        return "the drive is short";
    }
    if (isCi(image) && !newest.has(image.id)) {
        return "newer releases superseded it";
    }
    return isOld(image, at) ? `unused for over ${at.config.imageAgeHours}h` : undefined;
};

// CI's, or one that can be fetched again: what somebody built here and named is theirs, unless the whole Docker is CI's.
const isLeftover = (image: ImageRecord, at: ImageCircumstances): boolean => image.refs.length === 0 || isCi(image) || image.pulled === true || at.config.wholeDocker;

// Without a pull time a job's image looks as old as its build, and the job makes its container a moment later.
const mustWait = (image: ImageRecord, at: ImageCircumstances): boolean => image.taggedAt === undefined && image.refs.length > 0 && at.jobsRunning && !at.short;

/** The images to remove; `used` is the id of every image a container, running or not, was made from or a compose stack names. */
export const planImages = (images: readonly ImageRecord[], used: ReadonlySet<string>, at: ImageCircumstances): ImagePlan => {
    const newest = newestReleases(images, at.config.keepReleases);
    const remove: ImageRemoval[] = [];
    const notOurs: ImageRecord[] = [];
    let waiting = 0;
    for (const image of images) {
        const why = isKept(image, used, at) ? undefined : dueBecause(image, newest, at);
        if (why === undefined) {
            continue;
        }
        if (!isLeftover(image, at)) {
            if (isOld(image, at)) {
                notOurs.push(image);
            }
        } else if (mustWait(image, at)) {
            waiting += 1;
        } else {
            remove.push({ image, names: image.refs.length === 0 ? [image.id] : image.refs, why });
        }
    }
    return { remove, notOurs, waiting };
};

/* -- VOLUMES -------------------------------------------------------------------------------------------------------- */

// A volume docker named itself for a container's VOLUME line: 64 hex digits.
const ANONYMOUS_VOLUME = /^[0-9a-f]{64}$/u;

/** The unused named volumes nobody's rule covers, from `docker volume ls -q --filter dangling=true`: said, never removed. */
export const volumesLeftAlone = (stdout: string): string[] =>
    stdout
        .split(/\r?\n/u)
        .map((name) => name.trim())
        .filter((name) => name !== "" && !ANONYMOUS_VOLUME.test(name) && !name.startsWith("intentic-"));
