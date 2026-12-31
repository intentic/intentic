import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import type { ExtensionServerApi, ExtensionServerContext, ServerActivation } from "@intentic/extension-api";
import { daemonOf } from "./daemon.js";
import { postHogClient } from "./posthog/client.js";
import { doorOf } from "./posthog/door.js";
import type { Workspace } from "./posthog/joins.js";
import { createPostHogReader } from "./posthog/reader.js";
import * as postHogState from "./posthog/state.js";
import { routesOf } from "./routes.js";
import { createService } from "./service.js";
import { toolsOf } from "./tools.js";
import { declarationsOf } from "./watches/declared.js";
import { createWatchReader } from "./watches/reader.js";
import * as watchState from "./watches/state.js";

/* THE BACKEND'S ACTIVATION (dist/server.js, run by the daemon's extension host): starts each reader, serves the view's
   snapshot and presses under /x/<id>, the agent's tools, and the door PostHog's alerts post to; hears the runs of its
   agents end for what they close on. */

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

export const activateServer = (api: ExtensionServerApi, context?: ExtensionServerContext): ServerActivation => {
    const daemon = daemonOf(api.daemon);
    const shared = { daemon, problems: api.problems, now: Date.now, log: api.log };
    const workspace: Workspace = {
        repos: () => daemon.repos(),
        dirOf: (repo) => (repo === `root` ? api.workspaceRoot : join(api.workspaceRoot, repo)),
        git,
        read: (path) => readFile(path, `utf8`),
    };
    const held = api.document(postHogState.STATE_FILE, postHogState.stateOptions);
    const postHog = createPostHogReader({ ...shared, state: held, workspace, clientOf: postHogClient, extensionId: context?.extensionId ?? `intentic.problems` });
    const declarations = declarationsOf(api.workspaceRoot, daemon.repos, api.log);
    const watches = createWatchReader({ ...shared, state: api.document(watchState.STATE_FILE, watchState.stateOptions), declarations });

    const service = createService({ postHog, watches, roster: daemon.roster });
    api.routes.mount(routesOf(service, (request) => api.caller(request)));
    api.tools.serve(() => toolsOf(service, Date.now));
    api.publicRoutes.serve(doorOf(async () => (await held.read()).hookToken, postHog.nudge));
    const listening = [
        api.workspace.onDidChangeRefs(declarations.moved),
        api.workspace.onDidChangeRepos(declarations.moved),
        api.events.onRunSettled((run) => {
            service.settled(run).catch((error: Error) => api.log(`could not keep what ${run.conversationId} ended on: ${errorMessage(error)}`));
        }),
    ];
    service.start();
    return {
        deactivate: () => {
            service.stop();
            for (const each of listening) {
                each.dispose();
            }
        },
        health: service.health,
    };
};
