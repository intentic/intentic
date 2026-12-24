import { createServer } from "node:http";
import { type Account, type AccountStatus, accountsFrom, describe, selectAccount } from "../google/accounts.js";
import { scopesFor } from "../google/scopes.js";
import { redirectUri } from "../services/auth.js";
import { type Args, bool, flag, required } from "./args.js";
import { printJson } from "./command.js";
import { row } from "./format.js";

// What `gw` does itself: ask every connected card what it is, and carry a person's approval from the browser to the
// card's backend, which holds the OAuth client and stores the grant (server.ts `sign_in`).

/** One call to a card's tools; its refusal is this command's failure. */
export type CardCall = (card: string, tool: string, args: Readonly<Record<string, string | number>>) => Promise<string>;

export interface LocalContext {
    readonly args: Args;
    readonly out: (line: string) => void;
    readonly env: NodeJS.ProcessEnv;
    readonly call: CardCall;
}

// SAFETY: the card's `status` tool answers exactly these fields (server.ts).
const statusOf = async (call: CardCall, account: Account): Promise<AccountStatus> => JSON.parse(await call(account.name, "status", {})) as AccountStatus;

export const listAccounts = async ({ args, out, env, call }: LocalContext): Promise<void> => {
    const accounts: AccountStatus[] = [];
    for (const account of accountsFrom(env)) {
        accounts.push(await statusOf(call, account).catch((error: Error) => ({ ...account, problem: error.message })));
    }
    if (bool(args, "json")) {
        printJson(
            { out },
            accounts.map(({ name, email, mode, access, problem }) => ({ name, email, mode, access, problem })),
        );
        return;
    }
    if (accounts.length === 0) {
        out("No Google account is connected. Add the Google Workspace card under Connections.");
        return;
    }
    for (const { name, email, mode, access, problem } of accounts) {
        out(
            row(
                name,
                email,
                mode === "domain" ? "company service account" : "personal grant",
                access === "read" ? "READ ONLY" : "read & write",
                problem === undefined ? undefined : `⚠ ${problem}`,
            ),
        );
    }
};

const CONSENT = "https://accounts.google.com/o/oauth2/v2/auth";
// Fixed so the redirect URI `login` prints is the one `exchange` assumes, registered by hand once.
const DEFAULT_PORT = 9004;
const WAIT_MS = 5 * 60 * 1000;

const consentUrl = (clientId: string, port: number, scopes: readonly string[]): string =>
    `${CONSENT}?${new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri(port),
        response_type: "code",
        scope: scopes.join(" "),
        // Without both, Google issues no refresh token on a client approved before, the entire point of this flow.
        access_type: "offline",
        prompt: "consent",
    }).toString()}`;

// Accepts either a bare code or a full redirect URL, since an owner approving in their own browser lands on a page that
// failed to connect but still carries `?code=` in the address bar.
const codeFrom = (input: string): string => {
    const value = input.trim();
    if (!value.includes("://")) {
        return value;
    }
    const code = new URL(value).searchParams.get("code");
    if (code === null) {
        throw new Error("That URL carries no ?code=: copy the whole address the browser landed on after you approved.");
    }
    return code;
};

const waitForCode = async (port: number): Promise<string | undefined> =>
    new Promise((resolve) => {
        const server = createServer((request, response) => {
            const code = new URL(request.url ?? "/", redirectUri(port)).searchParams.get("code");
            response.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
            response.end(code === null ? "No code in that request." : "Done, you can close this tab and go back to the chat.");
            if (code !== null) {
                server.close();
                resolve(code);
            }
        });
        server.on("error", () => resolve(undefined));
        server.listen(port, "127.0.0.1");
        const timer = setTimeout(() => {
            server.close();
            resolve(undefined);
        }, WAIT_MS);
        // Must not be what keeps the process alive once the code has already landed.
        timer.unref();
    });

const portOf = (args: Args): number => Number.parseInt(flag(args, "port") ?? String(DEFAULT_PORT), 10);

// The card a sign-in on the owner's own OAuth client is for, among the personal ones: `--account` names it when several
// are connected. A card with no client of its own was signed in with Connect Google, which this has nothing to add to.
const ownClientCard = async ({ args, env, call }: LocalContext): Promise<{ readonly account: Account; readonly clientId: string }> => {
    const account = selectAccount(
        accountsFrom(env).filter(({ mode }) => mode === "user"),
        flag(args, "account"),
    );
    const { clientId } = await statusOf(call, account);
    if (clientId === undefined) {
        throw new Error(
            `"${describe(account)}" has no OAuth client of its own: it signs in with the Connect Google button on its card under Connections. This command is for a card with your own client ID and secret (its Advanced section).`,
        );
    }
    return { account, clientId };
};

export const login = async (ctx: LocalContext): Promise<void> => {
    const { args, out, call } = ctx;
    const { account, clientId } = await ownClientCard(ctx);
    const port = portOf(args);
    const scopes = scopesFor((flag(args, "access") ?? account.access) === "read" ? "read" : "write");
    out("Open this and approve it:");
    out("");
    out(consentUrl(clientId, port, scopes));
    out("");
    out(`The OAuth client must be a "Desktop app" client, or a Web client with ${redirectUri(port)} as an authorized redirect URI.`);
    out("Approving in THIS sandbox's browser finishes it here. Approving in your own browser lands on a page that cannot load —");
    out(`copy that address and run: gw auth exchange --account ${account.name} --code "<the whole URL>"`);
    out("");
    const code = await waitForCode(port);
    out(code === undefined ? "Nothing arrived on the loopback: use the exchange command above with the address the browser landed on." : await call(account.name, "sign_in", { code, port }));
};

export const exchange = async (ctx: LocalContext): Promise<void> => {
    const { account } = await ownClientCard(ctx);
    ctx.out(await ctx.call(account.name, "sign_in", { code: codeFrom(required(ctx.args, "code")), port: portOf(ctx.args) }));
};
