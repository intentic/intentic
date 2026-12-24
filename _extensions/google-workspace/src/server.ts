import { mintPlatformAccess, outwardActions, storeRefreshToken } from "@intentic/connector-runtime";
import type { ExtensionServerApi, ServerActivation, ToolCard, ToolDefinition } from "@intentic/extension-api";
import { z } from "zod";
import { type Act, googleKind, HeldForApproval } from "./actions.js";
import { type AccountStatus, type Connection, connectionOf, describe, retargetAs } from "./google/accounts.js";
import { sessionPool } from "./google/session.js";
import { exchangeCode } from "./google/token.js";
import { runCommand } from "./run.js";
import { driveChunk } from "./services/drive.js";
import { redirectUri } from "./services/auth.js";
import { stagedFiles } from "./staged.js";

// THE BACKEND THAT HOLDS THE CARD'S SIGN-IN (2026-12-24). Every `gw` command runs here, in the extension's own backend,
// handed the card's settings (refresh token, client secret or service-account key included) with each call by the
// daemon's tool door, never anywhere the agent's shell can read them. `gw` reaches it through the turn's shell door
// (`POST /tools/<card>`, open only to a turn that mounted this card), sending the workspace files a command reads and
// saving what comes back. What it sends, books, uploads or shares is decided by the owner's action rules in the daemon,
// and an approved one is carried out here once the daemon has matched and spent a person's yes (actions.ts). Before, all
// of it sat in every turn's environment, where a script could send mail no rule saw.

const RunSchema = z.object({ argv: z.array(z.string()).min(1).max(256), files: z.record(z.string(), z.string()).optional() });
const StageSchema = z.object({ data: z.base64(), id: z.string().optional() });
const DownloadSchema = z.object({ file: z.string().min(1), offset: z.number().int().min(0), as: z.string().optional() });
const SignInSchema = z.object({ code: z.string().min(1), port: z.number().int().min(1).max(65_535) });

const ownClient = ({ config }: ToolCard): { readonly clientId: string; readonly clientSecret: string } | undefined => {
    const [clientId, clientSecret] = [(config["clientId"] ?? "").trim(), (config["clientSecret"] ?? "").trim()];
    return clientId === "" || clientSecret === "" || config["mode"] === "domain" ? undefined : { clientId, clientSecret };
};

// Exchanges the code a person's approval came back with, and stores the grant on the card through the daemon, never
// printing it: a long-lived credential in a transcript is exactly what this flow replaced.
const signIn = async (api: ExtensionServerApi, card: ToolCard, { code, port }: z.infer<typeof SignInSchema>): Promise<string> => {
    const connection = connectionOf(card.id, card.config);
    const client = ownClient(card);
    if (client === undefined) {
        throw new Error(`"${describe(connection)}" has no OAuth client of its own: it signs in with the Connect Google button on its card.`);
    }
    const { refreshToken, scopes } = await exchangeCode(client.clientId, client.clientSecret, code, redirectUri(port));
    await storeRefreshToken(api, {
        id: card.id,
        binding: { mode: "user", clientId: client.clientId },
        previous: (card.config["refreshToken"] ?? "").trim(),
        refreshToken,
        login: true,
    });
    return [`Signed in: "${describe(connection)}" now holds the new grant (the next gw command picks it up).`, `(granted: ${scopes})`].join("\n");
};

export const activateServer = (api: ExtensionServerApi): ServerActivation => {
    const staged = stagedFiles(api.stateDir);
    const sessionFor = sessionPool((id) => mintPlatformAccess(api, id));
    const actions = outwardActions(api, googleKind(sessionFor, staged));
    void staged.sweep().catch((error: Error) => api.log(`files left from earlier uploads were not cleared: ${error.message}`));

    const actFor =
        (conversationId: string | undefined) =>
        (card: Connection, acting: Connection): Act =>
        async <T>(draft: Parameters<Act>[0]): Promise<T> => {
            const done = await actions.act({ ...draft, card: card.name, mode: card.mode, email: card.email, as: acting.email }, card, conversationId);
            if (done.held) {
                throw new HeldForApproval(done.approvalId, done.reason, draft);
            }
            // SAFETY: the command names the shape Google documents for the request it drafted, as with `call`.
            return done.result as T;
        };

    const toolsFor = (card: ToolCard): ToolDefinition[] => {
        const connection = connectionOf(card.id, card.config);
        return [
            {
                name: "run",
                description:
                    'Run one `gw` command for this Google Workspace card with its sign-in, which never leaves the connection: `argv` is the command\'s words after `gw` (`["mail", "search", "is:unread"]`), `files` the staged id of each workspace file it reads, by the path as written. Answers its output, its exit code and the files to save. The `gw` command in the shell does all of this for you; prefer it. Sends, calendar changes, uploads and shares follow the owner\'s action rules: a held one waits in the approvals queue.',
                inputSchema: z.toJSONSchema(RunSchema),
                effect: "write",
                call: async (args, context) => {
                    const { argv, files } = RunSchema.parse(args);
                    return JSON.stringify(
                        await runCommand({ staged, sessionFor, actFor: actFor(context.conversationId) }, connection, { argv, files: new Map(Object.entries(files ?? {})) }),
                    );
                },
            },
            {
                name: "stage",
                description:
                    "Hand over one piece of a workspace file a `run` command reads, as base64: without `id` it starts a file and answers its id, with one it adds to that file. The `gw` command does this for every file a command names.",
                inputSchema: z.toJSONSchema(StageSchema),
                effect: "write",
                call: async (args) => {
                    const { data, id } = StageSchema.parse(args);
                    return await staged.append(id, Buffer.from(data, "base64"));
                },
            },
            {
                name: "download",
                description:
                    "One piece of a Drive file from `offset`, as base64 with the file's whole size: how the `gw drive get --out` command saves a file of any size.",
                inputSchema: z.toJSONSchema(DownloadSchema),
                effect: "read",
                call: async (args) => {
                    const { file, offset, as } = DownloadSchema.parse(args);
                    const { bytes, total } = await driveChunk(sessionFor(retargetAs(connection, as)), file, offset);
                    return JSON.stringify({ data: bytes.toString("base64"), total });
                },
            },
            {
                name: "status",
                description: "Which Google account this card is, what the agent may do with it, and what keeps it from working, if anything.",
                inputSchema: { type: "object", properties: {} },
                effect: "read",
                call: () => {
                    const { name, email, mode, access, problem } = connection;
                    const clientId = ownClient(card)?.clientId;
                    const status: AccountStatus = { name, email, mode, access, problem, ...(clientId === undefined ? {} : { clientId }) };
                    return JSON.stringify(status);
                },
            },
            {
                name: "sign_in",
                description:
                    "Finish a sign-in on this card's own OAuth client with the code Google answered the owner's approval with, and store the grant on the card. `gw auth login` and `gw auth exchange` do this.",
                inputSchema: z.toJSONSchema(SignInSchema),
                effect: "write",
                call: (args) => signIn(api, card, SignInSchema.parse(args)),
            },
        ];
    };

    api.tools.serve((card) => (card === undefined ? [] : toolsFor(card)));
    api.approvals.perform(actions.perform);
    return { deactivate: () => undefined };
};
