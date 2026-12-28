import {
    type RunnerCredential,
    RunnerCredentialRefreshSchema,
    type RunnerCredentialRequest,
    RunnerCredentialSchema,
    runnerCredentialRefreshUrl,
    runnerCredentialsUrl,
    runnerModelsUrl,
    runnerTranslatorUrl,
} from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { HarnessCredentialsResult } from "../agent/providers/harness-credentials.js";
import type { BorrowedClaude } from "../agent/providers/claude/claude-relay.js";
import { opt } from "../opt.js";
import type { MessageReceipt } from "@intentic/sandbox-contract/schemas/agent";
import type { Said, Unsaid } from "../seams/turn-starter.js";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { RunnerIdentity } from "./runner-identity.js";
import type { ParentSubagentCall } from "./fleet/parent-subagents.js";
import type { ParentFilesCall } from "./files/parent-files.js";
import type { ParentFleetCall } from "./fleet/parent-fleet.js";
import type { ParentSignIns } from "./sign-ins/parent-sign-ins.js";

// The runner's side of the credential doors: a dispatched turn asks the origin sandbox for its credential per turn over
// HTTPS, translated back into the same shape local resolution produces. A Claude account's token rotates at the parent:
// the runner's gateway sends the token last lent for it (`claude.lent`) in place of the one its turn started with, and
// once the API refuses that, asks the parent's re-mint door for the one that superseded it (`claude.remint`,
// privacy/gateway/current-credential.ts).

// On the turn's critical path: a parent too slow to answer is one to fall back from, not wait on.
const ASK_TIMEOUT_MS = 30_000;

export interface ParentCredentials {
    readonly resolve: (input: { readonly agent?: string; readonly account?: string; readonly model?: string }) => Promise<HarnessCredentialsResult>;
    // The parent's Claude accounts this runner's turns spend (agent/providers/claude/claude-relay.ts).
    readonly claude?: BorrowedClaude;
    // Every other sign-in of the parent's, which this daemon's stores and loops read in place of its own (runners/sign-ins/).
    readonly signIns?: ParentSignIns;
    // Settles a need-backed card where its need lives. No caller crosses this direction: a runner cannot name a person.
    readonly replyNeed?: (reply: AgentReply) => Promise<"settled" | "missing" | { readonly refused: string } | undefined>;
    // Hands a wake for one of the parent's conversations to the parent (runners/ownership/wake.ts); undefined keeps it here.
    readonly wake?: (said: Said) => Promise<MessageReceipt | Unsaid | undefined>;
    // Asks the parent's fleet a read, or has it do a write, one of its conversations' turns made here (runners/fleet/parent-fleet.ts).
    readonly fleet?: ParentFleetCall;
    // Has the parent run a subagents tool one of its conversations' turns called here (runners/fleet/parent-subagents.ts).
    readonly subagents?: ParentSubagentCall;
    // Asks the parent for files of its own, for one of its conversations' turns running here (runners/files/bring.routes.ts).
    readonly files?: ParentFilesCall;
}

/** The parent answered, and not with a yes: apart from one that never answered, which a caller may ask again. */
export class ParentAnswered extends Error {
    constructor(readonly status: number) {
        super(`the parent answered ${status}`);
    }
}

/** One of the parent's JSON doors, asked with this runner's own bearer; throws for any answer but a good one. */
export const askParent = async (identity: Pick<RunnerIdentity, "token">, url: string, body: object): Promise<unknown> => {
    const response = await fetch(url, {
        method: "POST",
        headers: { authorization: `Bearer ${identity.token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
    });
    if (!response.ok) {
        throw new ParentAnswered(response.status);
    }
    return await response.json();
};

export const parentCredentialSource = (identity: RunnerIdentity, logger: { warn: (data: object, message: string) => void }): ParentCredentials => {
    // The access token last lent per account: what this runner's turns on it are served with.
    const lent = new Map<string, string>();
    const remint = async (account: string, rejected: string): Promise<string | undefined> => {
        try {
            const minted = RunnerCredentialRefreshSchema.parse(
                await askParent(identity, runnerCredentialRefreshUrl(identity.parentUrl), { account, rejected }),
            ).accessToken;
            if (minted !== undefined) {
                lent.set(account, minted);
            }
            return minted;
        } catch (error) {
            logger.warn({ err: error, account }, "runner: re-minting a refused token at the parent failed");
            return undefined;
        }
    };

    return {
        claude: { lent: (account) => lent.get(account), remint },
        resolve: async (input) => {
            const body: RunnerCredentialRequest = input;
            const answer: RunnerCredential = RunnerCredentialSchema.parse(await askParent(identity, runnerCredentialsUrl(identity.parentUrl), body));
            if (!answer.ok) {
                return { ok: false, ...opt("code", answer.code), message: answer.message };
            }
            switch (answer.kind) {
                case "oauth":
                    if (answer.account !== undefined) {
                        lent.set(answer.account, answer.accessToken);
                    }
                    return { ok: true, credentials: { oauthToken: answer.accessToken, ...opt("account", answer.account) } };
                case "parent-translator":
                    // The bearer stays this runner's own token; the parent's proxy swaps in the translator's local one.
                    return {
                        ok: true,
                        credentials: {
                            endpoint: {
                                // A parent that names no provider is from before the models door.
                                baseUrl: answer.provider === undefined ? runnerTranslatorUrl(identity.parentUrl) : runnerModelsUrl(identity.parentUrl, `translator:${answer.provider}`),
                                authToken: identity.token,
                                model: answer.model,
                                ...opt("contextWindow", answer.contextWindow),
                            },
                        },
                    };
                case "endpoint": {
                    // An endpoint of the parent's owner through the parent, as every other loop here reaches it.
                    const reach =
                        answer.source === undefined
                            ? { baseUrl: answer.baseUrl, authToken: answer.authToken }
                            : { baseUrl: runnerModelsUrl(identity.parentUrl, answer.source), authToken: identity.token };
                    return { ok: true, credentials: { endpoint: { ...reach, model: answer.model, ...opt("contextWindow", answer.contextWindow) } } };
                }
            }
        },
    };
};
