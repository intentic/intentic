import type { WalletLinkState } from "@intentic/api-contract";
import type { Prisma } from "@intentic/prisma";
import { decryptSecret, encryptSecret } from "../../crypto.js";
import { type CardKit, LinkDisconnected } from "./card-rails.js";
import { type LinkAnswer, type LinkCall, linkClient, type LinkTokens, UserInfoSchema } from "./card-link.js";

/* THE OWNER'S LINK WALLET, AS THE PLATFORM HOLDS ITS SIGN-IN (2026-12-21). Link's device sign-in (card-link.ts): the
 * owner opens Link's page and approves there, the editor polls, and the tokens land here ENCRYPTED (crypto.ts), as does
 * the device code while the sign-in runs. An access token is refreshed a minute before it lapses; Link rotates refresh
 * tokens, so the new one is written at once, compare-and-set on the old, and a request that lost that race reads the
 * winner's. A refresh token Link no longer accepts is a disconnected wallet. */

const REFRESH_MARGIN_MS = 60_000;
// Link's slow_down: the interval grows by this much (RFC 8628 says five seconds).
const SLOW_DOWN_S = 5;

const accountSelect = {
    userId: true,
    linkAccessToken: true,
    linkRefreshToken: true,
    linkTokenExpiresAt: true,
    linkEmail: true,
    linkDeviceCode: true,
    linkDeviceUrl: true,
    linkUserCode: true,
    linkDeviceExpiresAt: true,
    linkDeviceInterval: true,
    linkDevicePolledAt: true,
} satisfies Prisma.WalletCardAccountSelect;
type LinkAccount = Prisma.WalletCardAccountGetPayload<{ select: typeof accountSelect }>;

const TOKENS_CLEARED = { linkAccessToken: null, linkRefreshToken: null, linkTokenExpiresAt: null } as const;
const DEVICE_CLEARED = {
    linkDeviceCode: null,
    linkDeviceUrl: null,
    linkUserCode: null,
    linkDeviceExpiresAt: null,
    linkDeviceInterval: null,
    linkDevicePolledAt: null,
} as const;

const readAccount = (kit: Pick<CardKit, "prisma">, userId: string): Promise<LinkAccount | null> =>
    kit.prisma.walletCardAccount.findUnique({ where: { userId }, select: accountSelect });

const expiryOf = (tokens: LinkTokens, now: Date): Date | null => (tokens.expiresInS === undefined ? null : new Date(now.getTime() + tokens.expiresInS * 1000));

// The sign-in as the owner's page draws it.
const linkStateOf = (account: LinkAccount | null, now: Date): WalletLinkState => {
    if (account?.linkDeviceCode != null && account.linkDeviceUrl !== null && account.linkDeviceExpiresAt !== null) {
        if (account.linkDeviceExpiresAt.getTime() > now.getTime()) {
            const state: WalletLinkState = {
                state: `pending`,
                verificationUrl: account.linkDeviceUrl,
                expiresAt: account.linkDeviceExpiresAt.toISOString(),
                intervalSeconds: account.linkDeviceInterval ?? 5,
            };
            if (account.linkUserCode !== null) {
                state.userCode = account.linkUserCode;
            }
            return state;
        }
    }
    if (account?.linkAccessToken == null) {
        return { state: `disconnected` };
    }
    const state: WalletLinkState = { state: `connected` };
    if (account.linkEmail !== null) {
        state.email = account.linkEmail;
    }
    return state;
};

export const linkStateFor = async (kit: Pick<CardKit, "prisma" | "now">, userId: string): Promise<WalletLinkState> => linkStateOf(await readAccount(kit, userId), kit.now);

// The account's email in Link, when its userinfo answers; a sign-in does not fail for want of it.
const emailOf = async (kit: CardKit, accessToken: string): Promise<string | null> => {
    try {
        const answer = await linkClient(kit.config, kit.fetch).api(accessToken, { method: `GET`, path: `/userinfo`, answer: UserInfoSchema });
        return answer.ok ? (answer.data.email ?? null) : null;
    } catch (error) {
        kit.logger.info({ err: error }, `link: userinfo could not be read`);
        return null;
    }
};

// Revokes a grant at Link, best-effort: the platform forgets it either way.
const revokeQuietly = async (kit: CardKit, account: LinkAccount): Promise<void> => {
    const stored = account.linkRefreshToken ?? account.linkAccessToken;
    if (stored === null) {
        return;
    }
    try {
        await linkClient(kit.config, kit.fetch).revoke(decryptSecret(kit.config, stored));
    } catch (error) {
        kit.logger.warn({ err: error, userId: account.userId }, `link: the sign-in could not be revoked at Link; it is forgotten here`);
    }
};

/* Starts a device sign-in: Link's page and code for the owner, the device code kept encrypted for the polls. A wallet
 * already connected stays connected until the new sign-in succeeds. */
export const startLinkSignIn = async (kit: CardKit, userId: string): Promise<WalletLinkState> => {
    const label = `Intentic (${new URL(kit.config.webOrigin).hostname})`;
    const device = await linkClient(kit.config, kit.fetch).deviceCode(label);
    const data = {
        linkDeviceCode: encryptSecret(kit.config, device.deviceCode),
        linkDeviceUrl: device.verificationUrl,
        linkUserCode: device.userCode ?? null,
        linkDeviceExpiresAt: new Date(kit.now.getTime() + device.expiresInS * 1000),
        linkDeviceInterval: device.intervalS,
        linkDevicePolledAt: null,
    };
    const account = await kit.prisma.walletCardAccount.upsert({ where: { userId }, create: { userId, ...data }, update: data, select: accountSelect });
    return linkStateOf(account, kit.now);
};

/* One poll of the device sign-in, at most once per Link's interval (a sooner poll answers pending without asking Link,
 * so a busy page never earns a slow_down). Denied and expired end the sign-in; tokens connect the wallet. */
export const pollLinkSignIn = async (kit: CardKit, userId: string): Promise<WalletLinkState> => {
    const account = await readAccount(kit, userId);
    if (account?.linkDeviceCode == null || account.linkDeviceExpiresAt === null) {
        return linkStateOf(account, kit.now);
    }
    const ended = (state: `denied` | `expired`) => async (): Promise<WalletLinkState> => {
        await kit.prisma.walletCardAccount.update({ where: { userId }, data: DEVICE_CLEARED });
        return { state };
    };
    if (account.linkDeviceExpiresAt.getTime() <= kit.now.getTime()) {
        return ended(`expired`)();
    }
    const intervalS = account.linkDeviceInterval ?? 5;
    if (account.linkDevicePolledAt !== null && account.linkDevicePolledAt.getTime() + intervalS * 1000 > kit.now.getTime()) {
        return linkStateOf(account, kit.now);
    }
    await kit.prisma.walletCardAccount.update({ where: { userId }, data: { linkDevicePolledAt: kit.now } });
    const poll = await linkClient(kit.config, kit.fetch).pollDevice(decryptSecret(kit.config, account.linkDeviceCode));
    switch (poll.kind) {
        case `pending`: {
            if (!poll.slowDown) {
                return linkStateOf(account, kit.now);
            }
            const slower = await kit.prisma.walletCardAccount.update({ where: { userId }, data: { linkDeviceInterval: intervalS + SLOW_DOWN_S }, select: accountSelect });
            return linkStateOf(slower, kit.now);
        }
        case `denied`:
            return ended(`denied`)();
        case `expired`:
            return ended(`expired`)();
        case `tokens`: {
            // The grant this replaces is revoked rather than left valid at Link with nobody holding it.
            await revokeQuietly(kit, account);
            const email = await emailOf(kit, poll.tokens.accessToken);
            const connected = await kit.prisma.walletCardAccount.update({
                where: { userId },
                data: {
                    ...DEVICE_CLEARED,
                    linkAccessToken: encryptSecret(kit.config, poll.tokens.accessToken),
                    linkRefreshToken: poll.tokens.refreshToken === undefined ? null : encryptSecret(kit.config, poll.tokens.refreshToken),
                    linkTokenExpiresAt: expiryOf(poll.tokens, kit.now),
                    linkEmail: email,
                },
                select: accountSelect,
            });
            return linkStateOf(connected, kit.now);
        }
    }
};

// Revokes the grant at Link (best-effort) and forgets it, with any sign-in in progress.
export const disconnectLink = async (kit: CardKit, userId: string): Promise<WalletLinkState> => {
    const account = await readAccount(kit, userId);
    if (account === null) {
        return { state: `disconnected` };
    }
    await revokeQuietly(kit, account);
    await kit.prisma.walletCardAccount.update({ where: { userId }, data: { ...TOKENS_CLEARED, ...DEVICE_CLEARED, linkEmail: null } });
    return { state: `disconnected` };
};

// The same, for an account going: nothing it fails on holds the erase up.
export const disconnectLinkQuietly = async (kit: CardKit, userId: string): Promise<void> => {
    await disconnectLink(kit, userId).catch((error: Error) => kit.logger.warn({ err: error, userId }, `link: the wallet could not be disconnected`));
};

/* A fresh access token: refreshed under the stored refresh token, the new pair written compare-and-set on the old
 * refresh token. Losing that race, or Link refusing a token another request already rotated, reads the winner's. */
const refreshed = async (kit: CardKit, account: LinkAccount): Promise<string> => {
    const storedRefresh = account.linkRefreshToken;
    if (storedRefresh === null) {
        await kit.prisma.walletCardAccount.updateMany({ where: { userId: account.userId, linkAccessToken: account.linkAccessToken }, data: TOKENS_CLEARED });
        throw new LinkDisconnected(`the Link sign-in lapsed: the owner connects the Link wallet again on the wallet page`);
    }
    const winner = async (): Promise<string | undefined> => {
        const now = await readAccount(kit, account.userId);
        return now?.linkAccessToken != null && now.linkRefreshToken !== storedRefresh ? decryptSecret(kit.config, now.linkAccessToken) : undefined;
    };
    const tokens = await linkClient(kit.config, kit.fetch).refresh(decryptSecret(kit.config, storedRefresh));
    if (tokens === `rejected`) {
        const other = await winner();
        if (other !== undefined) {
            return other;
        }
        await kit.prisma.walletCardAccount.updateMany({ where: { userId: account.userId, linkRefreshToken: storedRefresh }, data: TOKENS_CLEARED });
        throw new LinkDisconnected(`Link no longer accepts this wallet's sign-in: the owner connects it again on the wallet page`);
    }
    const written = await kit.prisma.walletCardAccount.updateMany({
        where: { userId: account.userId, linkRefreshToken: storedRefresh },
        data: {
            linkAccessToken: encryptSecret(kit.config, tokens.accessToken),
            // Rotation: the one sent stops working, so the new one replaces it now; a Link that sent none keeps the old.
            linkRefreshToken: tokens.refreshToken === undefined ? storedRefresh : encryptSecret(kit.config, tokens.refreshToken),
            linkTokenExpiresAt: expiryOf(tokens, kit.now),
        },
    });
    if (written.count === 0) {
        kit.logger.warn({ userId: account.userId }, `link: a refreshed sign-in lost the race to another refresh; using the one written`);
        return (await winner()) ?? tokens.accessToken;
    }
    return tokens.accessToken;
};

/* One call to Link's API as the owner: refreshed first when the access token is within a minute of lapsing, and once
 * more on a 401. LinkDisconnected when there is no sign-in or Link no longer accepts it. */
export const linkCall = async <T>(kit: CardKit, userId: string, call: LinkCall<T>): Promise<LinkAnswer<T>> => {
    const account = await readAccount(kit, userId);
    if (account?.linkAccessToken == null) {
        throw new LinkDisconnected();
    }
    const client = linkClient(kit.config, kit.fetch);
    const lapsing = account.linkTokenExpiresAt !== null && account.linkTokenExpiresAt.getTime() - REFRESH_MARGIN_MS <= kit.now.getTime();
    const token = lapsing ? await refreshed(kit, account) : decryptSecret(kit.config, account.linkAccessToken);
    const answer = await client.api(token, call);
    if (answer.ok || answer.status !== 401) {
        return answer;
    }
    const fresh = (await readAccount(kit, userId)) ?? account;
    return client.api(await refreshed(kit, fresh), call);
};
