import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseJsonOr } from "@intentic/base/json";
import pino from "pino";
import { STARTING_ROLE } from "@intentic/sandbox-contract/schemas/roles";
import { DEV_VERSION } from "@intentic/sandbox-contract/state/versions";
import { capabilitiesDocument } from "../capabilities/capabilities-store.js";
import { settingsDocument } from "../settings/settings-store.js";
import { clearNewestRun, newestRunDocument } from "../store/newest-run.js";
import { convergeState, resetStateStatus, type StateRoots } from "../store/evolution/state-convergence.js";
import { firstRoleStep } from "./first-role-step.js";
import { rolesDocument } from "./roles-store.js";

// The name a whole sandbox answered to moves to a role of its own, once, on the first boot past the releases that had one.

const logger = pino({ level: "silent" });
const made: string[] = [];

const BEFORE = "1.496.0";
const REVIEWER = { id: "reviewer", label: "Reviewer", capabilities: [] };
const ACCOUNTS = [
    { id: "github", kind: "cli" },
    { id: "reddit-work", kind: "browser" },
];

const put = async (path: string, value: unknown): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(value, undefined, 2)}\n`);
};

interface Sandbox {
    readonly ran?: string;
    readonly roles?: unknown;
    readonly word?: string;
    readonly capabilities?: readonly unknown[];
}

const sandbox = async ({ ran = BEFORE, roles, word, capabilities }: Sandbox) => {
    const base = await mkdtemp(join(tmpdir(), "first-role-"));
    made.push(base);
    const roots: StateRoots = { workspace: join(base, "work"), history: join(base, "history"), auth: join(base, "auth") };
    await Promise.all(Object.values(roots).map((root) => mkdir(root, { recursive: true })));
    const inWorkspace = (path: string) => join(roots.workspace, path);
    await put(inWorkspace(newestRunDocument.path), { version: ran });
    if (roles !== undefined) {
        await put(inWorkspace(rolesDocument.path), roles);
    }
    if (word !== undefined) {
        await put(inWorkspace(settingsDocument.path), { voice: { wake: { word } } });
    }
    if (capabilities !== undefined) {
        await put(inWorkspace(capabilitiesDocument.path), capabilities);
    }
    return {
        converge: () => convergeState({ roots, version: "1.497.0", logger, mayWrite: true, documents: [], steps: [firstRoleStep] }),
        roles: async () => parseJsonOr(await readFile(inWorkspace(rolesDocument.path), "utf8").catch(() => "null"), null),
    };
};

afterEach(async () => {
    clearNewestRun();
    resetStateStatus();
    await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

test("a sandbox that never chose a name gets the new role first, with the accounts it spoke through", async () => {
    const { converge, roles } = await sandbox({ roles: [REVIEWER], word: "Leon", capabilities: ACCOUNTS });
    await converge();
    expect(await roles()).toEqual([{ ...STARTING_ROLE, capabilities: ["reddit-work"] }, REVIEWER]);
});

test("a name its owner chose is kept, as the role's own", async () => {
    const { converge, roles } = await sandbox({ roles: [REVIEWER], word: "Jarvis" });
    await converge();
    expect(await roles()).toEqual([{ ...STARTING_ROLE, label: "Jarvis", wakeWord: "Jarvis" }, REVIEWER]);
});

test("a card that already has the id keeps it", async () => {
    const mine = { id: STARTING_ROLE.id, label: "Mine", capabilities: [] };
    const { converge, roles } = await sandbox({ roles: [mine] });
    await converge();
    expect(await roles()).toEqual([{ ...STARTING_ROLE, id: `${STARTING_ROLE.id}-2` }, mine]);
});

test.each<[string, Sandbox, unknown]>([
    ["a role already has a name", { roles: [{ ...REVIEWER, wakeWord: "Max" }], word: "Jarvis" }, [{ ...REVIEWER, wakeWord: "Max" }]],
    ["the file holds something else", { roles: { torn: true } }, { torn: true }],
    ["no file was written, and the role it reads as is the one it would get", { capabilities: [ACCOUNTS[0]] }, null],
    ["the release that gives it has run already, so a role removed since stays removed", { ran: "1.497.0", roles: [REVIEWER] }, [REVIEWER]],
    ["no release ever ran it", { ran: DEV_VERSION, roles: [REVIEWER] }, [REVIEWER]],
])("nothing is written where %s", async (_name, given, kept) => {
    const { converge, roles } = await sandbox(given);
    await converge();
    expect(await roles()).toEqual(kept as never);
});
