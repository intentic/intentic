import { startTranslator } from "../agent/providers/translator.js";
import { capabilityCtx } from "../capabilities/capability.js";
import { restoreConnectorHooks } from "../capabilities/cli/connector-hooks.js";
import { startDockerdIfEnabled } from "../capabilities/handlers/docker.handler.js";
import { startLocalModelsIfEnabled } from "../capabilities/handlers/localmodel.handler.js";
import { engineReady } from "../engines/engine-resolve.js";
import { composeEnvironment } from "../environment/overlay.js";
import { restoreExits } from "../exit/exit-links.js";
import { resumeExtensionHealthWatches } from "../extensions/extension-updates.js";
import { startAllExtensionProcesses } from "../extensions/extension-processes.js";
import { applyTmuxLogHooks } from "../logs/log-files.js";
import { fileInstallsOf } from "../needs/app-installers/file-installs-here.js";
import { nativeAppsOf } from "../native-apps/native-apps.js";
import { restoreFileApps } from "../native-apps/sources/debian-source.js";
import { remountNetdisks } from "../netdisk/netdisk-links.js";
import { restoreExecBits, SANDBOX_INSTALL_DIR } from "../system/boot/exec-bits.js";
import { startVpnKeepAlive, vpnKeepAliveDeps } from "../vpn/vpn-keepalive.js";
import { reconnectVpns } from "../vpn/vpn-links.js";
import type { BootPhase } from "./boot-phase.js";

// Container-local state re-derived from manifests that outlived the container. Detached and best-effort: never on the boot path.

// Gated on the engine being here, the image's own or an Environment-card install: TRANSLATOR_URL alone does not imply it.
const startTranslatorIfPacked = async ({ config, logger, services }: BootPhase): Promise<void> => {
    if (config.translator.url === "") {
        return;
    }
    if (!(await engineReady("translator"))) {
        logger.info("translator: cli-proxy-api is not in this image, add it by rebuilding from the Environment card");
        return;
    }
    startTranslator(services);
};

// Container role only: ~/.ssh, the docker socket and the tmux server are shared, so only the claiming daemon converges them.
export const startBootRestores = (phase: BootPhase): void => {
    const { config, logger, role, services, shutdown, traits } = phase;
    if (!role.container) {
        return;
    }
    // Every restore below is detached, so each names its own failure: otherwise a failed one (an unreadable capability
    // manifest, say) is an anonymous unhandled rejection and the only trace is a capability in error.
    // Writes stay under .intentic/, so this never touches the boot baseline.
    void composeEnvironment(services).catch((error: unknown) =>
        logger.warn({ err: error }, "environment: the approved environment could not be composed at boot"),
    );
    // Said by itself when it could not be.
    void services.pcDownloads.start().then((stop) => shutdown.push(stop));
    // Disks after tunnels: a share behind a VPN is unreachable until it is up.
    const vpnsRestored = reconnectVpns(services.capabilities, services.logger);
    void vpnsRestored
        .then(() => remountNetdisks(services.capabilities, services.logger, services.deviceTunnels))
        .catch((error: unknown) => logger.warn({ err: error }, "vpn: tunnels and network disks could not be restored at boot"));
    // Then keep them up: a tunnel that drops mid-session (a network blip, a gateway restart) is redialled rather than
    // left down until the next restart. Started once the boot dial is done, so the two never dial one tunnel at once.
    // Either way the boot dial ends: its failure is logged on the chain above.
    const keepVpnsUp = (): void => {
        shutdown.push(startVpnKeepAlive(vpnKeepAliveDeps(services.capabilities), { logger: services.logger }).stop);
    };
    void vpnsRestored.then(keepVpnsUp, keepVpnsUp);
    // A tunnel exit's client survives the daemon; only its SOCKS proxy is republished.
    void restoreExits(services.capabilities, services.logger).catch((error: unknown) =>
        logger.warn({ err: error }, "exit: tunnel exits could not be restored at boot"),
    );
    // Connector side effects lived in HOME and die with the container.
    void restoreConnectorHooks(services.capabilities, services.sshKeys, services.logger).catch((error: unknown) =>
        logger.warn({ err: error }, "connectors: connector hooks could not be restored at boot"),
    );
    // Apps installed from a file, which no image has. Once the boot is through: apt is heavy, and the apps' folders are whole.
    void services.boot.converged
        .then(() => restoreFileApps(services))
        .catch((error: unknown) => logger.warn({ err: error }, "apps: the apps installed from a file could not be put back at boot"));
    // An installer that waited for this restart goes on, once the extension that runs it can answer.
    void services.boot.converged
        .then(() => fileInstallsOf(services, nativeAppsOf(services)).resume())
        .catch((error: unknown) => logger.warn({ err: error }, "apps: an install that waited for this restart could not go on"));
    const bootCtx = capabilityCtx(services);
    void startDockerdIfEnabled(bootCtx).catch((error: unknown) =>
        logger.warn({ err: error }, "docker: the engine could not be restored at boot, saving the Docker capability starts it"),
    );
    // Local model servers, the translator proxy, and the extension host/gateways belong to a user-serving sandbox, never
    // to a headless runner (which relays model calls through parentSignIns and runs no resident extensions).
    if (traits.residentAutomation) {
        void startLocalModelsIfEnabled(bootCtx).catch((error: unknown) =>
            logger.warn({ err: error }, "localmodel: model servers could not be restored at boot"),
        );
        void startTranslatorIfPacked(phase).catch((error: unknown) => logger.warn({ err: error }, "translator: start gate failed"));
    }
    if (traits.extensionHost) {
        // Provider gateways (e.g. ext-discord) are extension processes, so the daemon holds no gateway of its own to restore.
        const processesStarted = startAllExtensionProcesses(services).catch((error: unknown) =>
            logger.warn({ err: error }, "extensions: extension processes could not be started at boot"),
        );
        // A failure is a row on the Extensions tab, not a boot failure.
        const backendStarted = services.extensionBackend.start().catch((error: unknown) => logger.warn({ err: error }, "extension backend host failed to start"));
        void Promise.all([processesStarted, backendStarted]).then(() => resumeExtensionHealthWatches(services)).catch((error: unknown) =>
            logger.warn({ err: error }, "extension update: health watches could not be resumed at boot"),
        );
    }
    // tmux.conf covers server start; this re-arms hooks on a server that outlived a daemon restart.
    void applyTmuxLogHooks(config.historyRoot);
    // The pane-log hooks above and queue-run's memory gate exec these by name; a dev build's dist lands without +x.
    void restoreExecBits("/usr/local/bin", SANDBOX_INSTALL_DIR, logger).catch((error: unknown) =>
        logger.warn({ err: error }, "boot: could not restore exec bits on PATH commands"),
    );
};
