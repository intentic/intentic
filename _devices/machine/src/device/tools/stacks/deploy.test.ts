import { type DeviceStack, type StackContainerState, StackHealthSchema } from "@intentic/sandbox-contract/schemas/device-stacks";
import { dockerAnswered, fakeDeploySeams, fakeDocker } from "../../device-testing.js";
import { notReadyBecause, pinnedImage, waitHealthy } from "./deploy-health.js";
import { refuseTakeover } from "./deploy.js";
import { hideSecrets, secretsOf } from "./stack-state.js";
import { type ContainerRow, parseContainers } from "./stacks.js";

/* The parts of a managed deploy that read no disk: when a container counts as up, which digest pins an image, what is
   hidden from an answer, and when a project may be adopted. Docker and the clock are fakes (device-testing.ts). */

// One container as `docker ps` prints it through CONTAINERS_FORMAT, read back.
const row = (fields: Readonly<Record<string, string>>): ContainerRow => {
    const line = JSON.stringify({ container: "a-web-1", state: "running", status: "Up 1 minute", project: "a", service: "web", ...fields });
    const [read] = parseContainers(line);
    if (read === undefined) {
        throw new Error(`no container in ${line}`);
    }
    return read;
};

test.each<[Readonly<Record<string, string>>, string | undefined]>([
    [{}, undefined],
    [{ status: "Up 2 minutes (healthy)" }, undefined],
    [{ status: "Up 4 seconds (health: starting)" }, "web is still starting (its healthcheck has not passed yet)"],
    [{ status: "Up 2 minutes (unhealthy)" }, "web is unhealthy"],
    [{ state: "restarting", status: "Restarting (1) 3 seconds ago" }, "web is restarting (Restarting (1) 3 seconds ago)"],
    // A one-shot that finished.
    [{ state: "exited", status: "Exited (0) 10 seconds ago" }, undefined],
    [{ state: "exited", status: "Exited (137) 10 seconds ago" }, "web is exited (Exited (137) 10 seconds ago)"],
])("a container with %j is not ready because: %p", (fields, why) => {
    expect(notReadyBecause(row(fields))).toBe(why);
});

test("the health wait trusts nothing in its first seconds, and stops at the deploy's deadline when that comes first", async () => {
    const starting = JSON.stringify({ container: "a-web-1", state: "running", status: "Up 1 second (health: starting)", project: "a", service: "web" });
    const fake = fakeDeploySeams();
    const health = StackHealthSchema.parse({ timeoutSeconds: 600 });
    const { docker } = fakeDocker({ ps: dockerAnswered(starting) });
    await expect(waitHealthy("a", health, docker, fake.seams, fake.seams.now() + 20_000)).rejects.toThrow('"a" did not come up healthy within 20 s: web is still starting');
    expect(fake.slept[0]).toBe(5_000);
    expect(fake.slept.reduce((sum, ms) => sum + ms, 0)).toBe(20_000);
});

test("a service's image is pinned by the registry digest of the repository it names, else by its image id", () => {
    const digest = (repo: string): string => `${repo}@sha256:${"d".repeat(64)}`;
    const others = [digest("mirror.example.com/postgres"), digest("ghcr.io/me/other")];
    for (const [ref, repo] of [
        ["postgres", "postgres"],
        ["docker.io/library/postgres:18", "postgres"],
        ["ghcr.io/me/api:main", "ghcr.io/me/api"],
        [digest("ghcr.io/me/api"), "ghcr.io/me/api"],
        // A registry's port is no tag.
        ["localhost:5000/app", "localhost:5000/app"],
        ["localhost:5000/app:1", "localhost:5000/app"],
    ] as const) {
        expect(pinnedImage(ref, "sha256:id", [...others, digest(repo)]), ref).toBe(digest(repo));
    }
    // Pinned already: kept to the letter, or the rollback would recreate a container whose image never changed.
    const written = `postgres:18-alpine@sha256:${"d".repeat(64)}`;
    expect(pinnedImage(written, "sha256:id", [digest("postgres")])).toBe(written);
    // Built here, or pulled under another name.
    expect(pinnedImage("shop-web", "sha256:built", [])).toBe("sha256:built");
    expect(pinnedImage("ghcr.io/me/api:main", "sha256:api", others)).toBe("sha256:api");
});

test("every env value and registry login long enough to be a secret is hidden from what a deploy says, quoted or not, and on every line it spans", () => {
    const env = ['DATABASE_URL="postgres://app:pw-0123456789@db/app"', "PORT=8080", "export TOKEN='tok-abcdefghij'", 'CERT="-----BEGIN CERT-----', "MIIBszCCAVmgAwIBAgIU", '-----END CERT-----"'].join("\n");
    const secrets = secretsOf({ env, registries: [{ host: "ghcr.io", username: "me", password: "ghp_0123456789" }] });
    const said = hideSecrets(
        `url postgres://app:pw-0123456789@db/app port 8080 token tok-abcdefghij cert MIIBszCCAVmgAwIBAgIU login ghp_0123456789 auth ${Buffer.from("me:ghp_0123456789").toString("base64")}`,
        secrets,
    );
    expect(said).toBe("url [hidden] port 8080 token [hidden] cert [hidden] login [hidden] auth [hidden]");
});

// A project another tool started from /srv/legacy, one `db` container per state given.
const legacy = (states: readonly StackContainerState[], kind: Pick<DeviceStack, "managed" | "sandbox"> = { managed: false, sandbox: false }): DeviceStack => ({
    name: "legacy",
    status: "",
    configFiles: [],
    workingDir: "/srv/legacy",
    ...kind,
    services: states.map((state) => ({ service: "db", container: `legacy-db-${state}`, image: "postgres:18", state, status: "" })),
});

test("adopt takes a project no deploy put here only once none of its containers runs", () => {
    expect(refuseTakeover(legacy(["exited", "created", "dead"]), true)).toBe(true);
    for (const state of ["running", "restarting", "paused"] as const) {
        expect(() => refuseTakeover(legacy(["exited", state]), true)).toThrow(`legacy-db-${state} is ${state}: stop it on this device`);
    }
    expect(() => refuseTakeover(legacy(["exited"]), false)).toThrow("Deploy under another name.");
    expect(() => refuseTakeover(legacy(["exited"], { managed: false, sandbox: true }), true)).toThrow("an Intentic sandbox's own compose project");
    // A stack a deploy already put here, and a name nothing runs under, are no takeover.
    expect(refuseTakeover(legacy(["running"], { managed: true, sandbox: false }), false)).toBe(false);
    expect(refuseTakeover(undefined, false)).toBe(false);
});
