import { daemonListenerPorts, seenOf, vetEndpoint } from "../ports/port-vet.js";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer as createHttpServer, type RequestListener, Server as HttpServer } from "node:http";
import { createAdaptorServer, getRequestListener, type WebSocketServerLike } from "@hono/node-server";
import { shareHostApp } from "@intentic/api-contract/share-host";
import {
    type Answer,
    type FromNode,
    type ListenConfig,
    type PreviewGuard,
    NETD_SOCKET_ENV,
    NODE_GENERATION_ENV,
    NODE_SOCKET_ENV,
} from "@intentic/sandbox-contract/netd-wire";
import { tunnelBulkRoutes } from "@intentic/sandbox-contract/protocol/tunnel-bulk";
import { linksSlotFromToken, publicSlotFromToken, sandboxIdFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import { Hono } from "hono";
import type { Logger } from "pino";
import { createApp } from "../app.js";
import { connectNetd, type NetdAsks, type NetdLink, type RunnerUplinksReport, type TunnelReport } from "../netd/netd-link.js";
import { netdUplinks } from "../hosts/remote/netd-uplinks.js";
import { parentUplink } from "../runners/uplink/parent-uplink.js";
import { enrolledRunnersAt, enrollmentChangesAt, runnerUplinks } from "../runners/uplink/runner-uplinks.js";
import { runnerViewTickets } from "../runners/uplink/runner-view-tickets.js";
import { tellRunnersRevoked } from "../runners/live/runner-revoke.js";
import { netdCheckoutFeed, useCheckoutFeed } from "../git/feed/checkout-feed.js";
import { answerPreview, isHandedBackPreview, PREVIEW_PROBE_PATH, type PreviewDeps, previewRoute } from "../panels/preview-routes.js";
import { bootReport } from "../system/boot/boot-areas.js";
import { type ReachPosture, reachPosture, tunnelUrl } from "../system/listeners/reach-posture.js";
import { type LocalCertificate, readLocalCertificate, startLocalCertificateRenewal } from "../system/tls/local-cert.js";
import { publicRoot } from "../public/public-files.js";
import { createPublicHandler, type PublicHandler } from "../public/public-serve.js";
import { compressResponses } from "../http/compress-responses.js";
import { movedPages } from "../share-links/share-old-pages.js";
import { PeerDeflateServer } from "../http/peer-deflate.js";
import { configureCastd, dropCastdViewers } from "../browser/media/castd.js";
import { castRecordingsDir } from "../browser/media/recordings.js";
import { withMediaRelay } from "../browser/media/media-relay.js";
import type { PushSender } from "../push/push.js";
import { claimHolder, type ContainerRole } from "../system/boot/container-owner.js";
import type { ProfileTraits } from "../system/boot/profile.js";
import { sameProcess } from "@intentic/base/proc-stat";
import { createTerminalCapture } from "../secrets/device/terminal-capture.js";
import { heldTerminal, type TerminalAnswer, planTerminal, type TerminalPlanDeps } from "../terminal/terminal-plan.js";
import { placePeopleShells } from "../agent/run/placement/jail-placement.js";
import { buildId } from "../version.js";
import { LINK_LOST_EXIT } from "../system/boot/restarts/daemon-stop.js";
import { visitWorkspaceApp } from "../scaffold/app-rest.js";
import { allowedOriginsOf } from "../auth/browser-origins.js";
import type { BootPhase } from "./boot-phase.js";
import { OPERATORS } from "../push/push-audience.js";
import { readSecond } from "../system/standby/second.js";
import { type FilesBeside, filesCarried, serveFilesBeside } from "../workspace/filesd/files-beside.js";
import { hostWords, standbyNotice } from "../system/standby/standby.js";
import { noteOwnLink } from "../system/listeners/own-link.js";

// The daemon behind intentic-netd (_sandbox/netd): HTTP on a Unix socket only netd dials, and every port, the
// loopback certificate and the ingress tunnel handed to netd over its control socket. Node decides; netd
// binds.

// The one push notification for another copy of this sandbox holding its tunnel: raised once, replaced when this copy
// holds the tunnel again.
const ELSEWHERE_TAG = "tunnel-elsewhere";

// The start of the daemon netd says this is, or none from a netd that predates generations.
export const generationOf = (env: NodeJS.ProcessEnv): number | undefined => {
    const generation = Number(env[NODE_GENERATION_ENV]);
    return Number.isSafeInteger(generation) && generation > 0 ? generation : undefined;
};

interface NetdDoorClaim {
    readonly role: ContainerRole;
    readonly traits: Pick<ProfileTraits, "convergeHome">;
    readonly controlPath: string;
    // The control socket the live daemon owning this container dials: undefined when none lives, null when one does and
    // its socket cannot be read.
    readonly ownerControlPath: () => string | null | undefined;
}

// Why this daemon must not take netd's sockets, or undefined when they are its own. They belong to the daemon that
// owns the container: a guest (a second daemon, a run from an agent's session) that went on would remove the owner's
// HTTP socket and listen in its place, and dial the control socket the owner holds (2026-10-05). A local daemon's role
// is pinned and its netd its own. A guest still serves under a netd of its own, one whose control socket the owner
// does not dial, and where no live daemon owns the container (one that could not claim it) there is nobody to protect.
export const netdDoorRefusal = ({ role, traits, controlPath, ownerControlPath }: NetdDoorClaim): string | undefined => {
    if (role.container || !traits.convergeHome) {
        return undefined;
    }
    const owners = ownerControlPath();
    if (owners === undefined || (owners !== null && owners !== controlPath)) {
        return undefined;
    }
    return `this daemon is a guest in a container another live daemon owns, and ${controlPath} is that daemon's netd: it does not take netd's sockets`;
};

// The control socket the live daemon holding this container's claim was started with, read from its environment.
const ownerControlPath = (): string | null | undefined => {
    const owner = claimHolder();
    if (owner === undefined || owner.pid === process.pid || !sameProcess(owner)) {
        return undefined;
    }
    try {
        const prefix = `${NETD_SOCKET_ENV}=`;
        // allow(daemon-sync-io): /proc comes from kernel memory, and this is asked once, before the daemon serves
        const entry = readFileSync(`/proc/${owner.pid}/environ`, "utf8")
            .split("\0")
            .find((variable) => variable.startsWith(prefix));
        return entry === undefined ? null : entry.slice(prefix.length);
    } catch {
        // an owner whose environment cannot be read (gone meanwhile, or another user's) reads as one that
        // named no socket, which keeps this daemon off the owner's netd rather than guessing it free
        return null;
    }
};

// A machine as a notification names it.
const machineNamed = (host: string): string => (host === "" ? "Another machine" : host);

const elsewhereNotice = (host: string) => ({
    title: "Another copy of this sandbox is running",
    body: `${machineNamed(host)} runs this sandbox too, and holds its address. Stop one of the two to keep working in this one.`,
    tag: ELSEWHERE_TAG,
    requireInteraction: true,
});

const standbyPush = (host: string) => ({
    title: "This copy of the sandbox is on standby",
    body: `${standbyNotice({ host, manager: "other", since: "" })}. To run it here instead: ic sandbox claim on this machine.`,
    tag: ELSEWHERE_TAG,
    requireInteraction: true,
});

const heldAgainNotice = () => ({
    title: "This sandbox is reachable again",
    body: "The other copy stopped, and this one holds its address again.",
    tag: ELSEWHERE_TAG,
    silent: true,
});

// What the daemon makes of netd's tunnel reports: a line in daemon.log on each change, with netd's reason
// (before 2026-10-05 a drop was logged with none, and netd's reason reached its stdout only), and one owner-facing
// notification while another copy of this sandbox keeps its tunnel, replaced once this copy holds it again. The owner's
// editor reaches whichever copy holds the address, so a push to their devices is what reaches them from this one.
export const tunnelReports = (
    logger: Pick<Logger, "info" | "warn" | "error">,
    push: Pick<PushSender, "notifyIfAway" | "withdraw">,
    // Called once per down-to-up edge: the reach reporter probes the public address again (reach-report.ts tunnelUp).
    cameUp: () => void = () => {},
    // Called once per copy found to hold the address: the platform says at once which of the two runs the sandbox.
    foundElsewhere: () => void = () => {},
): ((connected: boolean, report: TunnelReport) => void) => {
    let up = false;
    let reason: string | undefined;
    let elsewhere: string | undefined;
    let deleted = false;
    // Why netd stopped dialling at its usual pace, said once per holder: another copy holds the address, this copy is on
    // standby (system/standby/standby.ts), or the sandbox was deleted.
    const noteRefusal = (refused: TunnelReport["refused"]): void => {
        if (refused?.refusal === "elsewhere" && refused.host !== elsewhere) {
            elsewhere = refused.host;
            logger.warn(
                { host: refused.host },
                `another copy of this sandbox is running on ${machineNamed(refused.host)} and holds its address; this one dials the ingress every 15 minutes until it stops`,
            );
            void push.notifyIfAway(elsewhereNotice(refused.host), OPERATORS);
            foundElsewhere();
        }
        if (refused?.refusal === "superseded" && refused.host !== elsewhere) {
            elsewhere = refused.host;
            logger.warn({ host: refused.host }, `this copy is on standby: ${refused.host} runs this sandbox, and netd dials nothing`);
            void push.notifyIfAway(standbyPush(refused.host), OPERATORS);
        }
        if (refused?.refusal === "deleted" && !deleted) {
            deleted = true;
            logger.error("the platform deleted this sandbox: netd stopped dialling the ingress");
        }
    };
    return (connected, report) => {
        noteOwnLink(connected);
        if (connected) {
            if (!up) {
                logger.info("reachable: the ingress tunnel is registered");
            }
            const edge = !up;
            if (elsewhere !== undefined) {
                logger.info({ host: elsewhere }, "this copy of the sandbox holds its tunnel again");
                void push.withdraw(heldAgainNotice());
            }
            up = true;
            reason = undefined;
            elsewhere = undefined;
            deleted = false;
            if (edge) {
                cameUp();
            }
            return;
        }
        if (up || report.reason !== reason) {
            logger.warn({ reason: report.reason ?? "netd gave no reason" }, "the ingress tunnel dropped");
        }
        up = false;
        reason = report.reason;
        noteRefusal(report.refused);
    };
};

// The editor a visitor without a preview pass is sent to for one: the first origin this sandbox serves the app to that
// names one host, as the daemon's own address does for a person who opens it (system/boot/open-in-app.ts).
const editorOriginOf = (webOrigin: string): string | undefined => allowedOriginsOf(webOrigin).find((origin) => !origin.includes("*"))?.replace(/\/+$/, "");

// What this sandbox serves strangers itself, by the slot of the host each is on.
const publishedOf = ({ config, services }: Pick<BootPhase, "config" | "services">): ReadonlyMap<string, PublicHandler> => {
    const links = shareHostApp(services.shareCopies.visitors);
    const app = new Hono().use(compressResponses()).all("*", (c) => links.fetch(c.req.raw));
    return new Map([
        [publicSlotFromToken(config.connectToken), createPublicHandler(publicRoot(config.workspaceRoot), movedPages(services.shareLinks))],
        [linksSlotFromToken(config.connectToken), getRequestListener(app.fetch)],
    ]);
};

const previewDepsOf = ({ config, services }: BootPhase): PreviewDeps => ({
    panelOf: services.panelUpstreamOf,
    visit: visitWorkspaceApp,
    slotTargetOf: async (slot) =>
        services.portForwards
            .resolve(slot, async ({ port, runner }) =>
                runner === undefined
                    ? seenOf(vetEndpoint(port, await services.scanPorts(), daemonListenerPorts(config), services.deviceTunnels.ports()))
                    : seenOf(await services.runnerHub.client(runner)?.vetPort({ port })),
            )
            // a look that failed answers nothing this time and keeps the slot: the next request looks again
            .catch(() => undefined),
    sandboxId: sandboxIdFromToken(config.connectToken),
    ownDomain: services.ownDomain.current,
    published: config.connectToken === "" ? undefined : publishedOf({ config, services }),
    guard: { guards: services.previewGuards, editorOrigin: editorOriginOf(config.webOrigin) },
});

// A person's shell is placed in the jail before netd makes it, while conversations can be private (jail-placement.ts
// placePeopleShells); one that cannot be is refused, never opened outside it.
const jailedTerminal = async ({ logger, services }: BootPhase, answer: TerminalAnswer): Promise<TerminalAnswer> => {
    try {
        await placePeopleShells(services);
        return answer;
    } catch (error) {
        logger.warn({ err: error }, "terminal: the shell could not be placed in the jail, so the terminal is refused");
        return { ...answer, plan: { plan: "refused", code: 1011, reason: "the shell could not be isolated" } };
    }
};

const terminalDepsOf = ({ logger, services }: BootPhase): TerminalPlanDeps => ({
    auth: services.auth,
    wsTickets: services.wsTickets,
    root: services.workspace.root,
    logPathOf: services.serviceProcesses.logPathOf,
    warn: (fields, message) => logger.warn(fields, message),
});

// `previewGuard` is the owner's guard as netd checks it (auth/previews/preview-guard.ts), absent while it is off, and
// `ownDomain` the owner's domain (store/own-domain.ts), absent without one.
export const listenConfigOf = (
    { config, traits }: Pick<BootPhase, "config" | "traits">,
    host: string,
    { previewGuard, ownDomain }: { readonly previewGuard?: PreviewGuard | undefined; readonly ownDomain?: string | undefined } = {},
): ListenConfig => {
    const sandboxId = sandboxIdFromToken(config.connectToken);
    return {
        daemon: { host, port: config.sandbox.port },
        ...(traits.extraListeners ? { preview: { host, port: config.preview.port }, loopback: { host, port: config.local.port } } : {}),
        ...(sandboxId === undefined ? {} : { sandboxId }),
        ...(ownDomain === undefined ? {} : { ownDomain }),
        frameAncestors: config.webOrigin
            .split(",")
            .map((origin) => origin.trim())
            .filter((origin) => origin !== ""),
        previewProbePath: PREVIEW_PROBE_PATH,
        ...(previewGuard === undefined ? {} : { previewGuard }),
    };
};

// Tells netd its listen config now and again on every change to the owner's domain or to the preview guard (a scope set,
// a key replaced), one telling at a time and each computed when its turn comes, so netd never ends on an older guard
// than the newest. Awaited at boot before Node says hello: netd resolves no preview until then, so no guarded preview is
// ever served open in between. A key replaced by a lost access (auth/connections.ts) is one of those changes.
const handListen = async (phase: BootPhase, host: string, link: NetdLink): Promise<void> => {
    const { logger, services, shutdown } = phase;
    let telling = Promise.resolve();
    const tell = (): Promise<void> => {
        telling = telling.then(async () => {
            const previewGuard = await services.previewGuards.forNetd();
            link.tell({ kind: "listen", config: listenConfigOf(phase, host, { previewGuard, ownDomain: services.ownDomain.current()?.domain }) });
        });
        return telling;
    };
    const retell = async (): Promise<void> => {
        try {
            await tell();
        } catch (error) {
            logger.warn({ err: error }, "netd door: the listen config could not be handed to netd");
        }
    };
    const endPasses = async (member: string | undefined): Promise<void> => {
        try {
            await services.previewGuards.revoked(member);
        } catch (error) {
            logger.warn({ err: error }, "netd door: the preview passes could not be ended");
        }
    };
    shutdown.push(services.previewGuards.onChange(() => void retell()));
    shutdown.push(services.ownDomain.onChange(() => void retell()));
    const unrevoke = services.auth?.connections.onRevoke((member) => void endPasses(member));
    shutdown.push(() => unrevoke?.());
    await tell();
};

const certificateMessage = (certificate: LocalCertificate | undefined): FromNode => ({
    kind: "certificate",
    ...(certificate === undefined ? {} : { certificate: { certificate: certificate.certificate, privateKey: certificate.privateKey } }),
});

// Hands netd its loopback certificate now and after every renewal; the listener swaps it without a restart.
const handCertificate = async (phase: BootPhase, link: NetdLink): Promise<void> => {
    const { config, logger, role, traits, shutdown } = phase;
    if (!traits.extraListeners) {
        return;
    }
    link.tell(certificateMessage(await readLocalCertificate(config)));
    // Never on a hosted machine: no same-machine browser exists, and issuing spends a shared cert quota.
    if (!role.container || config.sandbox.vm) {
        return;
    }
    const renewal = startLocalCertificateRenewal(config, logger, (certificate) => {
        link.tell(certificateMessage(certificate));
        logger.info({ hostname: certificate.hostname }, "the loopback listener serves TLS");
    });
    shutdown.push(() => renewal.stop());
};

// The ingress tunnel as the daemon can let it go and take it up again: around a sleep by suspend
// (sleep/hosted-suspend.ts), whose resume finds the held one dead with nothing to say so. netd closes what it holds at
// `drop`, so the edge forgets it at once, and dials afresh at `dial`, on no backoff.
export interface TunnelDoor {
    readonly drop: () => void;
    readonly dial: () => void;
}

// How this daemon is reached, and its tunnel when that is what reaches it.
interface NetdDoor {
    readonly reach: ReachPosture;
    readonly tunnel?: TunnelDoor;
}

const tunnelDoorOf = ({ config }: Pick<BootPhase, "config">, link: Pick<NetdLink, "tell">): TunnelDoor => ({
    drop: () => link.tell({ kind: "tunnel" }),
    dial: () => link.tell({ kind: "tunnel", tunnel: { url: tunnelUrl(config.ingress.url), grant: config.sandbox.grant, bulk: tunnelBulkRoutes() } }),
});

export const handTunnel = (
    { config, logger, traits, standby }: Pick<BootPhase, "config" | "logger" | "traits" | "standby">,
    link: Pick<NetdLink, "tell">,
): NetdDoor => {
    const reach = reachPosture({ url: config.ingress.url, grant: config.sandbox.grant, frontDoor: traits.extraListeners });
    // A standby copy dials nothing: netd stands down until a later boot of the active copy hands it a tunnel again.
    if (reach.by === "tunnel" && standby !== undefined) {
        if (standby.waitingFor !== undefined) {
            // Nobody is known to run it: no address to stand down for, and none to take until that is settled.
            link.tell({ kind: "tunnel" });
            return { reach };
        }
        link.tell({ kind: "tunnel", superseded: hostWords(standby.activeHost) });
        return { reach };
    }
    if (reach.by === "tunnel") {
        const tunnel = tunnelDoorOf({ config }, link);
        tunnel.dial();
        return { reach, tunnel };
    }
    link.tell({ kind: "tunnel" });
    logger.info(`reachable over loopback only: ${reach.reason}`);
    return { reach };
};

// What takes netd's runner report, set once the link it reports on is up.
interface RunnersHeard {
    current?: (report: RunnerUplinksReport) => void;
}

// This sandbox's two runner roles at its netd (2026-11-23). As a parent: every enrolled runner registered with netd by
// its token's digest and withdrawn once revoked (runners/uplink/runner-uplinks.ts), and a revoked member's runner view tickets
// dropped (netd closes their open views on the `revoke` relayed below). As a runner: netd told to dial the parent once
// runner mode names it (runners/uplink/parent-uplink.ts). Returns what takes netd's report of the runners' uplinks.
const useRunnerUplinks = ({ config, logger, services, shutdown }: BootPhase, link: NetdLink): ((report: RunnerUplinksReport) => void) => {
    const runners = runnerUplinks(
        (message) => link.tell(message),
        enrolledRunnersAt(config.historyRoot),
        (error) => logger.warn({ err: error }, "netd door: the runners' uplinks could not be registered with netd"),
        undefined,
        enrollmentChangesAt(config.historyRoot),
    );
    shutdown.push(() => runners.stop());
    const untickets = services.auth?.connections.onRevoke((member) => {
        runnerViewTickets.revoke(member);
        // netd closes the views it carried for them; each runner ends the picture tokens their views minted there.
        void tellRunnersRevoked(services, member, (runner, error) => logger.warn({ err: error, runner }, "netd door: a runner was not told of a revocation"));
    });
    shutdown.push(() => untickets?.());
    parentUplink.useNetd((message) => link.tell(message));
    shutdown.push(() => parentUplink.useNetd(undefined));
    return runners.heard;
};

// Returns the reach posture once, since the platform's reachability probe needs the same answer the tunnel was given.
// Node's HTTP server on netd's socket. Previews netd hands back skip the app: they answer for a preview host,
// which the app's routes never see.
export const netdDoorServer = (preview: PreviewDeps, logger: Pick<Logger, "warn">): typeof createHttpServer =>
    ((options: object, listener: RequestListener) => {
        const server = createHttpServer(options, (request, response) => {
            if (isHandedBackPreview(request)) {
                answerPreview(request, response, preview).catch((error: unknown) => {
                    logger.warn({ err: error, host: request.headers.host }, "netd door: a handed-back preview could not be answered");
                    response.destroy();
                });
                return;
            }
            listener(request, response);
        });
        // netd is the only client and drops idle sockets itself; this timer, due after a stall, would close one
        // whose next request already sits unread in it.
        server.keepAliveTimeout = 0;
        // An upload reaches this socket at the uploader's pace, which netd and the edge police, not a 5-minute cap.
        server.requestTimeout = 0;
        return server;
    }) as typeof createHttpServer;

// The two sockets intentic-netd names for the daemon it spawns: its control link, and where this daemon serves HTTP.
interface NetdSockets {
    readonly controlPath: string;
    readonly httpPath: string;
}

// The daemon serves only behind intentic-netd. Checked with the other refusals in main.ts, before anything is converged,
// built or bound, so a start outside netd changes nothing on its way out; read once, since the environment forgets both
// names once the door has dialled them (daemon-env.ts).
export const requireNetdSockets = (env: NodeJS.ProcessEnv = process.env): NetdSockets => {
    const controlPath = env[NETD_SOCKET_ENV];
    const httpPath = env[NODE_SOCKET_ENV];
    if (controlPath === undefined || controlPath === "" || httpPath === undefined || httpPath === "") {
        // Before the logger: must be legible in `docker logs` whatever else is wrong.
        process.stderr.write(
            `FATAL: the daemon serves only behind intentic-netd, which sets ${NETD_SOCKET_ENV} and ${NODE_SOCKET_ENV}: ` +
                "run it as `intentic-netd -- node dist/main.js`.\n",
        );
        process.exit(78); // EX_CONFIG
    }
    return { controlPath, httpPath };
};

export const startNetdDoor = async (phase: BootPhase, host: string, { controlPath, httpPath }: NetdSockets): Promise<NetdDoor> => {
    const { logger, services, shutdown } = phase;
    const refusal = netdDoorRefusal({ role: phase.role, traits: phase.traits, controlPath, ownerControlPath });
    if (refusal !== undefined) {
        // A boot failure: logged, and a guest's records nothing for the host (boot-failure.ts).
        throw new Error(refusal);
    }
    const preview = previewDepsOf(phase);
    const terminal = terminalDepsOf(phase);
    const hiddenLines = createTerminalCapture({ link: services.keyringLink, logger });
    let stopping = false;
    // Set as soon as the link is up; a report before that has no registry to reach yet, and netd repeats it after hello.
    const runnersHeard: RunnersHeard = {};
    // Set before netd is told to ask, so no question finds it absent.
    const files: { beside?: FilesBeside } = {};
    const link = await connectNetd({
        path: controlPath,
        answer: async (question: NetdAsks): Promise<Answer> => {
            switch (question.question) {
                case "preview":
                    return { answer: "preview", route: await previewRoute(question.host, question.probe, preview) };
                case "terminal": {
                    const answer = heldTerminal(await planTerminal(terminal, question.query), await services.orgPolicy.current());
                    return answer.plan.plan === "session" ? jailedTerminal(phase, answer) : answer;
                }
                // A person's view of one of this sandbox's runners, admitted only by a ticket minted for it.
                case "runnerView":
                    return runnerViewTickets.redeem(question);
                // Whose a credential shown on a file route is, and what of the workspace it opens (workspace/filesd/).
                case "files":
                    return files.beside === undefined ? { answer: "files" } : files.beside.answer(question);
            }
        },
        // So netd tells a daemon that is up and serves nothing from one that is well (its vitals).
        booting: () => bootReport(services.boot.progress()),
        // netd repeats where the tunnel stands to every Node that says hello; only a change is news.
        onTunnel: tunnelReports(
            logger,
            services.pushSender,
            () => {
                services.reach.tunnelUp();
                // Back on the network: with a second computer named, it may have taken over meanwhile (standby/second.ts).
                void readSecond(phase.config.historyRoot).then((second) => (second === undefined ? undefined : services.announcer.relink()));
            },
            () => void services.announcer.relink(),
        ),
        // A password the person typed at a hidden prompt in an editor terminal: Passwords may keep it (terminal-capture.ts).
        onHiddenLine: ({ session, prompt, value }) => hiddenLines.entered(session, prompt, value),
        // Where the computers' uplinks stand, for remote access (hosts/remote/), which registers them with netd.
        onDeviceUplinks: (report) => services.remoteAccess.heard(report),
        onRunnerUplinks: (report) => runnersHeard.current?.(report),
        onParentUplink: (report) => parentUplink.heard(report),
        onFiles: (report) => files.beside?.heard(report),
        onFault: (error) => logger.warn({ err: error }, "netd link: fault on the control socket"),
        // The link closing unasked: netd dropped it (a frame it could not read) or is going away. Either way this daemon
        // cannot serve without it, and exits for a fresh start; netd going down takes no notice of the code.
        onClose: () => {
            if (!stopping) {
                logger.error("intentic-netd closed the control socket; exiting so netd starts this daemon again");
                phase.stop(LINK_LOST_EXIT);
            }
        },
    });
    shutdown.push(() => {
        stopping = true;
        link.close();
    });
    services.remoteAccess.useNetd(netdUplinks((message) => link.tell(message)));
    runnersHeard.current = useRunnerUplinks(phase, link);
    shutdown.push(() => services.remoteAccess.useNetd(undefined));
    // Status reads keyed on netd's change counts from here on (git/feed/checkout-feed.ts).
    useCheckoutFeed(netdCheckoutFeed(link));
    shutdown.push(() => useCheckoutFeed(undefined));
    // netd's terminals never register here: every revocation is relayed, and netd matches it by member.
    const unrelay = services.auth?.connections.onRevoke((member) => link.tell({ kind: "revoke", ...(member === undefined ? {} : { member }) }));
    shutdown.push(() => unrelay?.());

    const app = createApp(services);
    // The cast bridges ws's `boolean | undefined` and node-server's plain-boolean option; the shapes match at runtime.
    // Deflate is negotiated on peer links only (http/peer-deflate.ts).
    const sockets = new PeerDeflateServer() as unknown as WebSocketServerLike;
    const server = createAdaptorServer({ fetch: app.fetch, websocket: { server: sockets }, createServer: netdDoorServer(preview, logger) });
    // A window's media socket, relayed to its castd when a netd older than the media route hands it here.
    if (server instanceof HttpServer) {
        withMediaRelay(server);
    }
    // castd writes recordings to the workspace's disk as it makes them, never the cast directory's tmpfs.
    configureCastd({ log: (fields, message) => logger.info(fields, message), recordDir: castRecordingsDir(services.workspace.root) });
    // A revoked member's media sockets are castd's, outside every transport registered here: each castd ends its viewers
    // and refuses the tokens minted before now, and the viewers still entitled dial again with fresh ones.
    const undrop = services.auth?.connections.onRevoke(() => {
        void dropCastdViewers("a member's access was revoked");
        void services.remoteAccess.dropViewers("a member's access was revoked");
    });
    shutdown.push(() => undrop?.());
    await rm(httpPath, { force: true });
    server.listen(httpPath);
    await once(server, "listening");
    shutdown.push(() => server.close());

    await handListen(phase, host, link);
    await handCertificate(phase, link);
    if (filesCarried()) {
        files.beside = serveFilesBeside(services, { tell: (message) => link.tell(message), fetchApp: (request) => app.fetch(request) });
        shutdown.push(files.beside.stop);
        logger.info("files are served beside the daemon: netd's filesd carries them for whoever the daemon says may have them");
    }
    const door = handTunnel(phase, link);
    const generation = generationOf(process.env);
    link.tell({ kind: "hello", build: buildId(), pid: process.pid, ...(generation === undefined ? {} : { generation }) });
    logger.info(
        { socket: httpPath, workspace: phase.config.workspaceRoot, profile: phase.config.sandbox.profile },
        "intentic sandbox daemon serving behind netd",
    );
    return door;
};
