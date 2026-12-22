import type { PushChannel } from "@intentic/sandbox-contract/schemas/push";

// A device registers the address this daemon later posts to, from inside the owner's network. Whoever runs agents here
// could post there anyway; a guest (somebody with their assistant and nothing else) could not, so the address a guest's
// device names is held to the places a notification can be for: the push services browsers use, and the relay of the
// platform this sandbox belongs to. Names rather than a check that an address is public, which would still let a guest
// aim the daemon at any site there is.

// Chromium's (Edge's own aside), Firefox's, Edge's on Windows, and Safari's.
const PUSH_SERVICES = ["fcm.googleapis.com", "push.services.mozilla.com", "notify.windows.com", "push.apple.com"];

const isPushService = (address: string): boolean => {
    const url = URL.parse(address);
    return url?.protocol === "https:" && url.port === "" && PUSH_SERVICES.some((name) => url.hostname === name || url.hostname.endsWith(`.${name}`));
};

/** Whether a guest's device may be reached at the address it named. */
export const guestMayRegister = (channel: PushChannel, platformUrl: string): boolean => {
    if (channel.kind === "webpush") {
        return isPushService(channel.endpoint);
    }
    const platform = URL.parse(platformUrl);
    return platform !== null && URL.parse(channel.url)?.origin === platform.origin;
};
