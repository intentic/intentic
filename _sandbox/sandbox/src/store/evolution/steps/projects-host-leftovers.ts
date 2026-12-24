import { defineStep, deletes } from "../state-steps.js";

// The folder registry of the desktop app's one sandbox per computer (SANDBOX_PROJECTS_HOST), retired on 2026-10-21 when
// every folder got a sandbox of its own: which folders had attached, and where each was on the owner's computer. The
// folders' copies, repos and history do not depend on it.
export const projectsHostLeftoversStep = defineStep({
    id: "projects-host-leftovers",
    describe: "deletes the folder registry of the retired one sandbox per computer that folders attached to",
    plan: deletes([{ root: "history", path: "projects.json" }], () => "deletes the folder registry the retired one sandbox per computer left behind"),
});
