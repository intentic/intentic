import { createdAtMs, type ImageRecord, imageOf, networksToRemove, planContainers, planImages, repositoryOf, volumesLeftAlone } from "./ci-leftovers.js";
import { PruneConfigSchema } from "./prune-config.js";

/* What in Docker is CI's to remove, and what never is, chosen from docker's own lists. The rows are omen's and z440's. */

const NOW = Date.parse("2026-12-22T22:00:00Z");
const HOUR = 3_600_000;
const config = PruneConfigSchema.parse({});
const whole = PruneConfigSchema.parse({ wholeDocker: true });

const createdAt = (hoursAgo: number): string => `${new Date(NOW - hoursAgo * HOUR).toISOString().slice(0, 19).replace("T", " ")} +0000 UTC`;
const row = (...cells: string[]): string => `${cells.join("\t")}\n`;
const JOB = "1bf52ee3fc0942a8ae208a9f0dd379fc_ghcriointenticcidesktoplatest_3c9164";

test("stopped containers: CI's past a day go; a deployment's, a sandbox's, a builder's and the owner's stay", () => {
    const listed = [
        row("a", createdAt(30), JOB, "ghcr.io/intentic/ci-desktop:latest", "", "", ""),
        row("b", createdAt(30), "vigorous_wing", "postgres:18", "", "", "true"),
        row("c", createdAt(30), "intentic-desktop-smoke-deb-b241da62ebc9", "72d6d3d79862", "", "", ""),
        row("d", createdAt(30), "eager_fox", "ghcr.io/intentic/sandbox:1.468.0", "", "", ""),
        row("young", createdAt(2), JOB, "x", "", "", ""),
        row("undated", "sometime", JOB, "x", "", "", ""),
        row("stack", createdAt(300), "shinobi-runner-runner-1", "actions-runner", "shinobi-runner", "", ""),
        row("asleep", createdAt(30), "intentic-sandbox-runner-omen.previous", "d4b5cc889734", "", "runner", ""),
        row("builder", createdAt(3000), "buildx_buildkit_shinobi0", "moby/buildkit", "", "", ""),
        row("mine", createdAt(300), "my-notes-db", "postgres:18", "", "", ""),
    ].join("");
    expect(planContainers(listed, NOW, config).remove.map((container) => container.id)).toEqual(["a", "b", "c", "d"]);
    expect(planContainers(listed, NOW, config).notOurs).toEqual(["my-notes-db"]);
    // A computer handed over whole: the owner's own goes too, and the rest stays as it is.
    expect(planContainers(listed, NOW, whole).remove.map((container) => container.id)).toEqual(["a", "b", "c", "d", "mine"]);
});

test("networks: a job's and testcontainers' unused ones a day old", () => {
    const listed = [
        row("a", createdAt(30), `github_network_${"0".repeat(32)}`, "", ""),
        row("b", createdAt(30), "tc", "", "true"),
        row("young", createdAt(1), `github_network_${"1".repeat(32)}`, "", ""),
        row("stack", createdAt(30), "infra_default", "infra", ""),
        row("mine", createdAt(30), "lab", "", ""),
        row("bridge", createdAt(30), "bridge", "", ""),
    ].join("");
    expect(networksToRemove(listed, NOW, config)).toEqual(["a", "b"]);
    expect(networksToRemove(listed, NOW, whole)).toEqual(["a", "b", "mine"]);
});

const image = (id: string, refs: string[], ages: { built: number; tagged?: number | undefined }, origin: "registry" | "built" | "unsaid" = "registry"): ImageRecord => ({
    id,
    refs,
    createdAt: NOW - ages.built * HOUR,
    taggedAt: ages.tagged === undefined ? undefined : NOW - ages.tagged * HOUR,
    bytes: 1,
    pulled: origin === "unsaid" ? undefined : origin === "registry",
});

const SANDBOX = "ghcr.io/intentic/sandbox";
const circumstances = { now: NOW, config, short: false, jobsRunning: true };
const removedIds = (images: ImageRecord[], used: string[] = [], over: Partial<typeof circumstances> = {}): string[] =>
    planImages(images, new Set(used), { ...circumstances, ...over }).remove.map((removal) => removal.image.id);

test("release images go by count while jobs run: the newest three of a repository stay, older ones do not wait for an age", () => {
    const releases = [1, 2, 3, 4, 5, 6].map((n) => image(`r${n}`, [`${SANDBOX}:1.${470 - n}.0-amd64`], { built: n * 5, tagged: n * 5 }));
    expect(removedIds(releases)).toEqual(["r4", "r5", "r6"]);
    // One a container was made from stays however old, and one pulled a moment ago is a job's about to use it.
    expect(removedIds([...releases, image("r9", [`${SANDBOX}:1.400.0`], { built: 900, tagged: 0.5 })], ["r5"])).toEqual(["r4", "r6"]);
    // By digest too, as compat jobs pull them: `docker image ls` shows these as <none>.
    expect(removedIds([...releases.slice(0, 3), image("digest", [`${SANDBOX}@sha256:8996167d0cdc`], { built: 34, tagged: 27 })])).toEqual(["digest"]);
});

test("an image is judged by when it was last pulled, never by when it was built", () => {
    // postgres is weeks old at its build: judged by that, it went between a job's pull and its container (2026-12-03/04).
    expect(removedIds([image("postgres", ["postgres:18.6-alpine3.24"], { built: 1100, tagged: 0.1 })])).toEqual([]);
    expect(removedIds([image("cloudflared", ["cloudflare/cloudflared:latest"], { built: 1900, tagged: 1800 })])).toEqual(["cloudflared"]);
    // The classic store does not say when an image was pulled, so there it waits for a moment with no job.
    const classic = [image("postgres", ["postgres:18.6-alpine3.24"], { built: 1100 })];
    expect(removedIds(classic)).toEqual([]);
    expect(planImages(classic, new Set(), circumstances).waiting).toBe(1);
    expect(removedIds(classic, [], { jobsRunning: false })).toEqual(["postgres"]);
});

test("what ic keeps for a sandbox and what was built here stay, on a short drive too", () => {
    const kept = [
        image("rollback", ["intentic-sandbox-rollback-runner-omen:env-d4b5cc889734"], { built: 900, tagged: 900 }, "built"),
        image("pinned-release", [`${SANDBOX}:1.460.0`, "intentic-sandbox-rollback-runner-omen:09486e5d01b6"], { built: 900, tagged: 900 }),
        image("env", ["intentic-sandbox-env-runner-omen:1cfb3da0d5e5"], { built: 900, tagged: 900 }, "built"),
    ];
    const built = image("harbor", ["harbor-apt-cache:local"], { built: 900, tagged: 900 }, "built");
    const unknown = image("unknown", ["migrate-rsync:latest"], { built: 900, tagged: 900 }, "unsaid");
    for (const short of [false, true]) {
        const plan = planImages([...kept, built, unknown], new Set(), { ...circumstances, short });
        expect(plan.remove).toEqual([]);
        expect(plan.notOurs.map((left) => left.id)).toEqual(["harbor", "unknown"]);
    }
    expect(planImages([...kept, built], new Set(), { ...circumstances, config: whole }).remove.map((removal) => removal.image.id)).toEqual(["harbor"]);
});

test("a short drive takes every image a job can fetch again, but the ones pulled within the grace", () => {
    const images = [
        image("newest", [`${SANDBOX}:stable`], { built: 5, tagged: 5 }),
        image("just-pulled", ["ghcr.io/intentic/ci-base:latest"], { built: 20, tagged: 0.2 }),
        image("yesterday", ["node:24"], { built: 900, tagged: 20 }),
        image("untagged", [], { built: 3, tagged: undefined }),
    ];
    expect(removedIds(images)).toEqual(["untagged"]);
    expect(removedIds(images, [], { short: true })).toEqual(["newest", "yesterday", "untagged"]);
});

test("docker's inspect, as each store writes it", () => {
    const pulled = imageOf(
        '{"Id":"sha256:2da3","Created":"2026-12-22T00:17:28.00279036Z","Size":7,"RepoTags":["ghcr.io/intentic/ci-base:latest"],"RepoDigests":["ghcr.io/intentic/ci-base@sha256:2da3"],"Metadata":{"LastTagTime":"2026-12-22T22:02:44.581067909Z"},"Identity":{"Pull":[{"Repository":"ghcr.io/intentic/ci-base"}]}}',
        true,
    );
    expect(pulled).toMatchObject({ refs: ["ghcr.io/intentic/ci-base:latest"], taggedAt: Date.parse("2026-12-22T22:02:44.581Z"), pulled: true });
    const built = imageOf('{"Id":"sha256:dd65","Created":"2026-12-15T20:31:07Z","RepoTags":["harbor-apt-cache:local"],"RepoDigests":["harbor-apt-cache@sha256:dd65"],"Identity":{"Build":[{"Ref":"x"}]}}', true);
    expect(built?.pulled).toBe(false);
    // As docker 29.10 answered for an image built from a registry's base (2026-12-22): both, and nobody can pull it again.
    const both = imageOf(
        '{"Id":"sha256:ec","Created":"2026-12-17T21:17:03Z","RepoTags":["localhost/os:44"],"Identity":{"Pull":[{"Repository":"localhost/os"}],"Build":[{"Ref":"x"}]}}',
        true,
    );
    expect(both?.pulled).toBe(false);
    // An engine too old to say: a digest on the containerd store proves nothing.
    expect(imageOf('{"Id":"sha256:1","Created":"2026-12-15T20:31:07Z","RepoTags":["a:b"],"RepoDigests":["a@sha256:1"]}', true)?.pulled).toBeUndefined();
    // The classic store: a digest is a registry's, no tag time is Go's zero, and a digest-only pull keeps its name.
    const classic = imageOf('{"Id":"sha256:1","Created":"2026-09-15T20:31:07Z","RepoTags":[],"RepoDigests":["postgres@sha256:1"],"Metadata":{"LastTagTime":"0001-01-01T00:00:00Z"}}', false);
    expect(classic).toMatchObject({ refs: ["postgres@sha256:1"], taggedAt: undefined, pulled: true });
    expect(imageOf('{"Id":"sha', true)).toBeUndefined();
    expect(repositoryOf("localhost:5000/os-base:9b2d")).toBe("localhost:5000/os-base");
    expect(repositoryOf("ghcr.io/intentic/sandbox@sha256:76e1")).toBe(SANDBOX);
});

test("volumes nobody's rule covers are named, and docker's dates read as docker prints them", () => {
    expect(volumesLeftAlone(`${"3b45e8497f6daa01ac21f4ab68bba31b".repeat(2)}\nintentic-history-winsmoke\nmy-data\n\n`)).toEqual(["my-data"]);
    expect(createdAtMs("2026-11-17 10:27:39 -0500 EST")).toBe(Date.parse("2026-11-17T15:27:39Z"));
    expect(createdAtMs("2026-12-05 01:06:02.123456789 +0100 CET")).toBe(Date.parse("2026-12-05T00:06:02Z"));
    expect(createdAtMs("not a date")).toBeUndefined();
});
