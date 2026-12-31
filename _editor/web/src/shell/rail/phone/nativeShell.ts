import type { ViewBadge } from "@intentic/extension-api";
import { legacyPathOf } from "@intentic/sandbox-contract/app-routes";
import { type IconName, initialsOf } from "@intentic/ui";
import { plateMark, platesItself } from "@intentic/ui/count-badge";
import { t } from "@intentic/ui/i18n";
import { ICONS } from "@intentic/ui/icons";
import type { NativeNeed, NativePerson, NativePress, NativeTile } from "../../../app/environments/nativeApp";
import type { SandboxAttentionItem } from "../../../features/sandbox/overview/sandboxAttention";
import { identityHue } from "../../../lib/identityHue";
import { linkOf } from "../../../lib/routes/links";
import { type PresenceMember, presenceActivity } from "../../../workbench/presence/usePresence";

// WHAT THE WEB'S FRAME SAYS, IN THE WORDS THE APP'S OWN FRAME IS TOLD (NativeShellFeed.vue tells them): the app draws a dock
// where this page has a rail, and a More of its own, so a tile's badge, a need and a person here are said to it as they stand.

const isIcon = (name: string): name is IconName => name in ICONS;

// As the web's chip draws a mark (ViewBadgeChip.vue): the symbol alone on its plate, or one that is its own.
const markOf = (mark: string | undefined): Pick<NativeTile, "glyph" | "bare"> =>
    mark === undefined || !isIcon(mark) ? {} : { glyph: ICONS[plateMark(mark)], ...(platesItself(mark) ? { bare: true } : {}) };

/** A tile's badge as the app's dock wears it; nothing where the tile says nothing. */
export const nativeTile = (badge: ViewBadge | undefined): NativeTile | undefined => {
    if (badge === undefined) {
        return undefined;
    }
    const says = [badge.tooltip, badge.running].filter((part) => part !== undefined && part !== ``).join(` · `);
    const tile: NativeTile = {
        ...(badge.count === undefined || badge.count === 0 ? {} : { count: badge.count }),
        ...markOf(badge.mark),
        ...(badge.tone === undefined || badge.tone === `info` ? {} : { tone: badge.tone }),
        ...(badge.running === undefined ? {} : { turns: true }),
        ...(says === `` ? {} : { says }),
    };
    return Object.keys(tile).length === 0 ? undefined : tile;
};

/** A page of this editor as the app opens one: its address from before frames, the sandbox the app's own to add. */
export const nativePath = (to: string): string => {
    const link = linkOf(to);
    return link === undefined ? to : legacyPathOf(link);
};

/** What stands at a press the reader may take without leaving the row: under way, or why it was refused. */
export interface PressStanding {
    readonly busy: boolean;
    readonly failure: string | undefined;
}
export interface NeedPresses {
    /** The rebuild, or the update that brings it; undefined where one press is not the whole errand (useRebuildOffer). */
    readonly rebuild: PressStanding | undefined;
    readonly clean: PressStanding;
}

const press = (id: string, label: string): NativePress => ({ id, label, main: true });
const standing = ({ busy, failure }: PressStanding): Pick<NativeNeed, "busy" | "failure"> => ({
    ...(busy ? { busy: true } : {}),
    ...(failure === undefined ? {} : { failure }),
});

const pressOf = ({ action }: SandboxAttentionItem, { rebuild, clean }: NeedPresses): Partial<NativeNeed> => {
    if (action === `clean`) {
        return { press: press(`clean`, t(`sandbox.sandboxAttention.cleanBuildOutput`)), pressSays: t(`sandbox.sandboxAttention.cleanBuildOutputDetail`), ...standing(clean) };
    }
    if (action === undefined || rebuild === undefined) {
        return {};
    }
    return {
        press: press(`rebuild`, action === `update` ? t(`sandbox.autoUpdate.updateNow`) : t(`sandbox.words.rebuildNow`)),
        pressSays: t(`sandbox.hostedRebuild.buildMinutesCountAgainst`),
        ...standing(rebuild),
    };
};

/** A row of what the sandbox needs, with the press this page's own menu offers under it. */
export const nativeNeed = (item: SandboxAttentionItem, presses: NeedPresses): NativeNeed => ({
    glyph: ICONS[item.icon],
    ...(item.tone === `warning` ? { tone: item.tone } : {}),
    says: item.message,
    path: nativePath(item.to),
    ...(item.kind === `needs` ? { owed: true } : {}),
    ...pressOf(item, presses),
});

/** Somebody else here now: their face as it is drawn without a picture, and what they are doing. */
export const nativePerson = (member: PresenceMember): NativePerson => {
    const name = member.name ?? member.email;
    return {
        name,
        initials: initialsOf(name) ?? ``,
        hue: identityHue(member.email),
        says: `${presenceActivity(member)}${member.idle ? t(`shell.mobileMenu.away`) : ``}`,
        ...(member.idle ? { idle: true } : {}),
    };
};
