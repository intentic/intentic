import { chmod, mkdir, unlink } from "node:fs/promises";
import { connect, createServer, type Socket } from "node:net";
import { dirname } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import type { Services } from "../../composition.js";
import type { ExtensionHost } from "../../capabilities/extension-inventory/installed-extensions.js";
import { extensionProcessIndex } from "../../extensions/extension-processes.js";
import { identifyPort } from "../../ports/port-identity.js";
import type { ListeningPort } from "../../ports/port-scan.js";
import { daemonListenerPorts, unambiguousListeners } from "../../ports/port-vet.js";
import { type ForwardTarget, serveForwarder } from "./forwarder.js";
import { MIRROR_SOCKET_PATH } from "./mirror-key.js";

// Where a mirror's SSH connection ends up: the socket mirror-shell.ts hands each forward to, and what that forward may
// reach. A computer paired for ports is offered the workspace's ports by GET /ports and reaches those and no others, asked
// of a scan at every connection, since a port is only as good as what listens on it now.

type MirrorServices = Pick<Services, "config" | "deviceTunnels" | "scanPorts" | "serviceProcesses" | "workspace"> & ExtensionHost;

// The listener a mirror of `target` leads to: a server of the workspace's own, as the list calls one. Never the sandbox's
// machinery (the daemon, sshd, an agent's browser, an extension's service) nor a tunnel to one of the owner's computers.
// The family the computer named where something listens on it, else the other: agents from before the list said which
// address a port is on ask for 127.0.0.1 whatever it is.
const mirroredListener = async (
    services: MirrorServices,
    reserved: ReadonlySet<number>,
    { host, port }: ForwardTarget,
): Promise<ListeningPort | undefined> => {
    if (reserved.has(port) || services.deviceTunnels.ports().has(port)) {
        return undefined;
    }
    const candidates = (await services.scanPorts()).filter((row) => row.port === port);
    const listening = candidates.length === 0 ? [] : unambiguousListeners(candidates);
    if (listening.length === 0) {
        return undefined;
    }
    const attribution = {
        workspaceRoot: services.workspace.root,
        // The processes extensions declare could not be read: a service of theirs still names itself by its session.
        extensionProcesses: await extensionProcessIndex(services).catch(() => new Map()),
        serviceSessions: new Map(
            services.serviceProcesses.list().flatMap(({ leader, key }) => (leader === undefined ? [] : [[leader, key] as const])),
        ),
    };
    const own = listening.filter((row) => identifyPort(row, attribution).kind === "workspace");
    return own.find((row) => row.host === host) ?? own[0];
};

const dialled = (host: string, port: number): Promise<Socket | undefined> =>
    new Promise((resolve) => {
        const socket = connect({ host, port, allowHalfOpen: true });
        const refused = (): void => resolve(undefined);
        socket.once("error", refused);
        socket.once("connect", () => {
            socket.off("error", refused);
            resolve(socket);
        });
    });

// The first line says which Mutagen is asking (mirror-shell.ts read it off the command); what follows is the client's.
const VERSION_LINE = /^([\d.]{1,32})\n/;

const versionOf = (socket: Socket): Promise<string | undefined> =>
    new Promise((resolve) => {
        const buf = Buffer.allocUnsafe(33);
        let length = 0;
        const settle = (version: string | undefined): void => {
            socket.off("readable", read);
            socket.off("close", closed);
            resolve(version);
        };
        const closed = (): void => settle(undefined);
        const read = (): void => {
            for (let byte = socket.read(1) as Buffer | null; byte !== null; byte = socket.read(1) as Buffer | null) {
                const value = byte[0] ?? 0;
                buf[length++] = value;
                if (value === 0x0a || length > 32) {
                    settle(VERSION_LINE.exec(buf.toString("latin1", 0, length))?.[1]);
                    return;
                }
            }
        };
        socket.on("readable", read);
        socket.once("close", closed);
    });

export const startMirrorDoor = async (
    services: MirrorServices & Pick<Services, "logger">,
    path: string = MIRROR_SOCKET_PATH,
): Promise<{ readonly close: () => Promise<void> }> => {
    const open = new Set<Socket>();
    const reserved = daemonListenerPorts(services.config);
    const dial = async (target: ForwardTarget): Promise<Socket | undefined> => {
        const listener = await mirroredListener(services, reserved, target);
        return listener === undefined ? undefined : dialled(listener.host, listener.port);
    };
    const server = createServer((socket) => {
        open.add(socket);
        socket.once("close", () => open.delete(socket));
        // Its end is what serving it reports; a socket's own error is said there and nowhere twice.
        socket.on("error", () => undefined);
        void versionOf(socket)
            .then((version) => (version === undefined ? undefined : serveForwarder(socket, version, { dial })))
            .catch((error: Error) => services.logger.info({ reason: error.message }, "a computer's port mirror ended"))
            .finally(() => socket.destroy());
    });
    let listening = false;
    try {
        await mkdir(dirname(path), { recursive: true });
        await unlink(path).catch(undefinedIfMissing);
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(path, () => {
                server.off("error", reject);
                resolve();
            });
        });
        listening = true;
        await chmod(path, 0o600);
    } catch (error) {
        services.logger.warn({ err: error, path }, "mirror door unavailable; computers paired for ports alone mirror none until the next start");
    }
    server.on("error", (error) => services.logger.warn({ err: error }, "mirror door failed"));
    return {
        close: async () => {
            for (const socket of open) {
                socket.destroy();
            }
            if (listening) {
                await new Promise<void>((resolve) => server.close(() => resolve()));
            }
        },
    };
};
