import type { SandboxMode } from "./sandbox-mode.js";

// Legacy app links and desktop setup handoffs can preselect how a new sandbox runs.
// The public site no longer sends profiles. Its colour scheme follows the system.
//
// A profile used to seed the look and the audience into the browser, and a definition into the sandbox, which let one link
// decide every sandbox that browser would ever open. Those are now three different owners: how a sandbox runs is the
// sandbox's own setting (sandbox-mode.ts), the words follow that setting unless a person overrides them for
// themselves, and how the app looks belongs to the person and travels with their account.

/** Names the profile on an app link. */
export const PROFILE_PARAM = "profile";

/** Where the app remembers which profile brought this browser: read when it asks how a new sandbox should run. */
export const PROFILE_STORAGE_KEY = "ui-profile";

/** Legacy site cookie. The app ignores it even in browsers where it has yet to expire. */
export const PROFILE_COOKIE = "variant";

/**
 * The domain a cookie must be set on for both origins to read it, or undefined when a host-only cookie already does
 * (the same host, or hosts with no registrable domain to share: localhost, an IP).
 */
export const sharedCookieDomain = (originA: string, originB: string): string | undefined => {
    const a = new URL(originA).hostname.split(".");
    const b = new URL(originB).hostname.split(".");
    if (a.join(".") === b.join(".")) {
        return undefined;
    }
    const shared: string[] = [];
    while (a.length > 0 && b.length > 0 && a.at(-1) === b.at(-1)) {
        shared.unshift(a.pop() as string);
        b.pop();
    }
    // Two labels is the shortest registrable domain; an all-digit label means an IP, which no domain cookie covers.
    return shared.length >= 2 && shared.every((label) => !/^\d+$/u.test(label)) ? shared.join(".") : undefined;
};

/** Every profile there is, as a tuple so a schema can take it and the type below cannot drift from the list. */
export const PROFILE_IDS = ["default", "desk"] as const;

export type Profile = (typeof PROFILE_IDS)[number];

/** What a profile still says on arrival: the answer preselected where a sandbox is made, if it has one. */
export interface ProfileArrival {
    readonly mode?: SandboxMode;
}

// `default` is listed, not implied, because it is also the way back: `?profile=default` replaces a desk link's
// preselect for a reader who came back by the developer's page.
export const PROFILES: Record<Profile, ProfileArrival> = {
    default: {},
    desk: { mode: "hands-off" },
};

export const DEFAULT_PROFILE: Profile = "default";

export const isProfile = (value: unknown): value is Profile => PROFILE_IDS.includes(value as Profile);
