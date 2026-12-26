import { mkdir } from "node:fs/promises";
import { TimeoutError, withDeadline } from "@intentic/base/async";
import type { JsonValue } from "@intentic/base/json";
import { z } from "zod";
import type { AnswerWatch } from "../../usage/drift/answer-vocabulary.js";
import type { HeadroomReading, HeadroomSource } from "../../usage/headroom.js";
import { type AcpConnection, type AcpConnections, withConnection } from "../acp/acp-connection.js";
import { type CliStore, liveCliAccounts } from "./vendor-cli-store.js";
import { cliAgentId, cliBinary, cliMissing, type CliUsage, type VendorCli } from "./vendor-cli.js";

// What each account of a vendor CLI has left, asked of the CLI itself on the account's own process: the daemon never
// reads a token out of a home (vendor-cli-store.ts), and the CLI refreshes its own. A process started only for this ends
// a short grace after it answers (acp-connection.ts): 0.2 s and 95 MB for Grok Build (1.0.116).

// Past the CLI's own 15 s wait on its vendor, so a slow answer is refused in the CLI's words before it is given up on here.
const READ_TIMEOUT_MS = 20_000;
// Every read starts the CLI, a 200 MB program the kernel reads back in from disk once memory has run short: at the
// service's own 60-second freshness Grok Build was started again and again, 80 to 170 MB of disk a time (2026-12-26).
const BACKGROUND_FLOOR_MS = 5 * 60_000;
// The longest a refusal can be and still be printed beside a meter; past it, only the CLI's one-line message is.
const REASON_MAX_CHARS = 120;

// JSON-RPC's error as a refused request rejects with it. `data` is where a CLI says why; `message` names the kind.
const RefusalSchema = z.object({ message: z.string(), data: z.string().max(REASON_MAX_CHARS).optional().catch(undefined) });

const refusalOf = (name: string, error: Error): string => {
    if (error instanceof TimeoutError) {
        return `${name} did not answer in time`;
    }
    const refused = RefusalSchema.safeParse(error);
    const said = refused.success ? (refused.data.data ?? refused.data.message) : error.message;
    return said === "" || said.length > REASON_MAX_CHARS ? `${name} could not read its plan's usage` : said;
};

/** One account's allowance off its CLI's connection; a refusal is a reading that says why, never a throw. */
export const readCliUsage = async (cli: { readonly name: string; readonly usage: CliUsage }, connection: Pick<AcpConnection, "agent">, watch?: AnswerWatch): Promise<HeadroomReading> => {
    const { method, endpoint, parse, unread } = cli.usage;
    try {
        const answer = await withDeadline(() => connection.agent.request<JsonValue>(method, {}), READ_TIMEOUT_MS);
        watch?.observe(endpoint, answer);
        const usage = parse(answer);
        return usage === undefined ? { groups: [], failure: unread(answer) } : { groups: usage.groups, paidCredits: usage.paidCredits };
    } catch (error) {
        return { groups: [], failure: refusalOf(cli.name, error instanceof Error ? error : new Error(String(error))) };
    }
};

export interface CliHeadroomDeps {
    readonly cli: VendorCli;
    readonly store: CliStore;
    // Late-bound: the pool is built after the provider slices.
    readonly connections: () => AcpConnections;
    // An empty directory a process this starts stands in, so the CLI reads nothing of the workspace.
    readonly probeDir: string;
}

/** The headroom of a CLI's signed-in accounts; none for a CLI that offers no way to ask. */
export const cliHeadroom = ({ cli, store, connections, probeDir }: CliHeadroomDeps, watch: AnswerWatch): HeadroomSource => {
    const { usage, name } = cli;
    if (usage === undefined) {
        return { targets: async () => [] };
    }
    return {
        targets: async () =>
            (await liveCliAccounts(store)).map((account) => ({
                key: account.id,
                provider: cli.provider,
                whole: true,
                minAgeMs: BACKGROUND_FLOOR_MS,
                read: async () => {
                    const binary = await cliBinary(cli);
                    if (binary === undefined) {
                        return { groups: [], failure: cliMissing(cli) };
                    }
                    await mkdir(probeDir, { recursive: true });
                    return withConnection(connections().acquire(cliAgentId(cli, account.id), cli.launch(binary, store.homeOf(account.id)), probeDir), (connection) =>
                        readCliUsage({ name, usage }, connection, watch),
                    );
                },
            })),
    };
};
