import { HOME_PATH } from "../../lib/routes/firstScreens";
import { ADD_SANDBOX_QUERY, ADD_SANDBOX_VALUE } from "./addSandbox";

/** The query naming a setup of the reader's own that Home is asked to finish in place, beside the new sandbox's ask. */
export const FINISH_QUERY = `finish`;
/** Beside it: the reader pressed to run the setup of a sandbox that has already connected again (`setUpAgainOnHome`). */
export const AGAIN_QUERY = `again`;
export const AGAIN_VALUE = `1`;

/**
 * Home's address asking to finish `sandboxId` in place: the new sandbox's tile and page, no dialog
 * (features/home/newSandbox/). Every "finish setting up" press goes here, wherever it is drawn: a setup page of its own
 * used to take the reader off Home for it (router/setupRoutes.ts keeps its old address landing here).
 */
export const finishOnHome = (sandboxId: string) => ({ path: HOME_PATH, query: { [ADD_SANDBOX_QUERY]: ADD_SANDBOX_VALUE, [FINISH_QUERY]: sandboxId } });

/**
 * The same address for a sandbox that has connected before and stopped answering ("Check setup", "Check the machine",
 * "Re-run its setup"). The setup page used to open on any sandbox of the reader's own; Home finishes only one left
 * unfinished or removed, so from 2026-10-26 those presses put the reader on Home's chat with nothing said (2026-12-24).
 * Named in the address because only the press can say it: the setup mail's link, opened after its sandbox came up, asks
 * plain `finish`, and must not run the setup of a working sandbox again.
 */
export const setUpAgainOnHome = (sandboxId: string) => {
    const { path, query } = finishOnHome(sandboxId);
    return { path, query: { ...query, [AGAIN_QUERY]: AGAIN_VALUE } };
};
