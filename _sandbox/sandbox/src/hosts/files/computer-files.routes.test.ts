import { createHash } from "node:crypto";
import { SANDBOX_ROUTES } from "@intentic/sandbox-contract";
import { computerFilesContract } from "@intentic/sandbox-contract/contracts/computer-files.contract";
import { RAW_ROUTE_LIST } from "@intentic/sandbox-contract/protocol/raw/raw-routes";
import { routeAccess } from "@intentic/sandbox-contract/protocol/route-meta";
import { type CopyFile, type CopyFileResult, FILE_COPY_CHUNK_BYTES } from "@intentic/sandbox-contract/schemas/device-files";
import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import { unstubbed } from "@intentic/testing";
import { call, ORPCError } from "@orpc/server";
import { Hono } from "hono";
import type { AppEnv, OrpcContext } from "../../app-env.js";
import { createMediaTickets } from "../../auth/tokens/media-tickets.js";
import type { Services } from "../../composition.js";
import { errorCode, proven, routesClient } from "../../harness/route-client.testing.js";
import type { HostClient } from "../host-peer.js";
import { computerFileRoute, createComputerFilesRoutes } from "./computer-files.routes.js";
import { openComputerFile } from "./open-computer-file.js";
import { toolActor } from "../../auth/actor.js";

// The Files page's half of the daemon, with a fake computer behind it: who may ask, what a computer that cannot answer is
// said to be, and one file's bytes behind a ticket. The computer's own rules are its own tests (machine tools/browse).

type RouteServices = Parameters<typeof createComputerFilesRoutes>[0];

const sha = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
const CLIP = Buffer.from(Uint8Array.from({ length: FILE_COPY_CHUNK_BYTES * 2 + 17 }, (_, index) => index % 251));
const FILES: Record<string, Buffer> = {
    "C:\\Users\\me\\clip.mp4": CLIP,
    "C:\\Users\\me\\logo.svg": Buffer.from("<svg/>"),
    "C:\\Users\\me\\page.html": Buffer.from("<script/>"),
    "C:\\Users\\me\\empty.txt": Buffer.alloc(0),
};

interface Over {
    readonly online?: boolean;
    readonly features?: readonly string[];
    // The hash the computer claims for what it served.
    readonly claims?: string;
}

const fakeComputer = (over: Over) => {
    const calls: CopyFile[] = [];
    const open = new Map<string, { readonly path: string; from: number; at: number }>();
    const copyFile = async (op: CopyFile): Promise<CopyFileResult> => {
        calls.push(op);
        if (op.op === "get-open") {
            const bytes = FILES[op.path];
            if (bytes === undefined) {
                throw new ORPCError("FORBIDDEN", { message: `"${op.path}" is outside the folders this computer allows.` });
            }
            const from = op.from ?? 0;
            if (from > bytes.byteLength) {
                throw new ORPCError("BAD_REQUEST", { message: `"${op.path}" is ${bytes.byteLength} bytes, so there is nothing at ${from}` });
            }
            open.set(op.copy, { path: op.path, from, at: from });
            return { path: op.path, kind: "file", size: bytes.byteLength, name: op.path.slice(op.path.lastIndexOf("\\") + 1), executable: false };
        }
        if (op.op === "get-chunk") {
            const held = open.get(op.copy);
            if (held === undefined || held.at !== op.offset) {
                throw new ORPCError("BAD_REQUEST", { message: "no such copy" });
            }
            const bytes = FILES[held.path] ?? Buffer.alloc(0);
            const piece = bytes.subarray(op.offset, op.offset + FILE_COPY_CHUNK_BYTES);
            held.at += piece.byteLength;
            return held.at >= bytes.byteLength
                ? { data: piece.toString("base64"), sha256: over.claims ?? sha(bytes.subarray(held.from)) }
                : { data: piece.toString("base64") };
        }
        if (op.op === "close") {
            open.delete(op.copy);
        }
        return {};
    };
    const client = unstubbed<HostClient>("client", {
        copyFile,
        listFolder: async ({ path }) => ({
            places: [],
            path: path ?? "C:\\Users\\me",
            trail: [{ name: "me", path: "C:\\Users\\me" }],
            entries: [],
            total: 0,
        }),
        findFiles: async () => {
            throw new Error("the link dropped");
        },
    });
    const mediaTickets = createMediaTickets();
    const services = unstubbed<RouteServices>("services", {
        auth: unstubbed<NonNullable<RouteServices["auth"]>>("auth", {}),
        mediaTickets,
        hostHub: unstubbed<Services["hostHub"]>("hostHub", {
            client: (id) => (id === "rog" ? client : undefined),
            online: () => over.online ?? true,
            offline: (id) => `"${id}" is not connected right now`,
            state: () =>
                unstubbed<ReturnType<Services["hostHub"]["state"]>>("state", {
                    facts: unstubbed<DeviceFacts>("facts", { features: [...(over.features ?? ["file-copy", "file-browse"])] }),
                }),
        }),
    });
    const app = new Hono<AppEnv>().get("/computer-files/raw", computerFileRoute(services));
    const as = (tier: "owner" | "maintainer" | "collaborator" | "guest") =>
        routesClient(computerFilesContract, createComputerFilesRoutes(services), proven("ada@example.com", tier));
    const raw = async (path: string, headers: Record<string, string> = {}, more = ""): Promise<Response> => {
        const { ticket } = await as("maintainer").ticket({ computer: "rog", path });
        calls.length = 0;
        return await app.request(`/computer-files/raw?ticket=${ticket}${more}`, { headers });
    };
    return { calls, open, services, mediaTickets, app, as, raw };
};

const body = async (response: Response): Promise<Buffer> => Buffer.from(await response.arrayBuffer());

test("every route floors at Full access, for a person in the editor alone; the bytes are behind their ticket", () => {
    const routes = SANDBOX_ROUTES.filter((route) => route.name.startsWith("computerFiles."));
    expect(routes.map((route) => route.name).toSorted()).toEqual(["computerFiles.list", "computerFiles.search", "computerFiles.ticket"]);
    for (const route of routes) {
        expect({ route: route.name, ...routeAccess(route.method, route.meta) }).toMatchObject({
            route: route.name,
            floor: "maintainer",
            panel: false,
            control: "never",
            guest: false,
        });
    }
    const raw = RAW_ROUTE_LIST.filter((route) => route.path.startsWith("/computer-files/"));
    expect(raw).toHaveLength(1);
    expect(routeAccess("GET", raw[0]?.meta ?? {})).toMatchObject({ auth: "door", control: "never", guest: false });
});

test("a member below Full access and a program are refused before the computer is asked", async () => {
    const { as, services, calls } = fakeComputer({});
    for (const tier of ["collaborator", "guest"] as const) {
        for (const asked of [
            as(tier).list({ computer: "rog" }),
            as(tier).search({ computer: "rog", query: "x" }),
            as(tier).ticket({ computer: "rog", path: "C:\\Users\\me\\clip.mp4" }),
        ]) {
            await expect(asked).rejects.toMatchObject({ code: "FORBIDDEN" });
        }
    }
    const program: OrpcContext = { headers: new Headers(), method: "GET", url: "/computer-files", actor: toolActor("panel") };
    expect(await errorCode(call(createComputerFilesRoutes(services).list, { computer: "rog" }, { context: program }))).toBe("FORBIDDEN");
    expect(calls).toEqual([]);
    expect((await as("maintainer").list({ computer: "rog" })).path).toBe("C:\\Users\\me");
});

test("a computer that is away, one whose agent is too old, one that refuses and one that drops each say so", async () => {
    const list = (over: Over, computer = "rog") => fakeComputer(over).as("owner").list({ computer });
    await expect(list({ online: false })).rejects.toMatchObject({ code: "CONFLICT", message: '"rog" is not connected right now' });
    await expect(list({}, "gone")).rejects.toMatchObject({ code: "CONFLICT", message: '"gone" is not connected right now' });
    await expect(list({ features: ["file-copy"] })).rejects.toMatchObject({
        code: "CONFLICT",
        message: expect.stringContaining("too old to show its files"),
    });
    const { as, services } = fakeComputer({});
    await expect(as("owner").ticket({ computer: "rog", path: "C:\\Windows\\secret" })).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: expect.stringContaining("outside the folders"),
    });
    await expect(as("owner").search({ computer: "rog", query: "x" })).rejects.toMatchObject({
        code: "BAD_GATEWAY",
        message: '"rog" did not answer: the link dropped',
    });
    await expect(openComputerFile(services, "rog", "C:\\Windows\\secret")).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("a ticket opens its own file and no other door's ticket opens one", async () => {
    const { app, mediaTickets, raw } = fakeComputer({});
    const status = async (ticket: string): Promise<number> => (await app.request(`/computer-files/raw?ticket=${ticket}`)).status;
    for (const ticket of ["", "made-up", mediaTickets.mint("/workspace/secrets.txt").ticket, mediaTickets.mint("computer-file:not json").ticket]) {
        expect(await status(ticket)).toBe(401);
    }
    const whole = await raw("C:\\Users\\me\\clip.mp4");
    expect(whole.status).toBe(200);
    expect(Object.fromEntries(whole.headers)).toMatchObject({
        "content-type": "video/mp4",
        "content-length": String(CLIP.byteLength),
        "accept-ranges": "bytes",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
    });
    expect((await body(whole)).equals(CLIP)).toBe(true);
    const saved = await raw("C:\\Users\\me\\clip.mp4", {}, "&download=1");
    expect(saved.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''clip.mp4");
    const empty = await raw("C:\\Users\\me\\empty.txt");
    expect([empty.status, (await body(empty)).byteLength]).toEqual([200, 0]);
});

test("a range is opened where it starts, stops where it ends, and leaves nothing open on the computer", async () => {
    const { raw, calls, open } = fakeComputer({});
    const size = CLIP.byteLength;
    for (const [asked, start, end, opens] of [
        ["bytes=0-1", 0, 1, 1],
        [`bytes=${FILE_COPY_CHUNK_BYTES + 5}-`, FILE_COPY_CHUNK_BYTES + 5, size - 1, 1],
        [`bytes=100-${FILE_COPY_CHUNK_BYTES + 200}`, 100, FILE_COPY_CHUNK_BYTES + 200, 1],
        ["bytes=-10", size - 10, size - 1, 2],
    ] as const) {
        const response = await raw("C:\\Users\\me\\clip.mp4", { range: asked });
        expect([response.status, response.headers.get("content-range")]).toEqual([206, `bytes ${start}-${end}/${size}`]);
        expect((await body(response)).equals(CLIP.subarray(start, end + 1))).toBe(true);
        expect(calls.filter(({ op }) => op === "get-open")).toHaveLength(opens);
        expect(open.size).toBe(0);
    }
    const past = await raw("C:\\Users\\me\\clip.mp4", { range: `bytes=${size + 5}-` });
    expect([past.status, past.headers.get("content-range")]).toEqual([416, `bytes */${size}`]);
    expect(open.size).toBe(0);
});

test("a page is handed over as bytes and an SVG cannot run on its own", async () => {
    const { raw } = fakeComputer({});
    expect((await raw("C:\\Users\\me\\page.html")).headers.get("content-type")).toBe("application/octet-stream");
    expect((await raw("C:\\Users\\me\\logo.svg")).headers.get("content-security-policy")).toContain("sandbox");
});

test("a file sent on says what it is, ends as an error when its bytes do not match, and is let go when the asker leaves", async () => {
    const good = fakeComputer({ features: ["file-copy"] });
    const opened = await openComputerFile(good.services, "rog", "C:\\Users\\me\\clip.mp4");
    expect({ name: opened.name, size: opened.size, kind: opened.kind }).toEqual({ name: "clip.mp4", size: CLIP.byteLength, kind: "file" });
    expect((await body(new Response(opened.body))).equals(CLIP)).toBe(true);

    const bad = fakeComputer({ claims: "0".repeat(64) });
    const wrong = await openComputerFile(bad.services, "rog", "C:\\Users\\me\\clip.mp4");
    await expect(new Response(wrong.body).arrayBuffer()).rejects.toThrow("not what the computer read");
    expect(bad.open.size).toBe(0);

    const left = fakeComputer({});
    const reader = (await openComputerFile(left.services, "rog", "C:\\Users\\me\\clip.mp4")).body.getReader();
    await reader.read();
    await reader.cancel();
    expect(left.open.size).toBe(0);
});
