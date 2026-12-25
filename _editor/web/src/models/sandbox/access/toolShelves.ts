import { CEILING_SWITCHES, type CeilingSwitch, type ToolCeiling } from "@intentic/sandbox-contract/schemas/tool-ceiling";
import { t } from "@intentic/ui/i18n";
import type { IconName } from "@intentic/ui/icons";

// A tool ceiling (sandbox-contract schemas/tool-ceiling.ts) as the glyph and the word each of its shelves is drawn with
// wherever one is read or changed: a role's Access tab and a shared access's answers. One table, so a shelf learned once
// is recognised everywhere; the glyphs a computer's switches already use for the same act (deviceSwitches.ts) are kept.
// Files is one ranked answer to the contract and two marks here, reading and changing, since "read only" is exactly the
// one lit without the other.

export type ToolShelf = `read` | `change` | CeilingSwitch;

/** One shelf's place in the row: its glyph, its word, and whether the ceiling leaves it. Every shelf keeps its place. */
export interface ToolSlot {
    readonly key: ToolShelf;
    readonly icon: IconName;
    readonly word: string;
    readonly on: boolean;
}

export const SWITCH_GLYPHS = {
    shell: `terminal`,
    code: `code`,
    web: `globe`,
    browser: `browsers`,
    delegate: `subagents`,
    sandbox: `cog`,
} as const satisfies Record<CeilingSwitch, IconName>;

export const toolSlots = (tools: ToolCeiling | undefined): ToolSlot[] => [
    { key: `read`, icon: `file`, word: t(`sandbox.roleAccess.readFiles`), on: tools?.files !== `none` },
    { key: `change`, icon: `pencil`, word: t(`sandbox.roleAccess.changeFiles`), on: tools?.files === undefined || tools.files === `write` },
    ...CEILING_SWITCHES.map((shelf) => ({
        key: shelf,
        icon: SWITCH_GLYPHS[shelf],
        word: t(`sandbox.accessProfiles.${shelf}`),
        on: tools?.[shelf] !== false,
    })),
];

/** The three answers most owners give, each a set of shelves. */
export const TOOL_POSTURES = {
    every: {},
    noCommands: { shell: false, code: false },
    readOnly: { files: `read`, shell: false, code: false },
} as const satisfies Record<string, ToolCeiling>;
export type ToolPosture = keyof typeof TOOL_POSTURES;

const POSTURES = Object.keys(TOOL_POSTURES) as ToolPosture[];

// The most a ceiling can say of files is "write", which is what saying nothing means.
const filesOf = (tools: ToolCeiling | undefined): `none` | `read` | `write` => tools?.files ?? `write`;

/** Which of the three a ceiling is, its extensions aside; undefined for a mix of its own. */
export const postureOf = (tools: ToolCeiling | undefined): ToolPosture | undefined =>
    POSTURES.find((posture) => {
        const set: ToolCeiling = TOOL_POSTURES[posture];
        return filesOf(set) === filesOf(tools) && CEILING_SWITCHES.every((shelf) => (set[shelf] === false) === (tools?.[shelf] === false));
    });

/**
 * A ceiling with one change, holding only the shelves it limits: a shelf let go again is stored as nothing, and a ceiling
 * that limits nothing is no ceiling, so an answer put back reads as never changed.
 */
export const withShelves = (tools: ToolCeiling | undefined, change: ToolCeiling): ToolCeiling | undefined => {
    const next: ToolCeiling = { ...tools, ...change };
    const kept: ToolCeiling = {};
    if (next.files !== undefined && next.files !== `write`) {
        kept.files = next.files;
    }
    for (const shelf of CEILING_SWITCHES) {
        if (next[shelf] === false) {
            kept[shelf] = false;
        }
    }
    if (next.extensions !== undefined) {
        kept.extensions = [...next.extensions];
    }
    return Object.keys(kept).length === 0 ? undefined : kept;
};

/** The ceiling a posture makes, keeping which extensions it names: that is a question of its own. */
export const withPosture = (tools: ToolCeiling | undefined, posture: ToolPosture): ToolCeiling | undefined =>
    withShelves({ extensions: tools?.extensions }, TOOL_POSTURES[posture]);
