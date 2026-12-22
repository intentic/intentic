import { execFile } from "node:child_process";
import { join } from "node:path";
import type { ExtensionServerApi, ServerActivation } from "@intentic/extension-api";
import { daemonOf } from "./daemon.js";
import { routesOf } from "./routes.js";
import { createService } from "./service.js";
import { STATE_FILE, stateOptions } from "./state.js";
import { toolsOf } from "./tools.js";

/* THE BACKEND'S ACTIVATION (dist/server.js, run by the daemon's extension host): reads every mapped repository's open
   issues and pull requests on a schedule, serves the view's snapshot and presses under /x/<id> and the agent's `items`
   tools, and hears the CI feed for the forge's own word that something moved. */

// git without a pager or a prompt, so a read never waits on a terminal nobody is at.
const QUIET_ENV = { ...process.env, GIT_TERMINAL_PROMPT: `0`, GIT_PAGER: `cat`, LC_ALL: `C` };
const GIT_TIMEOUT_MS = 20_000;

const git = (dir: string, args: readonly string[]): Promise<string> =>
    new Promise((resolve, reject) => {
        execFile(`git`, [...args], { cwd: dir, env: QUIET_ENV, maxBuffer: 32 * 1024 * 1024, timeout: GIT_TIMEOUT_MS }, (error, stdout) => {
            if (error !== null) {
                reject(error);
                return;
            }
            resolve(stdout);
        });
    });

export const activateServer = (api: ExtensionServerApi): ServerActivation => {
    const service = createService({
        daemon: daemonOf(api.daemon),
        problems: api.problems,
        state: api.document(STATE_FILE, stateOptions),
        git,
        dirOf: (repo) => (repo === `root` ? api.workspaceRoot : join(api.workspaceRoot, repo)),
        now: Date.now,
        log: api.log,
    });
    api.routes.mount(routesOf(service, (request) => api.caller(request)));
    api.tools.serve(() => toolsOf(service, Date.now));
    const heard = api.events.onCi(service.heard);
    service.start();
    return {
        deactivate: () => {
            service.stop();
            heard.dispose();
        },
        health: service.health,
    };
};
