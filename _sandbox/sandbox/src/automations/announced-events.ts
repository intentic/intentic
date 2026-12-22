import type { Services } from "../composition.js";
import { dispatchListenerMessage } from "./listeners.js";
import { dispatchWorkspaceEvent } from "./workspace-events.js";

/** The daemon's own announcements automations wake on: what happens to the files and repositories, and what a phone reports. */
export const automationsListen = (services: Services): void => {
    services.events.subscribe("workspace", (event) =>
        dispatchWorkspaceEvent(services, event).catch((error: unknown) =>
            services.logger.warn({ err: error, event: event.event }, "workspace event dispatch failed"),
        ),
    );
    services.events.subscribe("phone.reported", (message) => dispatchListenerMessage(services, message));
};
