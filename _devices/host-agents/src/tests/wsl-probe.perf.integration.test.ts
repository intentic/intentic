import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { HARNESSES } from "../harnesses.js";
import { createHostAgents } from "../host-agents.js";
import type { PlaceHost } from "../place.js";
import { CALL } from "./world.js";

const HOME = `/home/ada`;

test(`providers.list probes all seven harnesses in one batch on a WSL-style host`, async () => {
    const home = await mkdtemp(join(tmpdir(), `host-agents-wsl-probe-`));
    const claude = HARNESSES.find((spec) => spec.id === `claude`);
    const claudeDir = `${HOME}/${STATE_DIR}/engines/host-agents/claude/${claude?.adapter?.version ?? ``}`;
    const claudeFiles = new Set([
        `${claudeDir}/.fetched`,
        `${claudeDir}/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js`,
    ]);
    const onPath = new Map<string, string>([
        [`codex-acp`, `/usr/local/bin/codex-acp`],
        [`grok`, `/usr/local/bin/grok`],
        [`node`, `/usr/bin/node`],
        [`npm`, `/usr/bin/npm`],
    ]);
    let shellRoundTrips = 0;
    const host: PlaceHost = {
        key: `wsl:arch`,
        platform: `linux`,
        arch: `x64`,
        home: () => Promise.resolve(HOME),
        which: (bin) => {
            shellRoundTrips += 1;
            return Promise.resolve(onPath.get(bin));
        },
        probe: (bins, files) => {
            shellRoundTrips += 1;
            return Promise.resolve({
                bins: new Map(bins.map((bin) => [bin, onPath.get(bin)])),
                files: new Map(files.map((file) => [file, claudeFiles.has(file)])),
            });
        },
        exists: (path) => {
            shellRoundTrips += 1;
            return Promise.resolve(claudeFiles.has(path));
        },
        join: (...parts) => parts.join(`/`),
        mkdirs: () => Promise.resolve(),
        write: () => Promise.resolve(),
        spawn: () => Promise.reject(new Error(`nothing is started in this place`)),
        run: () => Promise.reject(new Error(`nothing is run in this place`)),
    };
    const agents = createHostAgents({ home, log: () => undefined, harnesses: HARNESSES, hostFor: () => host });
    try {
        const folder = { root: `/home/ada/project`, place: { kind: `wsl` as const, distro: `arch`, path: `/home/ada/project` } };
        const listed = await agents.proceduresFor(folder).providers.list?.(undefined, CALL);
        expect(listed).toEqual({
            native: [`claude`, `codex`, `grok`],
            agents: [],
            endpoints: [],
            loops: { claude: [`native`], codex: [`native`], gemini: [`native`], grok: [`native`] },
        });
        const result = `native=${listed?.native.join(`,`) ?? ``} loops=${Object.keys(listed?.loops ?? {}).join(`,`)}`;
        if (process.env[`INTENTIC_PERF_PROBE`]) {
            process.stdout.write(`PERF host-agents-wsl-probe ${shellRoundTrips} ${result}\n`);
        } else {
            expect(shellRoundTrips).toBe(1);
        }
    } finally {
        agents.close();
        await rm(home, { recursive: true, force: true });
    }
});
