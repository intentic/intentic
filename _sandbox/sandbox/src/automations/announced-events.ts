import type { Services } from "../composition.js";
import { dropBlockedWakes } from "./held-wake-answers.js";
import { dispatchListenerMessage } from "./listeners.js";
import { dispatchWorkspaceEvent } from "./workspace-events.js";

/** The daemon's own announcements automations wake on: what happens to the files and repositories, what a phone reports, and that a sender is blocked. */
export const automationsListen = (services: Services): void => {
    services.events.subscribe("workspace", (event) =>
        dispatchWorkspaceEvent(services, event).catch((error: unknown) =>
            services.logger.warn({ err: error, event: event.event }, "workspace event dispatch failed"),
        ),
    );
    services.events.subscribe("block.made", () => dropBlockedWakes(services));
    services.events.subscribe("phone.reported", (message) => dispatchListenerMessage(services, message));
};
