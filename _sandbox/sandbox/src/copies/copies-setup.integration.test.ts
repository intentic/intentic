import { spawnSync } from "node:child_process";
import type { CopyPlan } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { STARTING_ROLE } from "@intentic/sandbox-contract/schemas/roles";
import { customPath } from "../environment/overlay.js";
import { writeRolePrompt } from "../roles/role-kit.js";
import { type CopyDaemon, copyDaemon, jobEnded } from "./copies.testing.js";
import { until } from "./engine/engine.testing.js";
import { write } from "./kinds/content-kinds.testing.js";

// What a sandbox was set up with, over two whole daemons: secrets, a connection and what rests on them, with their
// credentials and without.

const open: CopyDaemon[] = [];
afterEach(async () => {
    await Promise.all(open.splice(0).map(async (daemon) => daemon.close()));
});

const filled = async (): Promise<CopyDaemon> => {
    const from = await copyDaemon("source");
    open.push(from);
    const { services, workspace } = from;
    await services.sandboxSecrets.set("SHOP_KEY", "hunter2-secret");
    await services.capabilities.upsert({ id: "fly", kind: "cli", config: { provider: "fly", token: "hunter2-token", org: "shop" } });
    await services.roles.upsert({ id: "writer", label: "Writer", capabilities: ["fly"] });
    await writeRolePrompt(workspace, "writer", "Writer", "Write plainly.");
    await services.automations.upsert({
        id: "mail",
        trigger: { kind: "schedule", cron: "0 9 * * *" },
        prompt: "Send it",
        enabled: true,
        actsAs: "writer",
    });
    await services.files.write(customPath(services), "# ---- jq ----\nRUN apt-get install -y jq\n");
    write(workspace, { "AGENTS.md": "Write tests.\n", "notes/a.md": "a", ".env": "KEY=hunter2-env" });
    return from;
};

const planned = async (from: CopyDaemon, to: CopyDaemon, credentials: boolean): Promise<CopyPlan> => {
    const { request } = await to.client.copies.request();
    const { offer } = await from.client.copies.offer({ request, credentials });
    const { token } = await to.client.copies.plan({ offer });
    let plan: CopyPlan | undefined;
    await until(async () => {
        ({ plan } = await to.client.copies.state());
        return plan?.token === token && plan.measuring !== true;
    }, 30_000);
    // SAFETY: `until` ends only once it is there.
    return plan as CopyPlan;
};

// Apps are those installed on the machine this runs on, whatever they are.
const statesOf = (plan: CopyPlan): Record<string, string> =>
    Object.fromEntries(plan.items.filter(({ kind }) => kind !== "app").map(({ id, state }) => [id, state]));

const everythingNew = async (from: CopyDaemon, to: CopyDaemon, credentials: boolean): Promise<string> => {
    const { token, items } = await planned(from, to, credentials);
    const picked = items.filter(({ kind, state }) => kind !== "app" && state === "new").map(({ id }) => id);
    const { id } = await to.client.copies.start({ token, items: picked, credentials });
    const job = await jobEnded(to, id);
    expect(job.items.filter(({ phase }) => phase !== "done")).toEqual([]);
    expect(JSON.stringify(await to.client.copies.state())).not.toContain("hunter2");
    return id;
};

const holding = (folder: string): string => spawnSync("grep", ["-rl", "hunter2", folder], { encoding: "utf8" }).stdout;

const SETUP = {
    "secret:SHOP_KEY": "new",
    "connection:fly": "new",
    "instructions:AGENTS.md": "new",
    "role:writer": "new",
    "automation:mail": "new",
    "environment:tools": "new",
    "files:.env": "new",
    "files:notes": "new",
};
// The role every sandbox starts with is on both already, so there is nothing of it to bring.
const AT_FIRST = { ...SETUP, [`role:${STARTING_ROLE.id}`]: "same" };

test("a set-up sandbox goes to an empty one with its keys, is the same there, and comes back out", async () => {
    const [from, to] = [await filled(), await copyDaemon("target")];
    open.push(to);
    expect(statesOf(await planned(from, to, true))).toEqual(AT_FIRST);
    const job = await everythingNew(from, to, true);
    expect(await to.services.sandboxSecrets.get("SHOP_KEY")).toBe("hunter2-secret");
    expect(await to.services.capabilities.get("fly")).toEqual(await from.services.capabilities.get("fly"));
    expect((await to.services.automations.get("mail"))?.enabled).toBe(false);
    // The keys are where this sandbox keeps its own, and nowhere in what the copy left behind.
    expect(holding(to.history)).toBe("");
    expect(new Set(Object.values(statesOf(await planned(from, to, true))))).toEqual(new Set(["same"]));

    await to.client.copies.undo({ job, items: Object.keys(SETUP) });
    await until(async () => (await jobEnded(to, job)).items.every(({ phase }) => phase === "undone"), 30_000);
    expect(statesOf(await planned(from, to, true))).toEqual(AT_FIRST);
    // Two whole daemons are composed, copy over HTTP and wait on the disk: seconds on a quiet machine, many on a busy one.
}, 90_000);

test("without credentials no key leaves, and what is nothing but a key stays", async () => {
    const [from, to] = [await filled(), await copyDaemon("target")];
    open.push(to);
    expect(statesOf(await planned(from, to, false))).toEqual({ ...AT_FIRST, "secret:SHOP_KEY": "blocked", "files:.env": "blocked" });
    await everythingNew(from, to, false);
    expect(await to.services.capabilities.get("fly")).toEqual({ id: "fly", kind: "cli", config: { provider: "fly", org: "shop" } });
    expect(holding(to.history) + holding(to.workspace)).toBe("");
    // Two whole daemons are composed, copy over HTTP and wait on the disk: seconds on a quiet machine, many on a busy one.
}, 90_000);
