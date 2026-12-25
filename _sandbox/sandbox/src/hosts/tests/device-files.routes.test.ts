import { createHash } from "node:crypto";
import { type CopyFile, type CopyFileResult, FILE_COPY_CHUNK_BYTES } from "@intentic/sandbox-contract/schemas/device-files";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../app-env.js";
import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import type { DoorServices } from "../device-door.routes.js";
import { createDeviceFileRoutes } from "../device-files.routes.js";
import type { HostClient } from "../host-peer.js";
import { provenTurnHeaders } from "../../seams/workload-stamp.testing.js";

// The `devices copy` door with a fake computer behind it, where it goes wrong; devices-copy.integration.test.ts carries
// real copies through it from the command.

interface Fake {
    readonly calls: CopyFile[];
    readonly app: Hono<AppEnv>;
}

interface Over {
    readonly reaches?: boolean;
    readonly online?: boolean;
    readonly features?: readonly string[];
    // The op the link drops at.
    readonly drops?: CopyFile["op"];
    // What the computer serves for a get, and the hash it claims for it.
    readonly serves?: Buffer;
    readonly claims?: string;
}

const sha = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

const answer = (op: CopyFile, over: Over): CopyFileResult => {
    const served = over.serves ?? Buffer.alloc(0);
    switch (op.op) {
        case "put-open":
            return { path: `C:\\Users\\me\\${op.name}` };
        case "put-commit":
            return { path: "C:\\Users\\me\\landed.bin" };
        case "get-open":
            return { path: op.path, kind: "file", size: served.byteLength, name: "dump.bin", executable: false };
        case "get-chunk": {
            const piece = served.subarray(op.offset, op.offset + FILE_COPY_CHUNK_BYTES);
            const last = op.offset + piece.byteLength >= served.byteLength;
            return last ? { data: piece.toString("base64"), sha256: over.claims ?? sha(served) } : { data: piece.toString("base64") };
        }
        default:
            return {};
    }
};

const fake = (over: Over = {}): Fake => {
    const calls: CopyFile[] = [];
    const client = {
        copyFile: async (op: CopyFile): Promise<CopyFileResult> => {
            calls.push(op);
            if (over.drops === op.op) {
                throw new Error("the link dropped");
            }
            return answer(op, over);
        },
    };
    const services = unstubbed<DoorServices>("services", {
        conversations: unstubbed<Services["conversations"]>("conversations", {}),
        runGrants: unstubbed<Services["runGrants"]>("runGrants", { allows: () => false }),
        turnMounts: unstubbed<Services["turnMounts"]>("turnMounts", {
            reaches: (conversation, target) => (over.reaches ?? true) && conversation === "conv-a" && target.kind === "device" && target.id === "rog",
        }),
        hostHub: unstubbed<Services["hostHub"]>("hostHub", {
            client: (id) => (id === "rog" ? unstubbed<HostClient>("client", client) : undefined),
            online: () => over.online ?? true,
            state: () => unstubbed<ReturnType<Services["hostHub"]["state"]>>("state", { facts: unstubbed<DeviceFacts>("facts", { features: [...(over.features ?? ["file-copy"])] }) }),
        }),
    });
    const app = new Hono<AppEnv>();
    const routes = createDeviceFileRoutes(services);
    app.post("/devices/:name/files", routes.put);
    app.get("/devices/:name/files", routes.get);
    return { calls, app };
};

const bytes = Buffer.alloc(FILE_COPY_CHUNK_BYTES * 2 + 17, 7);
const headers = provenTurnHeaders("conv-a");
const putQuery = `?path=${encodeURIComponent("C:\\Users\\me")}&name=tool.bin&kind=file&size=${bytes.byteLength}&sha256=${sha(bytes)}`;
const put = (app: Hono<AppEnv>) => app.request(`/devices/rog/files${putQuery}`, { method: "POST", headers, body: new Uint8Array(bytes) });

// What a refused route answers.
const RefusalSchema = z.object({ error: z.string() });
const refusalOf = async (response: Response): Promise<string> => RefusalSchema.parse(await response.json()).error;
const get = (app: Hono<AppEnv>) => app.request(`/devices/rog/files?path=${encodeURIComponent("C:\\dumps\\dump.bin")}`, { headers });

test("a copy that fails part-way is closed on the computer, and says how far it got", async () => {
    const { calls, app } = fake({ drops: "put-commit" });
    const response = await put(app);
    expect(response.status).toBe(502);
    expect(await refusalOf(response)).toContain(`stopped after ${bytes.byteLength} of ${bytes.byteLength} bytes: the link dropped`);
    expect(calls.at(-1)?.op).toBe("close");
});

test("a computer the turn does not reach, one offline, and one too old are refused before anything is asked of it", async () => {
    for (const [over, status, words] of [
        [{ reaches: false }, 403, "does not reach"],
        [{ online: false }, 409, "not connected"],
        [{ features: ["programs"] }, 409, "too old to copy files"],
    ] as const) {
        const { calls, app } = fake(over);
        for (const response of [await put(app), await get(app)]) {
            expect(response.status).toBe(status);
            expect(await refusalOf(response)).toContain(words);
        }
        expect(calls).toEqual([]);
    }
});

test("bytes that do not match the computer's hash end the stream as an error rather than as a file", async () => {
    const { calls, app } = fake({ serves: bytes, claims: "0".repeat(64) });
    const response = await get(app);
    expect(response.status).toBe(200);
    await expect(response.arrayBuffer()).rejects.toThrow("not what the computer read");
    expect(calls.at(-1)?.op).toBe("close");
});
