import { defineStep, deletes } from "../state-steps.js";

// What account borrowing kept, retired on 2026-11-11 with accounts links (links.md): each model account another of the
// owner's sandboxes lent this one, as where to ask for it. It held no credential.
export const borrowedAccountsLeftoversStep = defineStep({
    id: "borrowed-accounts-leftovers",
    describe: "deletes the list of model accounts the retired accounts links borrowed",
    plan: deletes([{ root: "history", path: "identity/borrowed-accounts.json" }], () => "deletes the borrowed-accounts list the retired accounts links left behind"),
});
