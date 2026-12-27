import { randomBytes } from "node:crypto";
import type { McpServer } from "@agentclientprotocol/sdk/unstable";
import { errorMessage } from "@intentic/base/errors";
import { json } from "@intentic/contract-serve";
import { createMcpServer, type McpTool } from "@intentic/sandbox-contract/peer-mcp-server";
import type { HostState } from "../state.js";
import { followedRun } from "../turns.js";
import { listed } from "./activity.js";
import { type AppBrowser, appBrowser, type AskApp } from "./app.js";
import { type AskingTurn, askedIn, Consent, Refused } from "./consent.js";
import { BROWSER_SERVER, BROWSER_TOOLS, type Desk, failureWords } from "./tools.js";

// THE DOOR A HARNESS COMES IN BY: an MCP server on the loopback port this process already serves, named to each
// conversation's session with a bearer of its own, which is how a call says whose it is. Every loopback port is reachable
// by any page the person has open, so a request that carries an Origin is a page's and is turned away, as is one without
// a bearer minted here.

const VERSION = `1.0.0`;

export interface BrowserOptions {
    readonly ask: AskApp;
    // Where this process answers `BrowserForAgents.answer`; nothing until it listens.
    readonly url: () => string | undefined;
    // The origins of the sandboxes it is paired with (sandbox-links.ts), which no agent may work on.
    readonly sandboxes?: (() => readonly string[]) | undefined;
}

export interface BrowserForAgents {
    // How a conversation's session is told of the browser, where there is one to reach.
    readonly serverFor: (conversationId: string, provider: string) => McpServer | undefined;
    readonly answer: (request: Request) => Promise<Response>;
}

// How long one call may wait on the person, inside what the harness gives a tool before it gives up on it: Codex a
// minute, the others at least five.
const patienceOf = (provider: string): number => (provider === `codex` ? 50_000 : 280_000);

// A conversation's desk, and what its harness is called now, which the list of what agents did here says it by.
interface LocalDesk extends Desk {
    readonly by: () => string;
}

// One conversation at the door: what it was let do, and what it works with.
interface Visitor {
    readonly bearer: string;
    readonly desk: LocalDesk;
    // The harness it runs on now.
    provider: string;
}

// Every tool, each call of it told to the app as it ends.
const toldTools = (browser: AppBrowser, log: (line: string) => void): readonly McpTool<LocalDesk>[] =>
    BROWSER_TOOLS.map((entry) =>
        listed<LocalDesk>(entry, (desk, act) => {
            void browser.did({ ...act, by: desk.by() }).catch((error: Error) => log(`browser: a call was not listed: ${errorMessage(error)}`));
        }),
    );

export const browserForAgents = (state: HostState, options: BrowserOptions): BrowserForAgents => {
    const browser = appBrowser(options.ask);
    const byBearer = new Map<string, Visitor>();
    const byConversation = new Map<string, Visitor>();

    // A call belongs to the turn running in its conversation now: that is where the person is asked, and whose folder it is.
    const deskOf = (conversationId: string, provider: () => string): LocalDesk => {
        const live = () => {
            const turn = state.live.get(conversationId);
            const record = state.records.get(conversationId);
            if (turn === undefined || record === undefined) {
                throw new Refused(`No turn is running in this conversation.`);
            }
            return { turn, folder: record.folder };
        };
        const asking = (): AskingTurn => {
            const { turn, folder } = live();
            return {
                run: followedRun(state, conversationId, turn),
                stop: () => {
                    turn.stopping = true;
                    turn.stop.abort();
                    state.broadcast(folder);
                },
            };
        };
        return {
            browser,
            consent: askedIn(new Consent(browser, () => patienceOf(provider())), asking),
            sandboxes: options.sandboxes ?? (() => []),
            get folder() {
                return live().folder;
            },
            mine: new Set(),
            tab: undefined,
            by: () => state.harnesses.find(({ id }) => id === provider())?.label ?? provider(),
        };
    };

    const respond = createMcpServer<LocalDesk>({
        serverInfo: () => ({ name: BROWSER_SERVER, version: VERSION }),
        tools: toldTools(browser, (line) => state.log(line)),
        noSuchTool: (name) => `The Intentic app's browser has no tool "${name}".`,
        refused: (error) => error instanceof Refused,
        errorMessage: failureWords,
        audit: ({ tool, ok }) => state.log(`browser: ${tool} ${ok ? `done` : `not done`}`),
    });

    const visitorOf = (conversationId: string, provider: string): Visitor => {
        const known = byConversation.get(conversationId);
        if (known !== undefined) {
            known.provider = provider;
            return known;
        }
        const visitor: Visitor = {
            bearer: randomBytes(32).toString(`base64url`),
            desk: deskOf(conversationId, () => visitor.provider),
            provider,
        };
        byConversation.set(conversationId, visitor);
        byBearer.set(visitor.bearer, visitor);
        return visitor;
    };

    return {
        serverFor: (conversationId, provider) => {
            const url = options.url();
            return url === undefined
                ? undefined
                : {
                      type: `http`,
                      name: BROWSER_SERVER,
                      url,
                      headers: [{ name: `Authorization`, value: `Bearer ${visitorOf(conversationId, provider).bearer}` }],
                  };
        },
        answer: async (request) => {
            if (request.headers.has(`origin`)) {
                return json({ error: `not for a page` }, 403);
            }
            const visitor = byBearer.get(/^Bearer\s+(\S+)$/i.exec(request.headers.get(`authorization`) ?? ``)?.[1] ?? ``);
            if (visitor === undefined) {
                return json({ error: `not an agent of this computer` }, 401);
            }
            // No stream of the server's own, and no session to end: each request is answered by itself.
            if (request.method !== `POST`) {
                return new Response(null, { status: 405, headers: { allow: `POST` } });
            }
            let message: unknown;
            try {
                message = await request.json();
            } catch {
                return json({ jsonrpc: `2.0`, id: null, error: { code: -32_700, message: `parse error` } }, 400);
            }
            const answer = await respond(message, visitor.desk);
            return answer === undefined ? new Response(null, { status: 202 }) : json(answer);
        },
    };
};
