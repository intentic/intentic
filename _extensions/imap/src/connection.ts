import { CATCH_UP_MAX, type ConnectorEntry, type GatewayCtx, type ListenerMessage, mailHeadersOf, receiverAt } from "@intentic/connector-runtime";
import { ImapFlow, type FetchMessageObject } from "imapflow";
import { simpleParser } from "mailparser";
import { expungeMessage, flagsMessage, htmlText, type MailMessageInput, mailMessage } from "./normalize.js";
import { type OAuthSettings, OAuthRefusedError, providerOf } from "./oauth.js";
import { readWatermark, resumePoint, watermarkPath, writeWatermark } from "./watermark.js";

// One account's ImapFlow lifecycle: connect, watch the mailbox read-only, catch up from the persisted UID watermark,
// then IDLE dispatching message/flags/expunge events. The reconcile loop owns which connections exist; this module owns
// what one connection does.

// Cap on fetched raw MIME per message; attachments come from BODYSTRUCTURE, not the source.
const SOURCE_MAX = 512 * 1024;

export interface ImapConnectorConfig extends OAuthSettings {
    readonly provider: string;
    readonly host: string;
    readonly port: string;
    readonly password: string;
    readonly authMode?: string;
    readonly mailbox?: string;
    // Moves on every `imap login`: what reopens a watcher a refused sign-in had paused.
    readonly signedInAt?: string;
}

const mailboxOf = (config: ImapConnectorConfig): string => (config.mailbox === undefined || config.mailbox === "" ? "INBOX" : config.mailbox);

const usesOAuth = (config: ImapConnectorConfig): boolean => config.authMode === "oauth2";

// Identity used to detect a config change (reopens the slot) and as the fatal-backoff key (an edit clears backoff
// instantly). A Microsoft refresh token is left out: every connection rotates it, which would reopen the slot each
// time; a new sign-in moves `signedInAt` instead. A pasted Google token does not rotate, so editing it counts.
export const configKeyOf = (config: ImapConnectorConfig): string =>
    JSON.stringify([
        config.host,
        config.port,
        config.username,
        config.password,
        config.authMode ?? "",
        config.oauthProvider ?? "",
        config.oauthTenant ?? "",
        config.oauthClientId ?? "",
        config.oauthClientSecret ?? "",
        config.accessToken ?? "",
        providerOf(config) === "microsoft" ? (config.signedInAt ?? "") : (config.oauthRefreshToken ?? ""),
        mailboxOf(config),
    ]);

const credentialPresent = (config: ImapConnectorConfig): boolean => {
    if (!usesOAuth(config)) {
        return config.password !== "";
    }
    return providerOf(config) === "token" ? Boolean(config.accessToken) : Boolean(config.oauthRefreshToken && config.oauthClientId);
};

// Accounts with enough config to attempt a connection.
export const desiredAccounts = (connectors: ReadonlyArray<ConnectorEntry<ImapConnectorConfig>>): ReadonlyArray<ConnectorEntry<ImapConnectorConfig>> =>
    connectors.filter(({ config }) => config.host !== "" && config.username !== "" && credentialPresent(config));

export type ImapAuth = { readonly user: string; readonly pass: string } | { readonly user: string; readonly accessToken: string };

// The login for one connection: the password, or an access token minted for it (SASL XOAUTH2 in imapflow).
export const imapAuth = async (config: ImapConnectorConfig, mint: (settings: OAuthSettings) => Promise<string>): Promise<ImapAuth> =>
    usesOAuth(config) ? { user: config.username, accessToken: await mint(config) } : { user: config.username, pass: config.password };

// Marks a connect failure retries can't fix (bad credential or mailbox); providers can lock an account on repeated
// failed logins.
export class FatalConnectionError extends Error {}

// Client slice one catch-up pass reads, so the pass is testable without a live ImapFlow.
export interface SyncSource {
    readonly search: (range: string) => Promise<number[] | false>;
    readonly fetch: (uid: number) => Promise<FetchMessageObject | false>;
}

export interface SyncOptions {
    readonly capabilityId: string;
    readonly payloadOf: (msg: FetchMessageObject) => Promise<ListenerMessage>;
    readonly dispatch: (payload: ListenerMessage) => Promise<void>;
    readonly save: (lastUid: number) => Promise<void>;
    readonly warn: (fields: object, msg: string) => void;
}

// Delivers everything above the watermark, oldest first, saving the mark after each successful dispatch; a failure
// mid-pass resumes from the failed message next time.
export const syncNewMail = async (source: SyncSource, mark: { lastUid: number }, opts: SyncOptions): Promise<void> => {
    const found = await source.search(`${mark.lastUid + 1}:*`);
    if (found === false) {
        return;
    }
    // `N:*` matches the highest-UID message even when N exceeds it (RFC 3501); drop already-seen uids.
    let pending = found.filter((uid) => uid > mark.lastUid).toSorted((a, b) => a - b);
    if (pending.length > CATCH_UP_MAX) {
        opts.warn({ capabilityId: opts.capabilityId, skipped: pending.length - CATCH_UP_MAX }, "imap catch-up capped to the newest messages");
        pending = pending.slice(-CATCH_UP_MAX);
    }
    for (const uid of pending) {
        const msg = await source.fetch(uid);
        if (msg === false) {
            // Expunged between search and fetch; nothing to deliver, but later uids still advance the mark.
            continue;
        }
        await opts.dispatch(await opts.payloadOf(msg));
        mark.lastUid = Math.max(mark.lastUid, msg.uid);
        await opts.save(mark.lastUid);
    }
};

export interface ImapConnection {
    readonly usable: () => boolean;
    readonly stop: () => Promise<void>;
}

// Best-effort text: mailparser's plain text, then stripped html, else undefined; a body that fails to parse must not
// fail the sync.
const textOf = async (source: Buffer | undefined): Promise<string | undefined> => {
    if (source === undefined) {
        return undefined;
    }
    try {
        const parsed = await simpleParser(source);
        if (parsed.text !== undefined && parsed.text !== "") {
            return parsed.text;
        }
        return typeof parsed.html === "string" && parsed.html !== "" ? htmlText(parsed.html) : undefined;
    } catch {
        return undefined;
    }
};

// Why a login was refused, said as what to fix on the card.
const loginRefusal = (config: ImapConnectorConfig): string =>
    usesOAuth(config)
        ? `IMAP refused the OAuth sign-in for ${config.username} at ${config.host}: the account needs IMAP enabled, and the app the IMAP.AccessAsUser.All permission (Exchange Online) or the https://mail.google.com/ scope (Gmail)`
        : `IMAP login failed for ${config.username} at ${config.host}: check the username/password (Gmail needs an app password; Exchange Online has switched passwords off, use OAuth2)`;

// A connected, logged-in client; a credential the provider refuses is fatal, since retrying it can lock the account.
const connectClient = async (
    ctx: GatewayCtx,
    capabilityId: string,
    config: ImapConnectorConfig,
    mint: (settings: OAuthSettings) => Promise<string>,
): Promise<ImapFlow> => {
    let auth: ImapAuth;
    try {
        auth = await imapAuth(config, mint);
    } catch (error) {
        if (error instanceof OAuthRefusedError) {
            throw new FatalConnectionError(`IMAP sign-in for ${config.username}: ${error.message}`);
        }
        throw error;
    }
    const port = Number(config.port) || 993;
    const client = new ImapFlow({
        host: config.host,
        port,
        // 993 implies implicit TLS; other ports start plain and upgrade via STARTTLS if offered.
        secure: port === 993,
        auth,
        logger: false,
        // Re-issues IDLE every 5 min, under RFC's 29-min cap; also surfaces a dead connection as a close event.
        maxIdleTime: 5 * 60_000,
        connectionTimeout: 30_000,
    });
    client.on("error", (error) => ctx.log.warn({ err: error, capabilityId }, "imap connection error"));
    try {
        await client.connect();
    } catch (error) {
        // SAFETY: imapflow marks a refused login with `authenticationFailed`; any other error passes through unread.
        if ((error as { authenticationFailed?: boolean }).authenticationFailed === true) {
            throw new FatalConnectionError(loginRefusal(config));
        }
        throw error;
    }
    return client;
};

// What a fetched message says of itself, as `mailMessage` reads it.
const mailOf = async (msg: FetchMessageObject): Promise<Pick<MailMessageInput, "uid" | "envelope" | "internalDate" | "bodyStructure" | "text" | "headers">> => ({
    uid: msg.uid,
    envelope: msg.envelope,
    internalDate: msg.internalDate instanceof Date ? msg.internalDate : undefined,
    bodyStructure: msg.bodyStructure,
    text: await textOf(msg.source),
    headers: msg.source === undefined ? [] : mailHeadersOf(msg.source),
});

export const openImapConnection = async (
    ctx: GatewayCtx,
    capabilityId: string,
    config: ImapConnectorConfig,
    mint: (settings: OAuthSettings) => Promise<string>,
): Promise<ImapConnection> => {
    const mailbox = mailboxOf(config);
    const client = await connectClient(ctx, capabilityId, config, mint);
    let box;
    try {
        // Read-only EXAMINE: watching must never mutate the mailbox (no \Seen from the gateway's fetches).
        box = await client.mailboxOpen(mailbox, { readOnly: true });
    } catch (error) {
        ctx.log.error({ err: error, capabilityId }, "imap mailbox open failed");
        await client.logout().catch(() => undefined);
        // SAFETY: imapflow marks a command the server refused with its status; a dropped connection has none, and is retried.
        if ((error as { responseStatus?: string }).responseStatus !== "NO") {
            throw error;
        }
        throw new FatalConnectionError(`IMAP mailbox "${mailbox}" can't be opened on ${config.host}: check the Watched mailbox field`);
    }

    const uidValidity = String(box.uidValidity);
    const path = watermarkPath(ctx.api.stateDir, capabilityId);
    let point: { lastUid: number; baselined: boolean };
    try {
        const stored = await readWatermark(path, (detail) =>
            ctx.log.warn(
                { capabilityId, path, detail },
                "imap watermark unreadable; resuming from the mailbox's current end, so mail from the downtime is not dispatched",
            ),
        );
        point = resumePoint(stored, { mailbox, uidValidity, uidNext: box.uidNext });
        if (point.baselined) {
            // New mailbox generation (add, folder change, UIDVALIDITY reset): baseline now, dispatch nothing from history.
            await writeWatermark(path, { mailbox, uidValidity, lastUid: point.lastUid });
        }
    } catch (error) {
        // No watcher gets attached to this client, so nothing else would ever log it out.
        await client.logout().catch(() => undefined);
        throw error;
    }
    const mark = { lastUid: point.lastUid };

    const dispatchNew = (): Promise<void> =>
        syncNewMail(
            {
                // imapflow 2 answers `undefined` where 1.x answered `false` (no mailbox open, message gone); both mean
                // "nothing to deliver" here.
                search: async (range) => (await client.search({ uid: range }, { uid: true })) ?? false,
                fetch: async (uid) =>
                    (await client.fetchOne(
                        uid,
                        { uid: true, envelope: true, internalDate: true, bodyStructure: true, source: { maxLength: SOURCE_MAX } },
                        { uid: true },
                    )) ?? false,
            },
            mark,
            {
                capabilityId,
                payloadOf: async (msg) => mailMessage({ capabilityId, username: config.username, mailbox, uidValidity, receiver: receiverAt(config.host), ...(await mailOf(msg)) }),
                dispatch: ctx.daemon.dispatch,
                // Persists per message; a crash mid-catch-up re-delivers at most the in-flight message.
                save: (lastUid) => writeWatermark(path, { mailbox, uidValidity, lastUid }),
                warn: ctx.log.warn,
            },
        );

    // Catch-up runs are serialized: an `exists` burst during a run queues exactly one rerun; a failed run leaves the
    // watermark for the next event or reconnect to retry.
    const sync = { running: false, queued: false };
    const runSync = (): void => {
        if (sync.running) {
            sync.queued = true;
            return;
        }
        sync.running = true;
        void (async () => {
            try {
                do {
                    sync.queued = false;
                    await dispatchNew();
                } while (sync.queued);
            } catch (error) {
                ctx.log.warn({ err: error, capabilityId }, "imap catch-up failed");
            } finally {
                sync.running = false;
            }
        })();
    };

    client.on("exists", () => runSync());
    client.on("flags", (event) => {
        void ctx.daemon
            .dispatch(
                flagsMessage({
                    capabilityId,
                    username: config.username,
                    mailbox,
                    uidValidity,
                    seq: event.seq,
                    uid: event.uid,
                    flags: [...event.flags],
                }),
            )
            .catch((error: unknown) => ctx.log.warn({ err: error, capabilityId }, "imap flags dispatch failed"));
    });
    client.on("expunge", (event) => {
        void ctx.daemon
            .dispatch(
                expungeMessage({
                    capabilityId,
                    username: config.username,
                    mailbox,
                    uidValidity,
                    seq: event.seq,
                    uid: event.uid,
                    vanished: event.vanished,
                }),
            )
            .catch((error: unknown) => ctx.log.warn({ err: error, capabilityId }, "imap expunge dispatch failed"));
    });
    // Unconditional first pass covers the resume backlog and any mail that raced in before the listeners attached.
    runSync();

    return {
        usable: () => client.usable,
        stop: async () => {
            await client.logout().catch(() => undefined);
        },
    };
};
