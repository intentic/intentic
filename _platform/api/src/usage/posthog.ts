import { createHash, createHmac, hkdfSync } from "node:crypto";
import type { Config } from "../config.js";

/* THE PLATFORM'S OWN ANALYTICS EVENTS (2026-12-15): the daily summaries sandboxes send (sandbox-usage.routes.ts) and the
 * platform's daily counts (platform-daily.ts), captured into the PostHog project POSTHOG_KEY names, the same one the
 * browser analytics use. None of them carries a person: each is an event without a person profile
 * (`$process_person_profile: false`), under an id that names a sandbox (or the platform) and nobody, with PostHog's
 * address lookup switched off, since the address it would see is this server's. With no key configured (a self-hosted
 * platform's default) nothing is captured. */

type PosthogConfig = Pick<Config, "posthog">;

// What one property of a platform event holds: a count, a word, a switch, or a list of names.
export type PropertyValue = string | number | boolean | readonly string[];
// An event's properties, flat (`turns.runtime.codex`), as PostHog's filters and breakdowns read them.
export interface EventProperties {
    readonly [name: string]: PropertyValue;
}
// Counts nested under names, as a sandbox's summary carries them.
export interface NestedProperties {
    readonly [name: string]: PropertyValue | NestedProperties;
}

export interface PlatformEvent {
    readonly event: string;
    readonly distinctId: string;
    // The moment the event stands for, ISO: the end of the day a daily event counts.
    readonly timestamp: string;
    // PostHog keeps one event per uuid, so a day sent twice (a retry after a lost answer) counts once.
    readonly uuid: string;
    readonly properties: EventProperties;
}

export type Capture = (config: PosthogConfig, events: readonly PlatformEvent[]) => Promise<boolean>;

export const posthogConfigured = (config: PosthogConfig): boolean => config.posthog.key.trim() !== ``;

// PostHog's batch endpoint on the configured host, which may be given bare (`us.i.posthog.com`, as the web container
// takes it) or as an origin.
const batchUrl = (apiHost: string): string => {
    const host = apiHost.trim().replace(/\/+$/u, ``);
    return `${/^https?:\/\//u.test(host) ? host : `https://${host}`}/batch/`;
};

// What every event the platform captures says of itself, besides its own counts. `$ip` is named outright, as no address,
// because PostHog otherwise stores the address the batch came from, which is the platform server's: production runs on
// the team's own line, whose addresses the project's test-account filter drops, so every customer's day would be dropped
// with the team's.
const PLATFORM_PROPERTIES = { $process_person_profile: false, $geoip_disable: true, $ip: `0.0.0.0`, $lib: `intentic-platform` } as const;

/** Sends the events in one batch; answers whether PostHog took them. Nothing is sent, and false answered, without a key. */
export const capturePosthog: Capture = async (config, events) => {
    if (!posthogConfigured(config) || events.length === 0) {
        return false;
    }
    const body = {
        api_key: config.posthog.key.trim(),
        batch: events.map((event) => ({
            event: event.event,
            distinct_id: event.distinctId,
            timestamp: event.timestamp,
            uuid: event.uuid,
            properties: { ...event.properties, ...PLATFORM_PROPERTIES },
        })),
    };
    try {
        const answer = await fetch(batchUrl(config.posthog.apiHost), {
            method: `POST`,
            headers: { "content-type": `application/json` },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(15_000),
        });
        return answer.ok;
    } catch {
        // allow(silent-catch): PostHog unreachable is the answer `false`, which each caller turns into its own retry.
        return false;
    }
};

/** A UUID (v4-shaped) that is the same for the same parts: one per sandbox and day, one per platform day. */
export const stableUuid = (...parts: readonly string[]): string => {
    const hex = createHash(`sha256`).update(parts.join(`\0`)).digest(`hex`);
    const variant = ((Number.parseInt(hex.slice(16, 17), 16) & 0x3) | 0x8).toString(16);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

/** The analytics id of a sandbox: a keyed hash of its row's id, which nothing outside this platform can turn back into
    the sandbox, and which no other dataset (the admin panel, a log line) shares. Rotating BETTER_AUTH_SECRET changes it. */
export const sandboxAnalyticsId = (config: Pick<Config, "betterAuth">, sandboxId: string): string => {
    const key = Buffer.from(hkdfSync(`sha256`, config.betterAuth.secret, ``, `intentic sandbox analytics id v1`, 32));
    return `sandbox_${createHmac(`sha256`, key).update(sandboxId).digest(`hex`).slice(0, 32)}`;
};

// A group of counts rather than one value; a list is a value. (Array.isArray does not narrow a readonly list away.)
const isNested = (inner: PropertyValue | NestedProperties): inner is NestedProperties => inner instanceof Object && !Array.isArray(inner);

/** Nested counts as flat properties (`turns.runtime.codex`); a list stays one property. */
export const flatProperties = (value: NestedProperties, prefix = ``): EventProperties => {
    const flat: { [name: string]: PropertyValue } = {};
    for (const [key, inner] of Object.entries(value)) {
        const name = prefix === `` ? key : `${prefix}.${key}`;
        if (isNested(inner)) {
            Object.assign(flat, flatProperties(inner, name));
        } else {
            flat[name] = inner;
        }
    }
    return flat;
};
