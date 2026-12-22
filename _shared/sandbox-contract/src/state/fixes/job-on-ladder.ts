import type { ModelRoleEntry } from "../../models/model-roles.js";

// THE OWNER'S SWITCH FOR WHAT A JOB STARTS WITHOUT A PRESS (2026-12-21): its place on the model ladder (Sandbox ▸ Agent ▸
// Jobs). On a rung, the sandbox starts it on the problems its extension is owed an agent on (the daemon's
// extensions/problems/), and an extension starts by its own policy what it owns itself (main's CI repair, pipelines).
// Under "Not assigned" the job waits for a person's press.

/** Whether a job is on a rung of the model ladder now, as the daemon serves it (`GET /settings/model-roles`). A job
 *  nobody serves, one whose extension is switched off, and one on no rung all answer false. */
export const jobOnLadder = (roles: readonly Pick<ModelRoleEntry, "id" | "enabled" | "on">[], job: string): boolean =>
    roles.some((role) => role.id === job && role.enabled && role.on !== undefined);
