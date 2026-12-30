import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { StackDiffSchema, StackStatsSchema } from "@intentic/sandbox-contract/schemas/device-stacks";
import { dockerAnswered, fakeDocker, grantWith } from "../../device-testing.js";
import { ScopeError } from "../../policy.js";
import { envNames } from "./stack-config.js";
import { parseDiff, parseStats, stackInspect } from "./stack-inspect.js";
import { parseContainers } from "./stacks.js";

const sandbox = "https://sandbox.example.dev";
const shell: DeviceScopes = { ...grantWith(), shell: "on" };
const web = { project: "shop", service: "web", container: "shop-web-1", id: "abc", state: "running" };
const database = { project: "shop", service: "db", container: "shop-db-1", id: "def", state: "exited" };
const other = { project: "other", service: "worker", container: "other-worker-1", id: "ghi", state: "running" };
const unlabelled = { project: "shop", service: "", container: "shop-one-off", id: "jkl", state: "running" };
const ps = dockerAnswered([web, database, other, unlabelled].map((row) => JSON.stringify(row)).join("\n"));

test("the switch and compose service label gate each read, even when a caller knows another container's name", async () => {
    const fake = fakeDocker({ ps });
    await expect(stackInspect({ name: "shop", view: "stats" }, grantWith(), sandbox, fake.docker)).rejects.toBeInstanceOf(ScopeError);
    expect(fake.calls).toEqual([]);
    for (const service of ["worker", "other-worker-1", "shop-one-off", "abc", "--help"]) {
        await expect(stackInspect({ name: "shop", service, view: "diff" }, shell, sandbox, fake.docker)).rejects.toThrow(
            `There is no service called "${service}" in the compose stack "shop".`,
        );
    }
    await expect(stackInspect({ name: "shop", service: "web", view: "file" }, shell, sandbox, fake.docker)).rejects.toThrow("absolute path");
    expect(fake.calls.every(({ args }) => args[0] === "ps" || args[1] === "ls")).toBe(true);
});

const sample = { Name: "shop-web-1", CPUPerc: "1.23%", MemUsage: "312MiB / 15.5GiB", NetIO: "1.2kB / 3MB", BlockIO: "0B / 1.1GB", PIDs: "7" };
test("one docker stats asks only for the running services and reads IEC memory and decimal I/O", async () => {
    const { docker, calls } = fakeDocker({ ps, respond: (args) => (args[0] === "stats" ? dockerAnswered(JSON.stringify(sample)) : undefined) });
    const answer = StackStatsSchema.parse(JSON.parse(await stackInspect({ name: "shop", view: "stats" }, shell, sandbox, docker)));
    expect(calls.at(-1)?.args).toEqual(["stats", "--no-stream", "--format", "{{json .}}", "abc"]);
    expect(answer.at).toBeGreaterThan(0);
    expect(answer.services).toEqual([
        {
            service: "web",
            container: "shop-web-1",
            cpuPercent: 1.23,
            memoryBytes: 312 * 1024 ** 2,
            memoryLimitBytes: 15.5 * 1024 ** 3,
            netRxBytes: 1200,
            netTxBytes: 3_000_000,
            blockReadBytes: 0,
            blockWriteBytes: 1_100_000_000,
            pids: 7,
        },
    ]);
});

test("stats may lack optional metrics, and an empty running set never samples the entire engine", async () => {
    const rows = parseContainers(JSON.stringify(web));
    const minimal = { Name: web.container, CPUPerc: "102%", MemUsage: "750KiB", PIDs: "--" };
    const stats = parseStats(`${JSON.stringify(minimal)}\n${JSON.stringify(sample)}\n`, rows);
    expect(JSON.stringify(stats[0])).toBe(JSON.stringify({ service: "web", container: web.container, cpuPercent: 102, memoryBytes: 750 * 1024 }));
    expect(stats[1]?.pids).toBe(7);
    // Docker rounds to three digits, so just under the next unit comes out as an exponent.
    const [rounded] = parseStats(JSON.stringify({ ...minimal, NetIO: "1e+03kB / 1.2e+03MB" }), rows);
    expect(rounded).toMatchObject({ netRxBytes: 1_000_000, netTxBytes: 1_200_000_000 });
    expect(() => parseStats("broken", rows)).toThrow("unreadable");
    expect(() => parseStats(JSON.stringify({ ...minimal, MemUsage: "--" }), rows)).toThrow("memory");
    const { docker, calls } = fakeDocker({ ps: dockerAnswered(JSON.stringify(database)) });
    const answer = StackStatsSchema.parse(JSON.parse(await stackInspect({ name: "shop", view: "stats" }, shell, sandbox, docker)));
    expect(answer.services).toEqual([]);
    expect(calls).toHaveLength(2);
});

test("docker diff follows the service's id, works on a stopped container, preserves spaces and stops at 2000", async () => {
    const { docker, calls } = fakeDocker({
        ps,
        respond: (args) => (args[0] === "diff" ? dockerAnswered("A /a b\nC /c \r\nD /d\n? /unknown\n") : undefined),
    });
    const answer = StackDiffSchema.parse(JSON.parse(await stackInspect({ name: "shop", view: "diff", service: "db" }, shell, sandbox, docker)));
    expect(calls.at(-1)?.args).toEqual(["diff", "def"]);
    expect(answer).toEqual({
        changes: [
            { kind: "added", path: "/a b" },
            { kind: "changed", path: "/c " },
            { kind: "deleted", path: "/d" },
        ],
        truncated: false,
    });
    expect(parseDiff("C /log\n".repeat(2000)).truncated).toBe(false);
    const long = parseDiff("C /log\n".repeat(2001));
    expect(long.changes).toHaveLength(2000);
    expect(long.truncated).toBe(true);
});

test("dotenv yields variable names only, skipping comments, duplicates and even assignments within multiline values", () => {
    expect(
        envNames(
            [
                "  # SECRET=not-a-variable",
                "",
                "FOO=a=b",
                "export TOKEN = 'line 1",
                "SECRET=value",
                "line 3'",
                'MULTI="a \\"quoted\\" value',
                "HIDDEN=also-a-value",
                'end"',
                " EMPTY=",
                "FOO=again",
                "UNFINISHED='",
                "SECRET=still-not-a-variable",
            ].join("\r\n"),
        ),
    ).toEqual(["FOO", "TOKEN", "MULTI", "EMPTY", "UNFINISHED"]);
});

test("a service with replicas selects a running container by name and never forwards an empty id", async () => {
    const rows = [
        { ...web, container: "shop-web-3", id: "c3" },
        { ...web, container: "shop-web-1", id: "a1", state: "exited" },
        { ...web, container: "shop-web-2", id: "b2" },
    ];
    const fake = fakeDocker({ ps: dockerAnswered(rows.map((row) => JSON.stringify(row)).join("\n")) });
    const args = { name: "shop", view: "diff", service: "web" } as const;
    await stackInspect(args, shell, sandbox, fake.docker);
    expect(fake.calls.at(-1)?.args).toEqual(["diff", "b2"]);
    const incomplete = fakeDocker({ ps: dockerAnswered(JSON.stringify({ ...web, id: "" })) });
    await expect(stackInspect(args, shell, sandbox, incomplete.docker)).rejects.toThrow("container id");
    expect(incomplete.calls).toHaveLength(2);
});
