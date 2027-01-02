import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { harnessState } from "../engines.js";
import { HARNESSES } from "../harnesses.js";
import { createHostAgents } from "../host-agents.js";
import { nativePlace, type PlaceHost } from "../place.js";
import { CALL, fakeHarness, said, watch } from "./world.js";

const HOME = `/home/ada`;

test(`providers.list, harnessState, accounts.start and default-agent turns avoid redundant harness probes`, async () => {
    const home = await mkdtemp(join(tmpdir(), `host-agents-lookup-`));
    const root = await realpath(await mkdtemp(join(tmpdir(), `host-agents-lookup-root-`)));
    let probes = 0;

    // 1. providers.list across all 7 harnesses with none on PATH and node/npm available (no bundled bun).
    const plainHost = (onPath: Readonly<Record<string, string>>, files: ReadonlySet<string> = new Set()): PlaceHost => ({
        key: `native`,
        platform: `linux`,
        arch: `x64`,
        home: () => {
            probes += 1;
            return Promise.resolve(HOME);
        },
        which: (bin) => {
            probes += 1;
            return Promise.resolve(onPath[bin]);
        },
        exists: (path) => {
            probes += 1;
            return Promise.resolve(files.has(path));
        },
        join: (...parts) => parts.join(`/`),
        mkdirs: () => Promise.resolve(),
        write: () => Promise.resolve(),
        spawn: () => Promise.reject(new Error(`nothing is started`)),
        run: () => Promise.reject(new Error(`nothing is run`)),
    });

    const listHost = plainHost({ node: `/usr/bin/node`, npm: `/usr/bin/npm` });
    const listAgents = createHostAgents({ home, log: () => undefined, harnesses: HARNESSES, hostFor: () => listHost });
    const folder = { root, place: { kind: `native` as const } };
    const listed = await listAgents.proceduresFor(folder).providers.list?.(undefined, CALL);
    listAgents.close();
    expect(listed?.native).toEqual([]);
    expect(Object.keys(listed?.loops ?? {})).toEqual([`claude`, `codex`, `gemini`]);

    // 2. harnessState on a fetched script adapter when neither node nor bun is available.
    const claude = HARNESSES.find((spec) => spec.id === `claude`);
    expect(claude?.id).toBe(`claude`);
    const claudeDir = `${HOME}/${STATE_DIR}/engines/host-agents/claude/${claude?.adapter?.version ?? ``}`;
    const missingRuntime = await harnessState(
        plainHost({}, new Set([`${claudeDir}/.fetched`, `${claudeDir}/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js`])),
        claude!,
    );
    expect(missingRuntime.state).toBe(`missing`);

    // 3 & 4. accounts.start on an already-ready harness and a default-agent turn across 7 harnesses where #0 is ready.
    const native = nativePlace();
    const realHost: PlaceHost = {
        ...native,
        bun: undefined,
        home: () => {
            probes += 1;
            return Promise.resolve(HOME);
        },
        which: (bin) => {
            probes += 1;
            return Promise.resolve(bin === `fake-harness` ? process.execPath : undefined);
        },
        exists: () => {
            probes += 1;
            return Promise.resolve(false);
        },
    };
    const harnessList = [fakeHarness(), ...HARNESSES.slice(1)];
    const agents = createHostAgents({ home, log: () => undefined, harnesses: harnessList, hostFor: () => realHost });
    try {
        const started = await agents.proceduresFor(folder).accounts.start?.({ provider: `claude` }, CALL);
        expect(started?.flow).toBe(`device`);
        const status = await agents.proceduresFor(folder).accounts.status?.({ provider: `claude`, handshake: started?.handshake ?? `` }, CALL);
        expect(status).toEqual({ status: `ok` });

        await agents.proceduresFor(folder).agent.run?.({ conversationId: `otter-k7mq`, prompt: `Hello` }, CALL);
        const watched = await watch(agents, folder, `otter-k7mq`);
        expect(said(watched.rows)).toBe(`Hi there`);

        const result = `loops=${Object.keys(listed?.loops ?? {}).join(`,`)} missing=${missingRuntime.state} status=${status?.status ?? ``} said=${said(watched.rows)}`;
        if (process.env[`INTENTIC_PERF_PROBE`]) {
            process.stdout.write(`PERF host-agents-harness-lookup ${probes} ${result}\n`);
        } else {
            expect(probes).toBeLessThanOrEqual(20);
        }
    } finally {
        agents.close();
        await rm(home, { recursive: true, force: true });
        await rm(root, { recursive: true, force: true });
    }
});
