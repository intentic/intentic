import { GOOGLE_CLIENT_ID } from "@intentic/constants";
import { defaultEnv } from "./environment.default";

// Dev only: the dev server bundles this as /assets/js/env.js on each request, with __API_URL__ from $API_URL (default
// https://localhost:6480; vite.runtime-config.ts). Must stay https, since Google FedCM One Tap fails over http and an
// https page can't call an http API (mixed content).
declare const __API_URL__: string;

window.env = {
    ...defaultEnv,
    api: { url: __API_URL__ },
    // Must reach the SPA at exactly https://localhost:47145 (authorized as this client's JS origin); 127.0.0.1:47145 is
    // a different origin to both Google and the API's CORS check, and sign-in fails silently there.
    auth: { googleClientId: GOOGLE_CLIENT_ID },
};
