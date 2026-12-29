import { COMMUNITY_DISCORD_URL, PLATFORM_SITE_ORIGIN, PLATFORM_WEB_ORIGIN, type ProviderBrand } from "@intentic/constants";

// Re-exported from the shared origin table; the site is a reader, not the owner (APP_URL feeds CORS).
export const SITE_URL = PLATFORM_SITE_ORIGIN;
export const APP_URL = PLATFORM_WEB_ORIGIN;
// The platform API, for the pages that read a live figure from it in the browser.
export const API_URL = "https://api.intentic.dev";
// Relative, same-origin: the demo seeds localStorage before the app boots; cross-origin storage is partitioned.
export const DEMO_PATH = "/demo/";
export const PLAYGROUND_PATH = "/playground/";
export const PLAYGROUND_LABEL = "Try without signing in";
// The two ways in, worded once: the app is the primary path, the hosted workspace is its labelled alternative.
export const HOSTED_START_LABEL = "Start in your browser";
// Where both browser buttons go: the app's cloud entry, which signs a visitor in, then opens the cloud sandbox they have
// or offers to make one (the editor's router/hostedEntry.ts). The bare app origin carries no ask, and lost it.
export const HOSTED_START_URL = `${APP_URL}/start/hosted`;
export const ORG_NAME = "intentic";
// Fixed nouns: "agent" for the actor, "sandbox" for the machine; the host machine is "laptop, desktop or VPS".

/** A provider named in the pitch, drawn on the landing page with its own mark (paths live in @intentic/constants). */
export interface PitchProvider {
    name: string;
    logo: ProviderBrand;
}

/** What a team does with intentic and on whose plan, in parts, so the hero can draw each provider's mark in the sentence. */
export interface Pitch {
    lead: string;
    /** Joined as "A, B, C or D" between `lead` and `tail`. */
    providers: PitchProvider[];
    tail: string;
}

// WHAT INTENTIC IS, WORDED ONCE: the headline, then the pitch. The hero, the share card, the schema, the README, GitHub's
// About box and the app's sign-in all say these; the places outside this package are listed in docs/marketing/messaging.md
// ("The canonical copy") and change with them.
export const ORG_HEADLINE = "Shared AI agents.";
export const PITCH: Pitch = {
    lead: "Your team can automate routine work, organize files and build apps with your",
    providers: [
        { name: "Claude", logo: "claude" },
        { name: "Codex", logo: "codex" },
        { name: "Gemini", logo: "gemini" },
        { name: "Grok", logo: "grok" },
    ],
    tail: "plan.",
};
const pitchNames = PITCH.providers.map((provider) => provider.name);
export const ORG_PITCH = `${PITCH.lead} ${pitchNames.slice(0, -1).join(", ")} or ${pitchNames.at(-1)} ${PITCH.tail}`;
// The sign-off, under the message and never instead of it: it says what the product saves, not what it is.
export const ORG_TAGLINE = "More work. Less AI waste. Same subscriptions.";
export const ORG_DESCRIPTION = `${ORG_HEADLINE} ${ORG_PITCH} Each agent works in a sandbox, on your computer or in the cloud, in its own git worktree. It keeps running when you close the browser, and you review every change before it is merged. Free and open source.`;
export const LOGO_URL = `${SITE_URL}/assets/intentic-logo-sized.png`;
export const FOUNDER_NAME = "Artur Kurowski";

export const orgUrl = "https://github.com/intentic";
export const githubUrl = "https://github.com/intentic/intentic";
export const githubIssuesUrl = "https://github.com/intentic/intentic/issues";
export const githubReleasesUrl = "https://github.com/intentic/intentic/releases";

// Questions go here, bugs to Issues. The editor invites people to the same server (@intentic/constants).
export const discordUrl = COMMUNITY_DISCORD_URL;

// Shared by two consumers (the /about/ + landing chips, and the Person schema's `sameAs`); not in about.ts.
export const githubProfileUrl = "https://github.com/radarsu";
export const linkedinProfileUrl = "https://www.linkedin.com/in/radarsu/";
export const personalSiteUrl = "https://radarsu.com/";

// The npm scope every published package lives under (@intentic/cli, @intentic/fileq, …).
export const npmOrgUrl = "https://www.npmjs.com/org/intentic";

// Official profiles a search engine uses to resolve this domain; Discord belongs here like the GitHub org does.
export const SAME_AS: readonly string[] = [orgUrl, githubUrl, npmOrgUrl, discordUrl];

// Other things share the name: Augment Code's "Intent" works in the same category, and Intentic Technologies is a
// training company in Bengaluru. Said once, in the schema and on /about/, so a reader or a model keeps them apart.
export const ORG_DISAMBIGUATION =
    "intentic (intentic.dev) is an open-source workspace for shared AI agents. It is not related to Augment Code's Intent or to Intentic Technologies.";
export const FOUNDER_SAME_AS: readonly string[] = [githubProfileUrl, linkedinProfileUrl, personalSiteUrl];
