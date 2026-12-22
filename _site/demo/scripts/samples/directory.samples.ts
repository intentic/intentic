import type { GroupSamples } from "./context.ts";

export const directorySamples: GroupSamples<`directory`> = () => ({
    listing: undefined,
    setListing: { listed: true, description: `Orders and shipping for the shop.` },
    platforms: undefined,
    addPlatform: { platform: `https://api.smoke.example` },
    removePlatform: { host: `api.smoke.example` },
    search: { q: `books` },
});
