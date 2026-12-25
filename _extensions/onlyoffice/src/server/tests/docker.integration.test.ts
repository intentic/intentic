import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBody, createDockerEngine, newPullProgress, parseInspect, pullProgressLine } from "../docker.js";

// Lines as the engine streams them for `POST /images/create`.
const line = (event: Record<string, unknown>): string => JSON.stringify(event);

describe(`pull progress`, () => {
    it(`is unknown until a layer reports a size, then a whole-image percentage weighted toward the download`, () => {
        const progress = newPullProgress();
        expect(pullProgressLine(progress, line({ status: `Pulling from onlyoffice/documentserver`, id: `9.4.0.1` }))).toBeUndefined();
        expect(pullProgressLine(progress, line({ status: `Pulling fs layer`, id: `a` }))).toBeUndefined();
        expect(pullProgressLine(progress, line({ status: `Downloading`, id: `a`, progressDetail: { current: 50, total: 100 } }))).toBe(43);
        expect(pullProgressLine(progress, line({ status: `Downloading`, id: `b`, progressDetail: { current: 0, total: 100 } }))).toBe(21);
        expect(pullProgressLine(progress, line({ status: `Download complete`, id: `a` }))).toBe(43);
        expect(pullProgressLine(progress, line({ status: `Download complete`, id: `b` }))).toBe(85);
        expect(pullProgressLine(progress, line({ status: `Extracting`, id: `a`, progressDetail: { current: 100, total: 100 } }))).toBe(100);
        expect(pullProgressLine(progress, line({ status: `Extracting`, id: `b`, progressDetail: { current: 0, total: 100 } }))).toBe(93);
        expect(pullProgressLine(progress, line({ status: `Pull complete`, id: `b` }))).toBe(100);
    });

    it(`counts a layer already on disk as downloaded`, () => {
        const progress = newPullProgress();
        expect(pullProgressLine(progress, line({ status: `Already exists`, id: `a` }))).toBe(85);
    });

    it(`throws the stream's own error line and skips a blank one`, () => {
        const progress = newPullProgress();
        expect(pullProgressLine(progress, ``)).toBeUndefined();
        expect(() => pullProgressLine(progress, line({ error: `manifest unknown` }))).toThrow(`manifest unknown`);
    });
});

// A fake engine on a unix socket that answers every request with one status and body, written in the given pieces.
const fakeEngine = async (status: number, pieces: readonly Uint8Array[]): Promise<{ socketPath: string; close: () => Promise<void> }> => {
    const dir = await mkdtemp(join(tmpdir(), `docker-`));
    const socketPath = join(dir, `engine.sock`);
    const server: Server = createServer((_req, res) => {
        res.writeHead(status, { "content-type": `application/json` });
        for (const piece of pieces) {
            res.write(piece);
        }
        res.end();
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    return {
        socketPath,
        close: async () => {
            await new Promise<void>((resolve) => server.close(() => resolve()));
            await rm(dir, { recursive: true, force: true });
        },
    };
};

describe(`pull`, () => {
    it(`reads progress lines split mid-character and CRLF-terminated, and the error line at the end rejects`, async () => {
        const bytes = new TextEncoder().encode(
            [
                line({ status: `Pulling from é`, id: `x` }),
                line({ status: `Downloading`, id: `a`, progressDetail: { current: 50, total: 100 } }),
                line({ error: `manifest unknown` }),
            ].join(`\r\n`),
        );
        const cut = bytes.indexOf(0xc3) + 1;
        const engine = await fakeEngine(200, [bytes.subarray(0, cut), bytes.subarray(cut)]);
        const seen: (number | undefined)[] = [];
        try {
            await expect(createDockerEngine(engine.socketPath).pull(`onlyoffice/documentserver:9`, (percent) => seen.push(percent))).rejects.toThrow(
                `manifest unknown`,
            );
            expect(seen).toEqual([43]);
        } finally {
            await engine.close();
        }
    });

    // The engine's reason used to be cut to whatever followed its last newline, which for a one-line JSON error is nothing.
    it(`names the engine's whole reason when it refuses the pull`, async () => {
        const engine = await fakeEngine(404, [new TextEncoder().encode(`{"message":"pull access denied"}\n`)]);
        try {
            await expect(createDockerEngine(engine.socketPath).pull(`private/image:1`, () => undefined)).rejects.toThrow(
                `pulling private/image:1: the Docker engine answered 404, pull access denied`,
            );
        } finally {
            await engine.close();
        }
    });
});

describe(`container answers`, () => {
    const stopped = { running: false, hostPort: undefined, image: `x`, env: [], labels: {}, restart: `no`, startedAt: 0, entrypoint: [] };
    it.each<[string, object, object]>([
        [
            `a running container's published loopback port and environment`,
            {
                State: { Running: true },
                Config: { Image: `x`, Env: [`JWT_SECRET=abc`, `PATH=/usr/bin`] },
                NetworkSettings: { Ports: { "80/tcp": [{ HostIp: `127.0.0.1`, HostPort: `41231` }], "443/tcp": null } },
            },
            { running: true, hostPort: 41231, env: [`JWT_SECRET=abc`, `PATH=/usr/bin`] },
        ],
        [
            `a stopped container's port from what it was created with, since its live bindings are empty`,
            {
                State: { Running: false, StartedAt: `2026-09-17T13:17:20.5Z` },
                Config: { Image: `x`, Entrypoint: [`/bin/bash`, `-c`, `exec run`] },
                NetworkSettings: { Ports: {} },
                HostConfig: { PortBindings: { "80/tcp": [{ HostIp: `127.0.0.1`, HostPort: `43657` }] }, RestartPolicy: { Name: `unless-stopped` } },
            },
            { hostPort: 43657, restart: `unless-stopped`, startedAt: Date.parse(`2026-09-17T13:17:20Z`) / 1000, entrypoint: [`/bin/bash`, `-c`, `exec run`] },
        ],
        [
            `no port for one created without, the engine's zero time as never started, and an entrypoint given as text`,
            { State: { Running: false, StartedAt: `0001-01-01T00:00:00Z` }, Config: { Image: `x`, Entrypoint: `/run.sh` }, NetworkSettings: { Ports: {} } },
            { entrypoint: [`/run.sh`] },
        ],
    ])(`reads %s`, (_what, inspected, read) => {
        expect(parseInspect(JSON.stringify(inspected))).toEqual({ ...stopped, ...read });
    });

    it(`publishes port 80 on loopback only and names the sandbox for the container`, () => {
        const body = createBody({ image: `img:1`, env: [`A=1`], hostPort: 5000, labels: { owner: `intentic.onlyoffice` } });
        expect(body).toEqual({
            Image: `img:1`,
            Env: [`A=1`],
            Labels: { owner: `intentic.onlyoffice` },
            ExposedPorts: { "80/tcp": {} },
            // Docker's own key: under any other name the engine creates the container with no published port.
            HostConfig: {
                PortBindings: { "80/tcp": [{ HostIp: `127.0.0.1`, HostPort: `5000` }] },
                ExtraHosts: [`host.docker.internal:host-gateway`],
                RestartPolicy: { Name: `unless-stopped` },
            },
        });
        // An entrypoint of its own replaces the image's, under the engine's key for it.
        expect(createBody({ image: `img:1`, env: [], hostPort: 1, labels: {}, entrypoint: [`/bin/bash`, `-c`, `true`] })).toMatchObject({
            Image: `img:1`,
            Entrypoint: [`/bin/bash`, `-c`, `true`],
        });
    });
});
