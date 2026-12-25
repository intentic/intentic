import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { type FakeFly, installFakeFly } from "./fly-fake.js";

// The rules the platform's hosted suites trust this fake to enforce as Fly does.

const install = (options: Parameters<typeof installFakeFly>[1] = {}): FakeFly => installFakeFly((name, value) => stubGlobal(name, value), options);

const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> => {
    const response = await fetch(`https://api.machines.dev/v1/apps/app${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    return { status: response.status, json: text === "" ? {} : JSON.parse(text) };
};

afterEach(() => {
    unstubAllGlobals();
});

/* THE ANSWER FLY GIVES to a snapshot request is the backup job it scheduled, not the snapshot: the client that read it as
 * one passed every suite while this fake answered the listed shape, and failed every real migration (2026-10-01). */
it("answers a snapshot request with the backup job, and lists the snapshot under the id it names", async () => {
    const fly = install();
    const { volume } = fly.seedSandbox("app");
    const taken = await call("POST", `/volumes/${volume.id}/snapshots`);
    expect(Object.keys(taken.json)).toEqual(["Msg"]);
    const id = taken.json.Msg.backup.graph_id as string;
    expect((await call("GET", `/volumes/${volume.id}/snapshots`)).json).toEqual([
        { id, status: "created", created_at: fly.snapshots.get(id)?.createdAt, size: volume.usedBytes },
    ]);
    // A finished one is no bar to the next, and restoring it carries the bytes across.
    expect((await call("POST", `/volumes/${volume.id}/snapshots`)).status).toBe(200);
    const restored = await call("POST", "/volumes", { size_gb: 10, snapshot_id: id });
    expect(fly.volumes.get(restored.json.id)?.usedBytes).toBe(volume.usedBytes);
});

it("lists an unfinished snapshot under Fly's zero time, restores nothing from it and takes no other", async () => {
    const { volume } = install({ faults: { snapshotNeverFinishes: true } }).seedSandbox("app");
    const id = (await call("POST", `/volumes/${volume.id}/snapshots`)).json.Msg.backup.graph_id as string;
    expect((await call("GET", `/volumes/${volume.id}/snapshots`)).json).toEqual([{ id, status: "running", created_at: "0001-01-01T00:00:00Z", size: 0 }]);
    expect((await call("POST", "/volumes", { size_gb: 25, snapshot_id: id })).status).toBe(422);
    expect((await call("POST", `/volumes/${volume.id}/snapshots`)).status).toBe(412);
});

it("neither forks into a smaller volume nor shrinks one, and a fork carries the bytes", async () => {
    const fly = install();
    const { volume } = fly.seedSandbox("app", { sizeGb: 25 });
    expect((await call("POST", "/volumes", { size_gb: 10, source_volume_id: volume.id })).status).toBe(422);
    expect((await call("PUT", `/volumes/${volume.id}/extend`, { size_gb: 10 })).status).toBe(422);
    const forked = await call("POST", "/volumes", { size_gb: 25, source_volume_id: volume.id });
    expect(fly.volumes.get(forked.json.id)).toMatchObject({ sizeGb: 25, usedBytes: volume.usedBytes });
});

it("takes an app's machines and volumes with it, and answers 404 for anything it does not model", async () => {
    const fly = install();
    fly.seedSandbox("app");
    fly.seedSandbox("other");
    await call("DELETE", "");
    expect([[...fly.apps], [...fly.machines.values()].map(({ app }) => app), [...fly.volumes.values()].map(({ app }) => app)]).toEqual([["other"], ["other"], ["other"]]);
    expect((await call("GET", "/nothing-here")).status).toBe(404);
});

it("runs a command only in a started machine", async () => {
    const { machine } = install().seedSandbox("app");
    expect((await call("POST", `/machines/${machine.id}/exec`, { command: ["plan"] })).json).toMatchObject({ exit_code: 0 });
    await call("POST", `/machines/${machine.id}/stop`);
    expect((await call("POST", `/machines/${machine.id}/exec`, { command: ["plan"] })).status).toBe(412);
});

/* SUSPEND AS FLY DOCUMENTS IT: a running machine of up to 4 GB keeps its memory and resumes on the next start; a stop or
 * a config change spends the snapshot, and the start after boots. */
it("resumes a suspended machine, and boots one whose snapshot a stop or a config change dropped", async () => {
    const { machine } = install().seedSandbox("app");
    const at = `/machines/${machine.id}`;
    machine.config = { guest: { memory_mb: 8_192 } };
    expect((await call("POST", `${at}/suspend`)).status).toBe(412);
    machine.config = { guest: { memory_mb: 4_096 } };
    expect((await call("POST", `${at}/suspend`)).status).toBe(200);
    expect((await call("POST", `${at}/suspend`)).status).toBe(412);
    await call("POST", `${at}/start`);
    expect([machine.state, machine.cameUp]).toEqual(["started", "resumed"]);
    for (const drop of [() => call("POST", `${at}/stop`), () => call("POST", at, { config: { image: "next" } })]) {
        await call("POST", `${at}/suspend`);
        await drop();
        await call("POST", `${at}/start`);
        expect([machine.state, machine.cameUp]).toEqual(["started", "booted"]);
    }
});
