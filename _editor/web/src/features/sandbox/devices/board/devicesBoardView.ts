import { definePreference } from "@intentic/ui/preference";
import type { Ref } from "vue";
import type { BoardView } from "../../../../models/sandbox/devices/deviceLinks";

// Which face of the Devices board the reader last chose, Computers or Placement, kept for the account like every
// preference: the board opens on it when the address names neither. Computers is never written down, so it stays the
// default a new face of the app would not inherit.
export const rememberedBoardView: Ref<BoardView> = definePreference<BoardView>({
    key: `ui-devices-board-view`,
    read: (raw) => (raw === `placement` ? `placement` : `computers`),
    write: (value) => (value === `placement` ? value : null),
});
