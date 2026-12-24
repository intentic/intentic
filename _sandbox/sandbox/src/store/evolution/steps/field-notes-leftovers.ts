import { defineStep, deletes } from "../state-steps.js";

// What the field notes kept, retired on 2026-11-06 when the brief went for moving nothing it was measured on: the brief
// each conversation was first sent, pinned so its later turns sent the same bytes. The brief itself
// (`config/field-notes.toon`) is the owner's tracked file and is left for them to delete.
export const fieldNotesLeftoversStep = defineStep({
    id: "field-notes-leftovers",
    describe: "deletes what the retired field notes kept: the brief each conversation was pinned to",
    plan: deletes([{ root: "state", path: "local/cache/field-notes-pins.json" }], () => "deletes the pins the retired field notes left behind"),
});
