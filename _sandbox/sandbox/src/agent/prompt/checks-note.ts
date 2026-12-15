import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { LANDING_CHECKS_NOTE_HEADER, LANDING_CHECKS_NOTE_TITLE } from "../../sessions/vocabulary/prompt-envelope.js";

export const LANDING_CHECKS_NOTE: TurnNote = {
    title: LANDING_CHECKS_NOTE_TITLE,
    text: `${LANDING_CHECKS_NOTE_HEADER}\n\nRepositories with adopted end-of-turn checks run them once on this checkout’s change. Their findings are sent to the model. These checks do not gate landing. \`agents ci\` lists main’s known failures by test name.`,
};
