// The Google accounts a sandbox is connected to, read from two sides. The agent's shell only names them: the daemon
// suffixes each cli capability's env vars with the instance id (`GOOGLE_MODE_GOOGLE`, `GOOGLE_MODE_WORK_GMAIL`...), and
// since 2026-12-24 none of those holds a credential. The extension's backend and its watcher are handed the whole card.
// A half-filled card is a connection with a problem, not an absent one: the true answer ("no refresh token") is what the
// owner can act on.

import { envSuffix } from "@intentic/sandbox-contract/policy/capability-env";

export type AccessLevel = "read" | "write";

// The three ways a card authenticates: `platform` is one person's grant to the platform's own client (the card's
// Connect Google button), refreshed through the daemon since the client secret stays on the platform; `user` is one
// person's grant to a client the owner brought; `domain` is a service account imroleting one person, hence the
// address. `cardId` is how the daemon finds the card whose refresh token it trades.
export type Credential =
    | { readonly mode: "platform"; readonly cardId: string; readonly refreshToken: string }
    | { readonly mode: "user"; readonly clientId: string; readonly clientSecret: string; readonly refreshToken: string }
    | { readonly mode: "domain"; readonly clientEmail: string; readonly privateKey: string; readonly tokenUri: string };

// An account as `--account` picks it: by its card's id (from the environment, the suffix that id spells) or its address.
export interface Account {
    readonly name: string;
    readonly email: string;
    readonly access: AccessLevel;
    readonly mode: "user" | "domain";
}

export interface Connection extends Account {
    // Undefined when the card can't authenticate; `problem` says why, in the owner's terms.
    readonly credential: Credential | undefined;
    readonly problem: string | undefined;
}

// What a card's backend says of it (`gw accounts`, `gw auth login`). `clientId` only where it can sign in from here: the
// card holds an OAuth client of the owner's own, secret included.
export interface AccountStatus extends Account {
    readonly problem?: string | undefined;
    readonly clientId?: string;
}

const MODE_KEY = /^GOOGLE_MODE_(.+)$/;
const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";

type Env = Record<string, string | undefined>;

// The card's settings as the daemon hands them to the backend with each call, and to the watcher with its connections.
export interface CardConfig {
    readonly mode?: string;
    readonly email?: string;
    readonly access?: string;
    readonly clientId?: string;
    readonly clientSecret?: string;
    readonly refreshToken?: string;
    readonly serviceAccountKey?: string;
}

// The pasted service-account JSON, as far as minting a token needs it; everything else in the file (project id, key id,
// console URLs) never reaches a request.
const domainCredential = (raw: string): { credential?: Credential; problem?: string } => {
    if (raw === "") {
        return { problem: "no service account key on the card" };
    }
    let parsed: Record<string, unknown>;
    try {
        parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
        return { problem: "the service account key is not valid JSON, paste the whole downloaded file" };
    }
    const clientEmail = parsed["client_email"];
    const privateKey = parsed["private_key"];
    if (typeof clientEmail !== "string" || typeof privateKey !== "string") {
        return { problem: "the service account key has no client_email/private_key, that is not a service account JSON key" };
    }
    const tokenUri = parsed["token_uri"];
    return { credential: { mode: "domain", clientEmail, privateKey, tokenUri: typeof tokenUri === "string" ? tokenUri : DEFAULT_TOKEN_URI } };
};

const userCredential = (name: string, fields: Required<CardConfig>): { credential?: Credential; problem?: string } => {
    // No client of the owner's own: the card was signed in with its Connect Google button, on the platform's client.
    if (fields.clientId === "" && fields.clientSecret === "") {
        return fields.refreshToken === ""
            ? { problem: "the card is not signed in yet: press Connect Google on its card under Connections" }
            : { credential: { mode: "platform", cardId: name, refreshToken: fields.refreshToken } };
    }
    const missing = [
        ...(fields.clientId === "" ? ["client ID"] : []),
        ...(fields.clientSecret === "" ? ["client secret"] : []),
        ...(fields.refreshToken === "" ? ["refresh token"] : []),
    ];
    if (missing.length > 0) {
        return { problem: `the card is missing its ${missing.join(", ")}` };
    }
    return { credential: { mode: "user", clientId: fields.clientId, clientSecret: fields.clientSecret, refreshToken: fields.refreshToken } };
};

const modeOf = (mode: string): Account["mode"] => (mode === "domain" ? "domain" : "user");

// `read` only when chosen; anything else is write, the card's own default.
const accessOf = (access: string): AccessLevel => (access === "read" ? "read" : "write");

const trimmed = (config: CardConfig): Required<CardConfig> => ({
    mode: (config.mode ?? "").trim(),
    email: (config.email ?? "").trim(),
    access: (config.access ?? "").trim(),
    clientId: (config.clientId ?? "").trim(),
    clientSecret: (config.clientSecret ?? "").trim(),
    refreshToken: (config.refreshToken ?? "").trim(),
    serviceAccountKey: (config.serviceAccountKey ?? "").trim(),
});

export const connectionOf = (id: string, config: CardConfig): Connection => {
    const fields = trimmed(config);
    const mode = modeOf(fields.mode);
    const resolved = mode === "domain" ? domainCredential(fields.serviceAccountKey) : userCredential(id, fields);
    return {
        name: id,
        email: fields.email,
        access: accessOf(fields.access),
        mode,
        credential: resolved.credential,
        problem: resolved.problem ?? (fields.email === "" ? "the card has no account address" : undefined),
    };
};

const value = (env: Env, key: string, suffix: string): string => (env[`${key}_${suffix}`] ?? "").trim();

/** The accounts this shell names; whether each works is its backend's to say (`gw accounts`). */
export const accountsFrom = (env: Env): Account[] => {
    const accounts: Account[] = [];
    for (const [key, mode] of Object.entries(env)) {
        const suffix = MODE_KEY.exec(key)?.[1];
        if (suffix === undefined) {
            continue;
        }
        accounts.push({
            name: suffix.toLowerCase(),
            email: value(env, "GOOGLE_EMAIL", suffix),
            access: accessOf(value(env, "GOOGLE_ACCESS", suffix)),
            mode: modeOf((mode ?? "").trim()),
        });
    }
    return accounts.toSorted((a, b) => a.name.localeCompare(b.name));
};

const NONE_CONNECTED =
    "No Google account is connected. Add the Google Workspace card under Connections: it covers Gmail, Calendar, Drive, Docs, Sheets and Contacts.";

// Which account a command runs against. The single-account case must need no flag; the several-account case must
// never guess, since picking the first would silently send mail from the wrong card.
export const selectAccount = (accounts: readonly Account[], wanted: string | undefined): Account => {
    if (accounts.length === 0) {
        throw new Error(NONE_CONNECTED);
    }
    if (wanted !== undefined) {
        const suffix = envSuffix(wanted);
        const found = accounts.find((account) => envSuffix(account.name) === suffix || account.email.toLowerCase() === wanted.toLowerCase());
        if (found === undefined) {
            throw new Error(`No connected Google account called "${wanted}". Connected: ${accounts.map(describe).join(", ")}.`);
        }
        return found;
    }
    if (accounts.length > 1) {
        throw new Error(`Several Google accounts are connected, pass --account: ${accounts.map(describe).join(", ")}.`);
    }
    return accounts[0] as Account;
};

export const describe = ({ name, email }: Account): string => (email === "" ? name : `${name} (${email})`);

// `--as` retargets a company connection at another person in the domain; a personal grant has nobody else it could act
// as. Only an address is a person: `gw drive get … --as md` names an export format, which must reach drive rather than
// be refused as an imroletion (or, on a company connection, attempted as one, as a user called "md").
export const retargetAs = (connection: Connection, as: string | undefined): Connection => {
    if (as === undefined || !as.includes("@")) {
        return connection;
    }
    if (connection.mode !== "domain") {
        throw new Error(
            `--as only works on a company (service account) connection. "${describe(connection)}" is one person's own grant, so it can only act as ${connection.email}.`,
        );
    }
    return { ...connection, email: as };
};

// The credential, or the card's problem said out loud; every command goes through here, so a bad card fails with what
// to fix.
export const credentialOf = (connection: Connection): Credential => {
    if (connection.credential === undefined) {
        throw new Error(`The Google account "${describe(connection)}" is not usable: ${connection.problem ?? "its card is incomplete"}.`);
    }
    return connection.credential;
};
