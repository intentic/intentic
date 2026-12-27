import { initialConnection } from "../client/sandbox/connection";
import { connection } from "../client/sandbox/wake/sandboxAway";

/** Puts the active sandbox's connection where a suite needs it: `away` dialled and not answering, `online` answering, `idle` as every test starts. */
export const sandboxIs = (standing: `away` | `online` | `idle`): void => {
    connection.value = { ...initialConnection, phase: standing === `away` ? `retrying` : standing };
};
