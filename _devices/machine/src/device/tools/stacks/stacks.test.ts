import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { type DeviceStacks, DeviceStacksSchema, STACK_LOG_TAIL_DEFAULT, StackOpSchema } from "@intentic/sandbox-contract/schemas/device-stacks";
import { dockerAnswered, fakeDocker, grantWith } from "../../device-testing.js";
import { ScopeError } from "../../policy.js";
import { dockerFailure, listStacks, mergeStacks, parseComposeLs, parseContainers, stackAction, stackLogs, stackOpArgs } from "./stacks.js";

/* What `docker compose ls` and `docker ps` print, read and merged without a Docker engine. The fixtures are in the shapes
   Docker 29 and Compose 5 print on a Linux server (`ps` through CONTAINERS_FORMAT), the names and paths changed. These paths
   are on no machine, so no compose file is ever found. */

const ROOT = "/home/me/.intentic/machine/stacks";
const shopFiles = `${ROOT}/shop/compose.yaml,${ROOT}/shop/compose.prod.yaml`;

// One project deployed into the stacks folder from two files, and one whose containers are gone but which compose still
// lists.
const COMPOSE_LS = JSON.stringify([
    { Name: "shop", Status: "exited(1), running(2)", ConfigFiles: shopFiles },
    { Name: "ghost", Status: "exited(0)", ConfigFiles: "/srv/ghost/compose.yaml" },
]);

// `docker ps` through CONTAINERS_FORMAT, one line per container.
const row = (fields: Record<string, string>): string =>
    JSON.stringify({ container: "", image: "", state: "", status: "", project: "", service: "", workingDir: "", configFiles: "", kind: "", ...fields });
const PS = [
    row({ container: "shop-web-1", state: "running", status: "Up 3 hours (healthy)", project: "shop", service: "web", workingDir: `${ROOT}/shop`, configFiles: shopFiles }),
    row({ container: "shop-db-1", state: "running", status: "Up 3 hours (health: starting)", project: "shop", service: "db", workingDir: `${ROOT}/shop`, configFiles: shopFiles }),
    // A project compose ls did not list: it started between the two reads.
    row({ container: "late-api-1", state: "restarting", status: "Up 4 seconds (unhealthy)", project: "late", service: "api", workingDir: "/srv/late", configFiles: "/srv/late/compose.yaml" }),
    row({ container: "late-worker-1", state: "frozen", status: "Frozen", project: "late", service: "worker", workingDir: "/srv/late", configFiles: "/srv/late/compose.yaml" }),
    row({ container: "late-worker-2", state: "frozen", status: "Frozen", project: "late", service: "worker", workingDir: "/srv/late", configFiles: "/srv/late/compose.yaml" }),
    // A sandbox's own helper, started through compose.
    row({ container: "intentic-dind-host-1", state: "running", status: "Up 1 hour", project: "intentic-dind", service: "dind", workingDir: "/srv/dind", kind: "sandbox" }),
    // A project name compose would never make: it cannot be named back through the tools' arguments.
    row({ container: "Weird-1", state: "running", status: "Up", project: "Weird Name", service: "x" }),
].join("\n");

test("an empty engine in any of its spellings is no project, and an answer that is not the one asked for is a failure, never an empty list", () => {
    for (const empty of ["[]\n", "null", ""]) {
        expect(parseComposeLs(empty)).toEqual([]);
    }
    // A row with no name cannot be placed and is left out; the rest stands.
    expect(parseComposeLs('[{"Status":"running(1)"},{"Name":"a","Status":"running(1)","ConfigFiles":""}]')).toEqual([{ name: "a", status: "running(1)", configFiles: [] }]);
    expect(() => parseComposeLs("docker: 'compose' is not a docker command.")).toThrow("is not a docker command.");
    expect(() => parseContainers('{"ID":"afbfd4f98b32","Names":"x"}')).toThrow("docker ps answered with something other than what was asked for");
});

test("every project either read names is a stack, with its services, its files and whose it is", () => {
    const { stacks } = mergeStacks(ROOT, parseComposeLs(COMPOSE_LS), parseContainers(PS), "linux");
    expect(stacks.map(({ services, ...stack }) => ({ ...stack, services: services.map(({ container, state, health }) => [container, state, health]) }))).toEqual([
        { name: "ghost", status: "exited(0)", configFiles: ["/srv/ghost/compose.yaml"], managed: false, sandbox: false, services: [] },
        { name: "intentic-dind", status: "running(1)", configFiles: [], workingDir: "/srv/dind", managed: false, sandbox: true, services: [["intentic-dind-host-1", "running", undefined]] },
        {
            name: "late",
            // Built as compose ls builds its own, from the engine's words; one the contract does not know is `unknown`.
            status: "frozen(2), restarting(1)",
            configFiles: ["/srv/late/compose.yaml"],
            workingDir: "/srv/late",
            managed: false,
            sandbox: false,
            services: [["late-api-1", "restarting", "unhealthy"], ["late-worker-1", "unknown", undefined], ["late-worker-2", "unknown", undefined]],
        },
        {
            name: "shop",
            status: "exited(1), running(2)",
            configFiles: shopFiles.split(","),
            workingDir: `${ROOT}/shop`,
            managed: true,
            sandbox: false,
            services: [["shop-db-1", "running", "starting"], ["shop-web-1", "running", "healthy"]],
        },
    ]);
});

test("managed means run from a folder strictly inside the stacks root, by the rules of the platform that recorded it", () => {
    const at = (workingDir: string, root: string, platform: NodeJS.Platform): boolean =>
        mergeStacks(root, [], parseContainers(row({ container: "a-1", state: "running", project: "a", workingDir })), platform).stacks[0]?.managed ?? false;
    expect(at(`${ROOT}/a/deploy`, ROOT, "linux")).toBe(true);
    expect(at(ROOT, ROOT, "linux")).toBe(false);
    expect(at(`${ROOT}-old/a`, ROOT, "linux")).toBe(false);
    expect(at(`${ROOT}/../a`, ROOT, "linux")).toBe(false);
    const windowsRoot = "C:\\Users\\me\\.intentic\\machine\\stacks";
    expect(at("c:\\users\\me\\.intentic\\machine\\stacks\\a", windowsRoot, "win32")).toBe(true);
    expect(at("D:\\stacks\\a", windowsRoot, "win32")).toBe(false);
});

// Taking a stack down or deleting its data is the owner's to do by hand.
test("no op takes a stack down or deletes a volume", () => {
    const words = StackOpSchema.options.flatMap((op) => stackOpArgs("a", op, ["/srv/a/compose.yaml"]).flat());
    expect(words.filter((word) => ["down", "rm", "kill", "-v", "--volumes", "--rmi"].includes(word))).toEqual([]);
});

test("a docker that is not there, one stopped before it finished, and a failed run are told apart, with what was printed", () => {
    expect(dockerFailure("docker compose ls", { status: null, stdout: "", stderr: "spawn docker ENOENT", spawnCode: "ENOENT" }, 25_000)).toStartWith("Docker is not installed on this device");
    expect(dockerFailure("docker compose up", { status: null, stdout: "", stderr: " Image pulling" }, 600_000)).toMatch(/was stopped at its 600 s deadline.*\n\n Image pulling$/);
    expect(dockerFailure("docker compose up", { status: 1, stdout: "", stderr: "undefined volume data\n" }, 600_000, "web Pulled")).toBe(
        "docker compose up failed (exit 1).\n\nweb Pulled\nundefined volume data",
    );
});

const off: DeviceScopes = grantWith();
const shell: DeviceScopes = { ...off, shell: "on" };
const SANDBOX = "https://sandbox-0a1b2c3d4e5f.example.dev";

test("a stack is only driven under 'Run commands', by a name it has, and never a sandbox's own project", async () => {
    const { calls, docker } = fakeDocker({ ls: dockerAnswered(COMPOSE_LS), ps: dockerAnswered(PS) });
    await expect(stackAction("shop", "stop", off, SANDBOX, docker)).rejects.toBeInstanceOf(ScopeError);
    await expect(stackLogs("shop", undefined, off, SANDBOX, docker)).rejects.toBeInstanceOf(ScopeError);
    await expect(listStacks(off, SANDBOX, docker)).rejects.toBeInstanceOf(ScopeError);
    expect(calls).toEqual([]);
    await expect(stackAction("nope", "restart", shell, SANDBOX, docker)).rejects.toThrow('There is no compose stack called "nope"');
    await expect(stackAction("intentic-dind", "stop", shell, SANDBOX, docker)).rejects.toThrow("belongs to an Intentic sandbox");
    expect(calls.filter((call) => call.args[1] === "-p")).toEqual([]);
});

test("up and pull need the files compose started a stack from; the rest, and its logs, run on its containers without them", async () => {
    // ghost's file is not on this disk, and its working folder is gone.
    const { calls, docker } = fakeDocker({ ls: dockerAnswered(COMPOSE_LS), ps: dockerAnswered(PS), compose: dockerAnswered("", " Container ghost-1  Started\n") });
    await expect(stackAction("ghost", "up", shell, SANDBOX, docker)).rejects.toThrow("compose files that are gone (/srv/ghost/compose.yaml)");
    await expect(stackAction("ghost", "pull", shell, SANDBOX, docker)).rejects.toThrow("so `pull` cannot run on it");
    expect(await stackAction("ghost", "restart", shell, SANDBOX, docker)).toBe(" Container ghost-1  Started");
    expect(calls.at(-1)).toEqual({ args: ["compose", "-p", "ghost", "restart"], cwd: undefined });
    await stackLogs("ghost", undefined, shell, SANDBOX, docker);
    expect(calls.at(-1)?.args).toEqual(["compose", "-p", "ghost", "logs", "--no-color", "--tail", String(STACK_LOG_TAIL_DEFAULT)]);
});

const running = row({ id: "123", container: "shop-web-1", project: "shop", service: "web", ports: "0.0.0.0:8080->80/tcp, [::]:8080->80/tcp", state: "running" });
const zero = "0001-01-01T00:00:00Z";
const startedAt = "2026-12-01T13:45:20.654321Z";
const finishedAt = "2026-12-01T14:05:12Z";
const inspected = [
    JSON.stringify({ id: "456", restart: "on-failure", exitCode: 1, startedAt, finishedAt }),
    JSON.stringify({ id: "123", restart: "unless-stopped", exitCode: 0, startedAt, finishedAt }),
    JSON.stringify({ id: "789", restart: "no", exitCode: 0, startedAt: zero, finishedAt: zero }),
].join("\n");
const servicesOf = (listing: string): DeviceStacks["stacks"][number]["services"] => DeviceStacksSchema.parse(JSON.parse(listing)).stacks.flatMap((stack) => stack.services);

test("list_stacks adds ports and one inspect across all projects, joined by id, omitting zero times and stale exits", async () => {
    const stopped = row({ id: "456", container: "shop-db-1", project: "shop", service: "db", state: "exited" });
    const created = row({ id: "789", container: "notes-1", project: "notes", service: "notes", state: "created" });
    const { docker, calls } = fakeDocker({
        ps: dockerAnswered([running, stopped, created].join("\n")),
        respond: (args) => (args[0] === "inspect" ? dockerAnswered(inspected) : undefined),
    });
    expect(servicesOf(await listStacks(shell, SANDBOX, docker))).toEqual([
        { service: "notes", container: "notes-1", image: "", state: "created", status: "", restart: "no", exitCode: 0 },
        { service: "db", container: "shop-db-1", image: "", state: "exited", status: "", restart: "on-failure", exitCode: 1, startedAt, finishedAt },
        { service: "web", container: "shop-web-1", image: "", state: "running", status: "", ports: ["0.0.0.0:8080->80/tcp", "[::]:8080->80/tcp"], restart: "unless-stopped", startedAt },
    ]);
    expect(calls.filter((call) => call.args[0] === "inspect").map((call) => call.args.slice(3))).toEqual([["123", "456", "789"]]);
});

test("inspect failures, timeouts and unreadable lines leave the listing and the ports available", async () => {
    for (const result of [{ status: null, stdout: inspected, stderr: "" }, { status: 1, stdout: inspected, stderr: "gone" }, dockerAnswered("bad json")]) {
        const { docker } = fakeDocker({ ps: dockerAnswered(running), respond: (args) => (args[0] === "inspect" ? result : undefined) });
        expect(servicesOf(await listStacks(shell, SANDBOX, docker))).toEqual([
            { service: "web", container: "shop-web-1", image: "", state: "running", status: "", ports: ["0.0.0.0:8080->80/tcp", "[::]:8080->80/tcp"] },
        ]);
    }
});
