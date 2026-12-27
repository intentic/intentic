import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { discoverRepos } from "../workspace/layout/repo-discovery.js";
import { type CopyDaemon, copyDaemon, jobEnded } from "./copies.testing.js";
import { until } from "./engine/engine.testing.js";
import { git, write } from "./kinds/content-kinds.testing.js";

// Two whole daemons, one copying from the other over HTTP by the calls the editor makes: what a person sees from the
// request to the undo.

const open: CopyDaemon[] = [];
afterEach(async () => {
    await Promise.all(open.splice(0).map(async (daemon) => daemon.close()));
});

const read = async (daemon: CopyDaemon, path: string): Promise<string | undefined> =>
    await readFile(join(daemon.workspace, path), "utf8").catch(() => undefined);

test("a folder, a repository with uncommitted work and a file of keys go from one daemon to the other, and back out", async () => {
    const [from, to] = [await copyDaemon("source"), await copyDaemon("target")];
    open.push(from, to);
    write(from.workspace, { "notes/today.md": "today", "notes/deep/later.md": "later", ".env": "TOKEN=hunter2", "app/a.ts": "one" });
    const source = join(from.workspace, "app");
    git(source, "init", "-q");
    git(source, "add", "-A");
    git(source, "commit", "-qm", "first");
    git(source, "branch", "feature");
    write(source, { "a.ts": "two", "b.ts": "new", "node_modules/x.js": "x" });

    const { request } = await to.client.copies.request();
    const { offer } = await from.client.copies.offer({ request, credentials: true });
    const { token } = await to.client.copies.plan({ offer });
    await until(async () => {
        const { plan } = await to.client.copies.state();
        return plan?.token === token && plan.measuring !== true;
    }, 30_000);
    const { plan } = await to.client.copies.state();
    expect(plan?.items.filter(({ kind }) => ["files", "repo"].includes(kind)).map(({ id, state, recommended }) => [id, state, recommended])).toEqual([
        ["files:.env", "new", true],
        ["files:notes", "new", true],
        ["repo:app", "new", true],
    ]);

    const { id } = await to.client.copies.start({ token, items: ["files:.env", "files:notes", "repo:app"], credentials: true });
    const job = await jobEnded(to, id);
    expect(job.items.map(({ id: item, phase, error }) => [item, phase, error])).toEqual([
        ["files:.env", "done", undefined],
        ["files:notes", "done", undefined],
        ["repo:app", "done", undefined],
    ]);
    expect(await read(to, ".env")).toBe("TOKEN=hunter2");
    expect(await read(to, "notes/deep/later.md")).toBe("later");
    expect(await discoverRepos(to.workspace)).toEqual(["app"]);
    expect(git(join(to.workspace, "app"), "status", "--porcelain")).toBe("M a.ts\n?? b.ts");
    expect(git(join(to.workspace, "app"), "branch", "--format=%(refname:short)")).toBe("feature\nmain");
    expect((await to.client.workspace.repos()).repos).toContain("app");
    // Said to nobody: not in the job, not on the disk of it.
    expect(JSON.stringify(await to.client.copies.state())).not.toContain("hunter2");

    await to.client.copies.undo({ job: id, items: ["repo:app", "files:notes", "files:.env"] });
    await until(async () => (await jobEnded(to, id)).items.every(({ phase }) => phase === "undone"), 30_000);
    expect(existsSync(join(to.workspace, "app"))).toBe(false);
    expect(existsSync(join(to.workspace, "notes"))).toBe(false);
    await to.client.copies.dismiss();
    expect((await to.client.copies.state()).jobs).toEqual([]);
    // Two whole daemons are composed, copy over HTTP and wait on the disk: seconds on a quiet machine, many on a busy one.
}, 90_000);
