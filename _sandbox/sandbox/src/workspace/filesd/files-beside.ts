import { type Answer, type FromNode, NETD_FILES_ENV, type Question } from "@intentic/sandbox-contract/netd-wire";
import type { Services } from "../../composition.js";
import type { FilesReport } from "../../netd/netd-link.js";
import { rebuilt } from "../../seams/rebuilt-parts.js";
import { createFilesGrants } from "./files-grants.js";

/* THE WORKSPACE'S FILES SERVED BESIDE THIS DAEMON (part 4, 2026-12-31): netd keeps filesd (_sandbox/filesd) and hands it the
file requests of whoever this daemon says may make them, so files open and save while it restarts or hangs. Off until
the part is switched on, and never with a netd that has no filesd to offer: netd then sends every request here, as it does
by itself whenever filesd is not there to take one. */

export interface FilesBeside {
    readonly answer: (question: Extract<Question, { readonly question: "files" }>) => Promise<Answer>;
    readonly heard: (report: FilesReport) => void;
    readonly stop: () => void;
}

type Beside = Pick<Services, "auth" | "mediaTickets" | "audit" | "workspace" | "boot" | "events" | "orgPolicy" | "history">;

/** Whether netd is to serve files: the part is on, and this netd said when it started this daemon that it can. */
export const filesCarried = (env: NodeJS.ProcessEnv = process.env): boolean => rebuilt("filesd") && env[NETD_FILES_ENV] === "1";

/**
 * Tells netd to serve files from its next hello on, answers what it asks about each credential, and tells it at once of
 * anything that could make an answer wrong. Who may reach what changes through this daemon alone: its audited changes, an
 * organisation's policy, an access ended (which netd hears of itself, by its member, and ends what is under way for them).
 */
export const serveFilesBeside = (
    services: Beside,
    { tell, fetchApp }: { readonly tell: (message: FromNode) => void; readonly fetchApp: (request: Request) => Response | Promise<Response> },
): FilesBeside => {
    const grants = createFilesGrants(services, fetchApp);
    const recheck = (): void => {
        grants.changed();
        tell({ kind: "filesRecheck" });
    };
    const stops = [
        services.events.subscribe("access.touched", recheck),
        services.orgPolicy.onChange(recheck),
        services.auth?.connections.onRevoke(() => grants.changed()),
        // A proof opens one door once, whichever of the two is shown it.
        services.auth?.sessionProofs.onTaken((nonce) => tell({ kind: "filesProofTaken", nonce })),
    ];
    tell({ kind: "files" });
    return {
        answer: grants.answer,
        heard: (report) => {
            if (report.kind === "filesWritten") {
                services.history.notifyUserWrite();
                return;
            }
            services.auth?.sessionProofs.takenElsewhere(report.nonce);
        },
        stop: () => {
            for (const stop of stops) {
                stop?.();
            }
        },
    };
};
