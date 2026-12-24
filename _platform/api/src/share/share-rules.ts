import { ishareBlobSize } from "@intentic/sandbox-contract/crypto";
import type { Config } from "../config.js";

/* WHAT THIS PLATFORM'S CONFIG SAYS OF SHARED LINKS: the origin they are made on, and how much they may hold. The rules a
 * link is held to are every keeper's (@intentic/api-contract/share-host). */

/* The origin. */

const hostOf = (url: string): string | undefined => (URL.canParse(url) ? new URL(url).host.toLowerCase() : undefined);

// Why SHARE_ORIGIN cannot be served, or undefined when it can (or is unset, which is no shares at all).
export const shareOriginRefusal = (config: Pick<Config, "share" | "webOrigin" | "api">): string | undefined => {
    const raw = config.share.origin.trim();
    if (raw === ``) {
        return undefined;
    }
    if (!URL.canParse(raw)) {
        return `SHARE_ORIGIN is not a URL`;
    }
    const url = new URL(raw);
    const local = [`localhost`, `127.0.0.1`, `[::1]`].includes(url.hostname) || url.hostname.endsWith(`.localhost`);
    if (url.protocol !== `https:` && !(local && url.protocol === `http:`)) {
        return `SHARE_ORIGIN must serve the viewer over HTTPS except on localhost`;
    }
    if (url.username !== `` || url.password !== `` || url.pathname !== `/` || url.search !== `` || url.hash !== ``) {
        return `SHARE_ORIGIN must be an origin (https://host), with no credentials or path`;
    }
    const host = url.host.toLowerCase();
    // A viewer page on the editor's or the api's host would share their origin, and the host routing would swallow theirs.
    if (host === hostOf(config.webOrigin) || host === hostOf(config.api.url)) {
        return `SHARE_ORIGIN must be a host of its own, not the editor's or the api's`;
    }
    return undefined;
};

// The origin links are made on, or undefined where this platform keeps no shares.
export const shareOriginOf = (config: Pick<Config, "share" | "webOrigin" | "api">): string | undefined =>
    config.share.origin.trim() === `` || shareOriginRefusal(config) !== undefined ? undefined : new URL(config.share.origin.trim()).origin;

// The host the viewer is served on: the origin's, lowercased, port included when it is not the scheme's own.
export const shareHostOf = (config: Pick<Config, "share" | "webOrigin" | "api">): string | undefined => {
    const origin = shareOriginOf(config);
    return origin === undefined ? undefined : new URL(origin).host.toLowerCase();
};

/* Limits, on stored (sealed) bytes. A file's limit is on its plaintext, so a blob may carry the seal's header and tags
 * on top; a share's and an account's are on what the store holds. */

export interface ShareLimitsInForce {
    readonly blobMaxBytes: number;
    readonly fileMaxBytes: number;
    readonly shareMaxBytes: number;
    readonly accountMaxBytes: number;
}

export const shareLimitsOf = (config: Pick<Config, "share">): ShareLimitsInForce => ({
    blobMaxBytes: ishareBlobSize(config.share.fileMaxBytes),
    fileMaxBytes: config.share.fileMaxBytes,
    shareMaxBytes: config.share.maxBytes,
    accountMaxBytes: config.share.accountMaxBytes,
});
