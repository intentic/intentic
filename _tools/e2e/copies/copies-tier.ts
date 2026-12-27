import { join } from "node:path";
import { REPO } from "../signin/tier.js";

export const RESULTS_DIR = join(import.meta.dirname, `..`, `.cache`, `copies-results`);
export const SANDBOX_PACKAGE = join(REPO, `_sandbox/sandbox`);

// Set by the global setup; read by the spec.
const ENV_DAEMONS = `COPIES_E2E_DAEMONS`;

export interface StandingDaemon {
    readonly url: string;
    readonly workspace: string;
    readonly connectToken: string;
}

export interface TwoDaemons {
    readonly from: StandingDaemon;
    readonly to: StandingDaemon;
}

export const announceDaemons = (daemons: TwoDaemons): void => {
    process.env[ENV_DAEMONS] = JSON.stringify(daemons);
};

export const twoDaemons = (): TwoDaemons => {
    const said = process.env[ENV_DAEMONS];
    if (said === undefined) {
        throw new Error(`the daemons are not up: run this through copies.playwright.config.ts, whose global setup boots them`);
    }
    // SAFETY: what announceDaemons wrote in this run's own environment.
    return JSON.parse(said) as TwoDaemons;
};
