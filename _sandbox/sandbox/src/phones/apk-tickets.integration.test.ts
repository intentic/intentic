import { mkdir, mkdtemp, realpath, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PHONE_APK_MAX_BYTES, PHONE_FILE_TICKET_TTL_MS } from "@intentic/sandbox-contract/protocol/doors/phone-links";
import { Hono } from "hono";
import type { AppEnv } from "../app-env.js";
import type { RpcMessage } from "../agent/tools/turn-mounts.js";
import { type ApkPlaces, type ApkTicketDesk, createApkTickets } from "./apk-tickets.js";
import { createPhoneFileRoute } from "./phone-file.routes.js";

// An APK on its way to the owner's phone: which files a call may name, and that the bytes leave once, for the ticket of a
// call an agent made, to the phone it was made to.

const APK = Buffer.concat([Buffer.from("PK\u0003\u0004", "latin1"), Buffer.alloc(70_000, 7)]);

const stand = async () => {
    const at = await realpath(await mkdtemp(join(tmpdir(), "apk-tickets-")));
    const root = join(at, "work");
    const worktree = join(at, "worktrees", "conv-1");
    await mkdir(join(root, "app"), { recursive: true });
    await mkdir(join(worktree, "app"), { recursive: true });
    await writeFile(join(root, "app", "main.apk"), APK);
    await writeFile(join(worktree, "app", "own.apk"), APK);
    let clock = 0;
    const desk = createApkTickets({ now: () => clock });
    const shared: ApkPlaces = { root };
    const isolated: ApkPlaces = { root, checkout: { root, worktree, mirrors: [] } };
    return { at, root, worktree, desk, shared, isolated, tick: (ms: number) => void (clock += ms), done: () => rm(at, { recursive: true }) };
};

const call = (args: Record<string, unknown>, name = "install_app"): RpcMessage => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });

const ticketOf = async (desk: ApkTicketDesk, places: ApkPlaces, args: Record<string, unknown>, phone = "pixel"): Promise<string> => {
    const routed = await desk.route(phone, call(args), () => places);
    if (routed === undefined || "refusal" in routed) {
        throw new Error(`refused: ${routed?.refusal ?? "not routed"}`);
    }
    expect(routed.id).toBe(phone);
    return (routed.message.params as { arguments: { ticket: string } }).arguments.ticket;
};

const refusalOf = async (desk: ApkTicketDesk, places: ApkPlaces, path: string): Promise<string | undefined> => {
    const routed = await desk.route("pixel", call({ path }), () => places);
    return routed !== undefined && "refusal" in routed ? routed.refusal : undefined;
};

test("a conversation's path is read in its own checkout, and one in the shared tree reads the workspace", async () => {
    const { desk, shared, isolated, root, done } = await stand();
    for (const path of [`${root}/app/own.apk`, "app/own.apk"]) {
        const got = await desk.collect("pixel", await ticketOf(desk, isolated, { path }));
        expect(got).toMatchObject({ ok: true, name: "own.apk", bytes: APK.length });
        await (got.ok ? got.file.close() : undefined);
        expect(await refusalOf(desk, shared, path)).toContain("There is no file");
    }
    expect(await refusalOf(desk, shared, "app/main.apk")).toBeUndefined();
    await done();
});

test("a ticket the agent made up is replaced, and every other call goes on as it came", async () => {
    const { desk, shared, done } = await stand();
    expect(await ticketOf(desk, shared, { path: "app/main.apk", ticket: "mine" })).toHaveLength(43);
    expect(await desk.route("pixel", call({ path: "app/main.apk" }, "read_file"), () => shared)).toBeUndefined();
    expect(await desk.route("pixel", call({}), () => shared)).toBeUndefined();
    expect(await desk.route("pixel", { jsonrpc: "2.0", id: 2, method: "tools/list" }, () => shared)).toBeUndefined();
    await done();
});

test("nothing but an .apk inside the workspace leaves, whatever its name says", async () => {
    const { desk, shared, at, root, done } = await stand();
    await writeFile(join(at, "secret.apk"), APK);
    await writeFile(join(root, "notes.txt"), "private");
    await writeFile(join(root, "text.apk"), "private");
    await writeFile(join(root, "huge.apk"), APK);
    await truncate(join(root, "huge.apk"), PHONE_APK_MAX_BYTES + 1);
    await symlink(join(at, "secret.apk"), join(root, "out.apk"));
    await symlink(join(root, "notes.txt"), join(root, "link.apk"));
    await symlink(join(root, "app", "main.apk"), join(root, "fine.apk"));
    expect(await refusalOf(desk, shared, "../secret.apk")).toContain("outside the workspace");
    expect(await refusalOf(desk, shared, "out.apk")).toContain("outside the workspace");
    for (const path of ["notes.txt", "text.apk", "link.apk", "app"]) {
        expect(await refusalOf(desk, shared, path)).toContain("not an .apk");
    }
    expect(await refusalOf(desk, shared, "huge.apk")).toContain("at most 300 MB");
    expect(await refusalOf(desk, shared, "fine.apk")).toBeUndefined();
    await done();
});

test("a ticket opens the file once, for the phone it was made for, while it lives, and only if it is still one", async () => {
    const { desk, shared, root, tick, done } = await stand();
    const path = "app/main.apk";
    const used = await ticketOf(desk, shared, { path });
    const got = await desk.collect("pixel", used);
    await (got.ok ? got.file.close() : undefined);
    expect(got.ok).toBe(true);
    expect(await desk.collect("pixel", used)).toMatchObject({ ok: false, status: 404 });
    expect(await desk.collect("other", await ticketOf(desk, shared, { path }))).toMatchObject({ ok: false, status: 403 });
    const late = await ticketOf(desk, shared, { path });
    tick(PHONE_FILE_TICKET_TTL_MS + 1);
    expect(await desk.collect("pixel", late)).toMatchObject({ ok: false, status: 410 });
    const swapped = await ticketOf(desk, shared, { path });
    await writeFile(join(root, path), "something else now");
    expect(await desk.collect("pixel", swapped)).toMatchObject({ ok: false, status: 403 });
    await done();
});

test("over HTTP the phone's own token and the ticket bring the bytes, and the log holds neither", async () => {
    const { desk, shared, done } = await stand();
    const logged: unknown[] = [];
    const app = new Hono<AppEnv>().post(
        "/system/phones/file",
        createPhoneFileRoute({
            phones: { verify: async (presented) => (presented === "iph_pixel" ? { kind: "enrolled", id: "pixel", card: "pixel" } : { kind: "unknown" }) },
            apkTickets: desk,
            logger: { info: (...said: unknown[]) => void logged.push(said) },
        }),
    );
    const ask = (token: string, body: unknown) =>
        app.request("/system/phones/file", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    const ticket = await ticketOf(desk, shared, { path: "app/main.apk" });
    expect((await ask("iph_stranger", { ticket })).status).toBe(401);
    expect((await ask("iph_pixel", {})).status).toBe(400);
    const answer = await ask("iph_pixel", { ticket });
    expect([answer.status, answer.headers.get("content-length")]).toEqual([200, String(APK.length)]);
    expect(Buffer.from(await answer.arrayBuffer()).equals(APK)).toBe(true);
    const again = await ask("iph_pixel", { ticket });
    expect([again.status, await again.json()]).toEqual([404, { error: "that ticket is not one this sandbox issued, or it was already used" }]);
    expect(JSON.stringify(logged)).toContain("main.apk");
    expect(JSON.stringify(logged)).not.toContain(ticket);
    expect(JSON.stringify(logged)).not.toContain("iph_pixel");
    await done();
});
