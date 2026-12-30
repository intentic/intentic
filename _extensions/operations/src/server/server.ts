import { errorMessage } from "@intentic/base/errors";
import type { ExtensionServerApi, ServerActivation } from "@intentic/extension-api";
import { daemonOf } from "./daemon.js";
import { declarationsOf } from "./declared.js";
import { routesOf } from "./routes.js";
import { createService } from "./service.js";
import { STATE_FILE, stateOptions } from "./state.js";
import { toolsOf } from "./tools.js";

/* THE BACKEND'S ACTIVATION (dist/server.js, run by the daemon's extension host). */

export const activateServer = (api: ExtensionServerApi): ServerActivation => {
    const daemon = daemonOf(api.daemon);
    const declarations = declarationsOf(api.workspaceRoot, daemon.repos, api.log);
    const service = createService({ daemon, problems: api.problems, state: api.document(STATE_FILE, stateOptions), declarations, now: Date.now, log: api.log });
    api.routes.mount(routesOf(service, (request) => api.caller(request)));
    api.tools.serve(() => toolsOf(service, Date.now));
    const listening = [
        api.workspace.onDidChangeRefs(declarations.moved),
        api.workspace.onDidChangeRepos(declarations.moved),
        api.events.onRunSettled((run) => {
            service.settled(run).catch((error: Error) => api.log(`could not keep the owner step ${run.conversationId} ended on: ${errorMessage(error)}`));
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
