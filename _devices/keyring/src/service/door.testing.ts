import { randomBytes } from "node:crypto";
import { connect, type Socket } from "node:net";
import { keyringHarness } from "../testing.js";
import { type DoorDeps, serveDoor } from "./channel.js";
import { type Challenge, HelperCallSchema } from "./door.js";
import { answerCall, type Hands, proofFor } from "./helper.js";
import { LineSocket } from "./lines.js";
import { HelperLink } from "./remote.js";

// The service's door as a test opens it: a keyring nobody set up behind it unless told otherwise, a helper let in to an
// `unset` challenge alone, on a port of its own or on the unix socket at `path`.
export const testDoor = async (over: Partial<Pick<DoorDeps, "handler" | "link" | "proven">> & { readonly asks?: Challenge } = {}, path?: string) => {
    const token = randomBytes(32).toString("base64url");
    const link = over.link ?? new HelperLink();
    const { server, port } = await serveDoor(
        {
            handler: over.handler ?? keyringHarness([]).keyring,
            link,
            token,
            challenge: () => Promise.resolve(over.asks ?? { method: "unset" }),
            proven: over.proven ?? ((challenge, proof) => Promise.resolve(challenge.method === "unset" && proof.method === "unset")),
            log: () => undefined,
        },
        path === undefined ? undefined : { kind: "unix", path },
    );
    const sockets = new Set<Socket>();
    server.on("connection", (socket) => sockets.add(socket));
    const dial = async (as: "request" | "helper", brings = token): Promise<LineSocket> => {
        const socket = path === undefined ? connect({ host: "127.0.0.1", port: port ?? 0 }) : connect(path);
        await new Promise<void>((resolve) => socket.once("connect", resolve));
        const lines = new LineSocket(socket);
        lines.send({ door: brings, as });
        return lines;
    };
    return {
        token,
        link,
        dial,
        // A helper with these hands, proven and answering every call; `calls` is what it was asked.
        letIn: async (hands: Hands): Promise<{ readonly calls: unknown[] }> => {
            const helper = await dial("helper");
            helper.send(await proofFor(JSON.parse((await helper.next(5000)) ?? "{}"), hands));
            const verdict = await helper.next(5000);
            if (verdict !== JSON.stringify({ ok: true })) {
                throw new Error(`not let in: ${String(verdict)}`);
            }
            const calls: unknown[] = [];
            void (async () => {
                for (let call = await helper.nextOf(HelperCallSchema, 5000); call !== undefined; call = await helper.nextOf(HelperCallSchema, 5000)) {
                    calls.push(call);
                    helper.send({ id: call.id, reply: await answerCall(hands, call) });
                }
            })();
            return { calls };
        },
        close: (): void => {
            sockets.forEach((socket) => socket.destroy());
            if (server.listening) {
                server.close();
            }
        },
    };
};
