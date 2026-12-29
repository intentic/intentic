import type { Services } from "../../composition.js";
import { connectionKeyExposed } from "../../push/notifications.js";
import { OPERATORS } from "../../push/push-audience.js";
import { capabilitiesDocument, type ExposedCredential } from "../capabilities-store.js";

export interface TellExposedDeps {
    readonly activity: Pick<Services["activity"], "append">;
    readonly pushSender: Pick<Services["pushSender"], "notify">;
    readonly boot: Pick<Services["boot"], "converged">;
    readonly logger: Pick<Services["logger"], "warn">;
}

// What moving a credential out of the tracked manifest cannot undo: the repository's history keeps it, on every remote it
// was pushed to. Said once per move, in Activity and to the devices of whoever runs the sandbox, by the connection and the
// place it was typed in, never by its value. Neither failing stops the move.
export const tellExposed = async ({ activity, pushSender, boot, logger }: TellExposedDeps, { id, held }: ExposedCredential): Promise<void> => {
    const what = held.join(" and ");
    await activity
        .append({
            direction: "system",
            type: "connection.credential_exposed",
            content: `Connection ${id}: ${what} was saved in clear in ${capabilitiesDocument.path}, so the history of the workspace's repository still holds it. It is in the sandbox's private store now. Replace it where it was made, then enter the new one on Connections.`,
            extra: { connection: id },
        })
        .catch((error: unknown) =>
            logger.warn(
                { err: error, connection: id },
                "capability credentials: the note that one was in the repository's history could not be written to Activity",
            ),
        );
    // The sweep that finds one is a boot step, and a device is reached once the sandbox is up.
    void boot.converged
        .then(() => pushSender.notify(connectionKeyExposed(id, what), OPERATORS))
        .catch((error: unknown) =>
            logger.warn(
                { err: error, connection: id },
                "capability credentials: the notice that one was in the repository's history could not be sent",
            ),
        );
};
