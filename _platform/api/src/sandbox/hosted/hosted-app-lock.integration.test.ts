import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import { Client } from "pg";
import type { Config } from "../../config.js";
import { JOB_RETENTION, runExclusive } from "../../jobs-lock.js";
import { withHostedAppLock } from "./hosted-app-lock.js";

/* WHAT A LOCK'S LOST CONNECTION DOES, a hosted app's and a job's (jobs-lock.ts) alike. A `pg` client whose connection
 * drops emits `error`, and with nobody listening that ended the api process, every request in it included. A socket that
 * speaks just enough of Postgres's protocol grants the lock, then goes away while the work under it runs, as a restarted
 * or failed-over database does. */

const message = (type: string, body: Buffer = Buffer.alloc(0)): Buffer => {
    const length = Buffer.alloc(4);
    length.writeInt32BE(body.length + 4);
    return Buffer.concat([Buffer.from(type), length, body]);
};
const ready = message(`Z`, Buffer.from(`I`));
// One row, `locked` = true: a bool column (type 16, one byte wide, text format).
const locked = Buffer.concat([
    message(`1`),
    message(`2`),
    message(`T`, Buffer.concat([Buffer.from([0, 1]), Buffer.from(`locked\0`), Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 16, 0, 1, 255, 255, 255, 255, 0, 0])])),
    message(`D`, Buffer.from([0, 1, 0, 0, 0, 1, 0x74])),
    message(`C`, Buffer.from(`SELECT 1\0`)),
    ready,
]);

// The startup packet is let in; every batch after it, which the client's Sync ends, gets the lock.
const speak = (socket: Socket): void => {
    socket.on(`error`, () => undefined);
    socket.once(`data`, () => {
        socket.on(`data`, () => socket.write(locked));
        socket.write(Buffer.concat([message(`R`, Buffer.alloc(4)), ready]));
    });
};

describe(`a lock whose database connection drops while its work runs`, () => {
    const connecting = jest.spyOn(Client.prototype, `connect`);
    const sockets = new Set<Socket>();
    let server: Server;
    let config: Config;

    beforeAll(async () => {
        server = createServer((socket) => {
            sockets.add(socket);
            socket.on(`close`, () => sockets.delete(socket));
            speak(socket);
        });
        await new Promise<void>((resolve) => server.listen(0, `127.0.0.1`, resolve));
        config = { database: { url: `postgresql://app@127.0.0.1:${(server.address() as AddressInfo).port}/app` } } as Config;
    });
    afterAll(() => {
        connecting.mockRestore();
        server.close();
    });

    // Drops the lock's connection and waits until its client has noticed, which it says last by `end`. Listening for its
    // `error` here would hide that nobody else does.
    const dropped = async (): Promise<void> => {
        const client = connecting.mock.contexts.at(-1) as Client;
        const noticed = new Promise<void>((resolve) => client.once(`end`, resolve));
        expect(sockets.size).toBe(1);
        for (const socket of sockets) {
            socket.destroy();
        }
        await noticed;
    };

    it(`lets a job finish, then says its lock was lost`, async () => {
        let finished = false;
        const run = runExclusive(config, JOB_RETENTION, async () => {
            await dropped();
            finished = true;
        });
        await expect(run).rejects.toThrow(`job lock ${JOB_RETENTION} was lost while its job ran`);
        expect(finished).toBe(true);
    });

    it(`keeps what was done to a hosted app, and logs the loss`, async () => {
        const warned = jest.spyOn(console, `warn`).mockImplementation(() => undefined);
        try {
            const built = await withHostedAppLock(config, `sbx-one`, true, async () => {
                await dropped();
                return `machine`;
            });
            expect(built).toBe(`machine`);
            expect(warned).toHaveBeenCalledWith(`hosted app lock: the connection holding sbx-one was lost`, expect.any(Error));
        } finally {
            warned.mockRestore();
        }
    });
});
