import { join } from "node:path";
import { parseArgs } from "node:util";
import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import { STATE_PLAN_FORMAT, type StatePlan } from "@intentic/sandbox-contract/schemas/state-plan";
import { authRootOf } from "./state-paths.js";
import { recordNewestRun } from "./store/newest-run.js";
import { planState } from "./store/evolution/state-convergence.js";
import { stateDocuments, stateSteps } from "./bootstrap/state-registry.js";
import { unaskedUpdate } from "./bootstrap/unasked-update.js";
import { version } from "./version.js";

// The update pre-flight: run inside the TARGET image over read-only mounts of the running sandbox's volumes
// (`node /opt/sandbox/dist/state-plan.js --workspace /work --history /history`), it prints what that image's boot step
// would convert, and which conversions would fail, before the host swaps anything. One JSON line on stdout; the host's
// readers (`ic`, _hosts/ic/src/sandbox/preflight.blood, and the hosted gate) refuse an update on `"ok": false`, and on
// this script failing to answer at all: it runs the daemon's own modules, so an image that cannot load them is broken.
// `unasked` is for the platform alone: whether it may put this image in while the sandbox sleeps.

const { values } = parseArgs({
    options: {
        workspace: { type: "string", default: WORKSPACE_ROOT },
        history: { type: "string", default: HISTORY_ROOT },
        // Where AI-provider homes live when AGENT_AUTH_DIR moved them off the workspace.
        auth: { type: "string" },
    },
});

const workspace = values.workspace;
const roots = {
    workspace,
    history: values.history,
    auth: authRootOf({ agentAuthDir: values.auth ?? "", workspaceRoot: workspace }),
};

// Learns the stamp (so a downgrade is named) without writing it: the mounts are read-only and this is not the daemon.
await recordNewestRun(workspace, version, { write: false });
// Every stored document and structural step this build knows, from the registry the daemon's own boot step converges
// with (bootstrap/state-boot.ts): the same list, not whatever this entry's imports happen to reach.
const plan = await planState({ roots, documents: stateDocuments(), steps: stateSteps(), version });

// Typed by the contract (StatePlanSchema) that ic's reader and the staged marker share; the key order is the one the
// host has always read.
const line: StatePlan = {
    plan: STATE_PLAN_FORMAT,
    version,
    engine: plan.engine,
    digest: plan.digest,
    ok: plan.failures.length === 0,
    downgrade: plan.downgrade,
    failures: [...plan.failures],
    steps: [...plan.steps],
    converts: [...plan.converts],
    unasked: await unaskedUpdate({ roots, version }),
    files: [...plan.writes.keys()].map((path) => (path.startsWith(join(workspace, "/")) ? path.slice(workspace.length + 1) : path)),
};
process.stdout.write(`${JSON.stringify(line)}\n`);
