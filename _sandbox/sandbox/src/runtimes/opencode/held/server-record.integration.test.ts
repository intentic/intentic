import { chmodSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { startDoorRelay } from "../../../agent/run/held/relay/door-relay.js";
import { TURN_MOUNT_BASE } from "../../../agent/tools/turn-mounts.js";
import { identityOf, killIdentity } from "../../../sessions/held-files.js";
import { stubEnv, unstubAllEnvs } from "@intentic/testing/bun";
import type { OpenCodeMcpServer } from "../opencode-mcp.js";
import { leftServer, reachedThrough } from "./held-server.js";
import { authFileIn, newServerDir, programOf, readServerRecord, removeServer, sameIdentity, type ServerRecord, writeAuthFile, writeServerRecord } from "./server-record.js";

// The record a server that outlives the daemon is found by: who may read it, what program it names, and when it is not used.

let dir = "";
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "server-record-"));
    stubEnv("INTENTIC_HELD_DIR", join(dir, "held"));
});
afterEach(() => {
    unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
});

const GONE = { pid: 4_194_303, startTimeTicks: 1 };
const program = (name: string, text = "#!/bin/sh\n"): string => {
    const path = join(dir, name);
    writeFileSync(path, text);
    chmodSync(path, 0o755);
    return path;
};
const recordIn = async (over: Partial<ServerRecord> = {}): Promise<ServerRecord> => {
    const record: ServerRecord = {
        v: 1,
        dir: await newServerDir(),
        url: "http://127.0.0.1:1",
        authorization: "Basic c2VjcmV0",
        program: "/opt/opencode:1:1",
        holder: GONE,
        agent: GONE,
        shielded: true,
        geminiModels: [],
        routes: [],
        providers: {},
        ...over,
    };
    await writeServerRecord(record);
    return record;
};

test("the credential and the record are the owner's alone, and a server is forgotten only by its own folder", async () => {
    const record = await recordIn();
    await writeAuthFile(record.dir, record.authorization);
    const modes = [record.dir, authFileIn(record.dir), join(dirname(record.dir), "server.json")].map((path) => statSync(path).mode & 0o777);
    expect(modes).toEqual([0o700, 0o600, 0o600]);
    expect(await readServerRecord()).toEqual(record);
    await removeServer(await newServerDir());
    expect(await readServerRecord()).toEqual(record);
    await removeServer(record.dir);
    expect(await readServerRecord()).toBeUndefined();
});

test("a program is named by the file it is, through its links, so another version is another name", async () => {
    const one = program("opencode-1");
    const link = join(dir, "opencode");
    symlinkSync(one, link);
    const name = await programOf(link);
    expect(name).toStartWith(`${one}:`);
    expect(await programOf(one)).toBe(name);
    writeFileSync(one, "#!/bin/sh\n# newer\n");
    expect(await programOf(link)).not.toBe(name);
    expect(await programOf(join(dir, "none"))).toBeUndefined();
});

test("a process is the same only with the start it had", () => {
    const own = identityOf(process.pid);
    expect(sameIdentity(own, own)).toBe(true);
    expect(sameIdentity(own, { ...own!, startTimeTicks: own!.startTimeTicks + 1 })).toBe(false);
    expect(sameIdentity(undefined, undefined)).toBe(false);
});

const command = (): string => program("opencode-now");
const HERE = identityOf(process.pid)!;

// Never one whose processes are this test's own: a server not gone on with is ended.
test.each<[why: string, over: () => Promise<Partial<ServerRecord>>]>([
    ["it is not running any more", async () => ({})],
    ["it is not running any more", async () => ({ holder: { ...HERE, startTimeTicks: HERE.startTimeTicks + 1 } })],
])("a server left behind is not gone on with where %s, and its record goes", async (why, over) => {
    await recordIn(await over());
    const said = jest.fn();
    expect(await leftServer(command(), { info: said })).toBeUndefined();
    expect(said.mock.calls.map(([facts]) => (facts as { readonly why: string }).why)).toEqual([why]);
    expect(await readServerRecord()).toBeUndefined();
});

test("no record is no server, and nothing to say", async () => {
    const said = jest.fn();
    expect(await leftServer(command(), { info: said })).toBeUndefined();
    expect(said).not.toHaveBeenCalled();
});

test("a turn's sessions reach the daemon's own tools through the server's relay while it runs, and everybody else's directly", async () => {
    const DAEMON = "http://127.0.0.1:8787";
    const server = (url: string): OpenCodeMcpServer => ({ name: url, config: { type: "remote", url, headers: { Authorization: "Bearer t" }, oauth: false, codemode: false } });
    const servers = [server(`${DAEMON}${TURN_MOUNT_BASE}/ui`), server("https://mcp.example.com/mcp")];
    const relay = await startDoorRelay(DAEMON, "test:server-record", { class: "agentRuntime", spawnDepth: 0 });
    try {
        expect(reachedThrough(relay, servers).map(({ name, config }) => [name, config.url, config.headers])).toEqual([
            [servers[0]!.name, `${relay.origin}${TURN_MOUNT_BASE}/ui`, { Authorization: "Bearer t" }],
            [servers[1]!.name, servers[1]!.name, { Authorization: "Bearer t" }],
        ]);
        expect(reachedThrough(undefined, servers)).toBe(servers);
    } finally {
        killIdentity(relay);
    }
    expect(reachedThrough({ ...GONE, origin: relay.origin }, servers)).toBe(servers);
});
