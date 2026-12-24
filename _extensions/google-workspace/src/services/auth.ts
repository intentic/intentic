import type { Command, CommandGroup, CommandHelp } from "../cli/command.js";
import { row } from "../cli/format.js";
import { describe } from "../google/accounts.js";
import { call } from "../google/request.js";

// Who a command acts as. Signing a card in and listing the accounts are `gw`'s own to do (cli/local.ts), since the one
// waits on a loopback port beside the browser and the other asks every card; here is what the backend answers.

export const redirectUri = (port: number): string => `http://127.0.0.1:${port}`;

const token: Command = {
    name: "token",
    summary: "Mint an access token, for checking a connection works, not for storing",
    usage: "gw auth token [--account name]",
    run: async (ctx) => {
        const value = await ctx.session.token();
        // tokeninfo is a convenience; a token that works but refuses introspection must still report its account.
        const info: { scope?: string; expires_in?: number } = await call<{ scope?: string; expires_in?: number }>(ctx.session, {
            url: "https://www.googleapis.com/oauth2/v3/tokeninfo",
            query: { access_token: value },
        }).catch(() => ({}));
        ctx.out(row(describe(ctx.connection), `expires in ${info.expires_in ?? "?"}s`));
        ctx.out(info.scope ?? "(scopes unknown)");
    },
};

export const accountsHelp: CommandHelp = {
    name: "accounts",
    summary: "The Google accounts this agent can act as",
    usage: "gw accounts",
};

export const whoamiCommand: Command = {
    name: "whoami",
    summary: "Which account a command would use, and whether it works",
    usage: "gw whoami [--account name]",
    run: async (ctx) => {
        const profile = await call<{ emailAddress?: string; messagesTotal?: number }>(ctx.session, {
            url: "https://gmail.googleapis.com/gmail/v1/users/me/profile",
        });
        ctx.out(
            row(
                ctx.connection.name,
                profile.emailAddress ?? ctx.connection.email,
                ctx.connection.mode === "domain" ? "company service account" : "personal grant",
                ctx.connection.access === "read" ? "READ ONLY" : "read & write",
                `${profile.messagesTotal ?? "?"} messages in the mailbox`,
            ),
        );
    },
};

export const authGroup: CommandGroup = {
    name: "auth",
    summary: "Connect an account, or check the one connected",
    commands: [token],
    local: [
        {
            name: "login",
            summary: "Sign a card with your own OAuth client in to Google, storing the grant on the card",
            usage: "gw auth login [--account name] [--access read] [--port 9004]",
        },
        {
            name: "exchange",
            summary: "Finish a login approved in another browser, storing the grant on the card",
            usage: 'gw auth exchange [--account name] --code "<code or the whole redirect URL>" [--port 9004]',
        },
    ],
};
