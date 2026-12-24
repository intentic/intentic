import { sleep } from "@intentic/base/async";
import { cardNow, outwardActions, storeRefreshToken } from "@intentic/connector-runtime";
import type { ExtensionServerApi, ExtensionServerModule, ServerActivation } from "@intentic/extension-api";
import { type Account, accountOf, assertWrite } from "./accounts.js";
import { actionFor, microsoftKind } from "./actions.js";
import type { Http } from "./auth.js";
import { Graph } from "./graph.js";
import { createSessions } from "./sessions.js";
import { createSignIns } from "./sign-in.js";
import { cardTools } from "./tools.js";

// THE BACKEND THAT HOLDS THE CARD'S SIGN-IN (2026-11-26). Every `m365` command runs here, in the extension's own
// backend, handed the card's settings (its refresh token and client secret included) with each call by the daemon's
// tool door, never anywhere the agent's shell can read them. `m365` reaches it through the turn's shell door
// (`POST /tools/<card>`, which the daemon opens only to a turn that mounted this card), sending the workspace files a
// command reads and saving what comes back (tools.ts). What it sends, books or uploads is decided by the owner's action
// rules in the daemon, and an approved one is carried out here through `api.approvals.perform` once the daemon has
// matched and spent a person's yes (actions.ts). Before, the refresh token sat in every turn's environment and `m365`
// read the rules and the approval's status from workspace files the agent writes.

export interface ServerOptions {
    // Microsoft's sign-in and Graph; the platform's fetch unless a suite stands in for both.
    readonly http?: Http;
    readonly pause?: (ms: number) => Promise<void>;
}

export const createServer =
    (options: ServerOptions = {}): ExtensionServerModule["activateServer"] =>
    (api: ExtensionServerApi): ServerActivation => {
        const http = options.http ?? fetch;
        let stopped = false;
        const store = (write: Parameters<typeof storeRefreshToken>[1]) => storeRefreshToken(api, write);
        const sessions = createSessions(store, http);
        const graphFor = (account: Account): Graph => new Graph(account, sessions.tokenFor(account), http);
        const actions = outwardActions(api, microsoftKind(graphFor));
        const signIns = createSignIns({
            store,
            current: async (id) => (await cardNow(api, id, accountOf))?.refreshToken,
            http,
            pause: async (ms) => {
                if (stopped) {
                    throw new Error("The connection's backend was reloaded while waiting for the sign-in: sign in again");
                }
                await (options.pause ?? sleep)(ms);
            },
        });
        const tools = cardTools({
            graphFor,
            actFor: (account, conversationId) => async (draft) => {
                // Read only refuses before the rules are even asked.
                assertWrite(account);
                return await actions.act(actionFor(account, draft), account, conversationId);
            },
            signIns,
        });
        api.tools.serve((served) => (served === undefined ? [] : tools(served)));
        api.approvals.perform(actions.perform);
        return {
            deactivate: () => {
                stopped = true;
                sessions.clear();
            },
        };
    };

export const activateServer = createServer();
