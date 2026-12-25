import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHostAgents, type HostAgents } from "@intentic/host-agents";
import { type Grant, Grants } from "../grants.js";
import { askerOf, helloOf, localServer } from "../testing.js";

// Which windows are served the agents of this computer (@intentic/host-agents), and how the editor learns it: a folder
// a window may write gets their four groups in place of the empty truths and says so in its hello; no other window has them.

const FOLDER_TOKEN = `f`.repeat(64);
const FILE_TOKEN = `d`.repeat(64);
const READ_ONLY_TOKEN = `r`.repeat(64);
const AGENT_ROUTES = [`agent.run`, `agent.attach`, `agent.reply`, `agent.stop`, `agents.transcript`, `accounts.start`];

let dir: string;
let home: string;
let agents: HostAgents;
let grants: Grants;
beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), `local-files-agents-`)));
    home = mkdtempSync(join(tmpdir(), `local-files-agents-home-`));
    writeFileSync(join(dir, `notes.txt`), `notes`);
    // No harness at all: these are about who is served, not about a turn (host-agents' own suite runs those).
    agents = createHostAgents({ home, log: () => undefined, harnesses: [] });
    grants = new Grants();
    const folder: Grant = { token: FOLDER_TOKEN, id: `w1`, root: dir, name: `project` };
    grants.add(folder);
    grants.add({ token: FILE_TOKEN, id: `w2`, root: dir, file: `notes.txt`, name: `notes.txt` });
    grants.add({ ...folder, token: READ_ONLY_TOKEN, id: `w3`, readOnly: true });
});
afterEach(() => {
    agents.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
});

describe(`the agents of this computer, beside a window's folder`, () => {
    it(`are served to a folder a window may write, which says so in its hello`, async () => {
        const ask = askerOf(localServer(grants, { agents }));
        const routes = (await helloOf(ask, FOLDER_TOKEN)).routes ?? [];
        expect(AGENT_ROUTES.filter((route) => routes.includes(route))).toEqual(AGENT_ROUTES);
        // Still a folder: the editor tells this window from a sandbox by its surface, and its agents by these routes.
        expect(await (await ask(`/agents`, { token: FOLDER_TOKEN })).json()).toEqual({ agents: [], rev: 1, held: [] });
        expect(await (await ask(`/providers`, { token: FOLDER_TOKEN })).json()).toEqual({ native: [], agents: [], endpoints: [], loops: {} });
    });

    it(`are not served to a document opened on its own or to a read-only window`, async () => {
        const ask = askerOf(localServer(grants, { agents }));
        for (const token of [FILE_TOKEN, READ_ONLY_TOKEN]) {
            const routes = (await helloOf(ask, token)).routes ?? [];
            expect(AGENT_ROUTES.filter((route) => routes.includes(route))).toEqual([]);
            const answer = await ask(`/agent`, { method: `POST`, token, headers: { "content-type": `application/json` }, body: `{"prompt":"Hello"}` });
            expect(answer.status).toBe(404);
        }
    });
});
