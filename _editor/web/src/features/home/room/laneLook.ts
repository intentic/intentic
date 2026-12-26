import type { IconName } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { HomeLane, LaneStage } from "../../../models/home/requests/homeLanes";

// How a piece of work's standing reads: one word and the ink it is said in. `ask` is the ink of what waits on somebody.

type Tone = `quiet` | `ask` | `good` | `bad`;

export interface LaneLook {
    readonly label: string;
    readonly tone: Tone;
    readonly ink: string;
    readonly icon: IconName | undefined;
}

const INK: Readonly<Record<Tone, string>> = { quiet: `text-subtle`, ask: `font-medium text-warning`, good: `text-success`, bad: `text-danger` };

const TONES: Readonly<Record<LaneStage, Tone>> = {
    sent: `quiet`,
    allow: `ask`,
    working: `quiet`,
    paused: `quiet`,
    asks: `ask`,
    checking: `quiet`,
    held: `quiet`,
    applying: `quiet`,
    landed: `good`,
    unlanded: `ask`,
    conflict: `ask`,
    done: `good`,
    failed: `bad`,
    stopped: `quiet`,
};

export const laneLook = ({ stage }: Pick<HomeLane, `stage`>): LaneLook => {
    const tone = TONES[stage];
    return { tone, label: t(`home.lane.${stage}`), ink: INK[tone], icon: tone === `good` ? `check` : undefined };
};
