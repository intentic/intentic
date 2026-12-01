import { topPath } from "@intentic/sandbox-contract/app-routes";

// Base web environment. environment.local.ts (dev) / environment.deployment.ts (deploy) spread this
// and set api.url. vite.runtime-config.ts bundles the right one as assets/js/env.js, loaded before the app so
// window.env exists at module-eval time (see environment.ts).
export const defaultEnv = {
    production: false,
    // Browser-facing origin of the API the SPA calls directly (no dev-server proxy).
    api: { url: `` },
    // Public Google web client id for browser-side sign-in (the sandbox-facing ID token); empty by default.
    auth: { googleClientId: `` },
    // Analytics off by default (empty key). PostHog Cloud US, addressed directly, only dev lands on this
    // default, and there is no nginx there to run the /wire proxy the deployment env points at.
    analytics: { posthogKey: ``, posthogHost: `https://us.i.posthog.com`, posthogUiHost: `https://us.posthog.com` },
    // The app's own sign-in page; every real deployment is served at its root. The demo overrides this.
    afterSignOut: topPath(`login`),
};
