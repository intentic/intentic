import type { BlockView } from "@intentic/sandbox-contract/schemas/blocks";
import { t } from "../i18n.js";

// How a block is said on the page: who by the name a person knows them by, and beside it what that name is and where the
// block holds. The daemon's own words for a value ("GitHub account") come with it, one per service, untranslated as the
// service's name is.

/** A service as people write it, from the daemon's id for it. */
const SERVICES: Readonly<Record<string, string>> = { github: `GitHub`, gitlab: `GitLab`, mail: `Mail`, slack: `Slack`, discord: `Discord`, telegram: `Telegram`, whatsapp: `WhatsApp`, webchat: `Visitor chat`, s2s: `Messages` };
const serviceName = (service: string): string => SERVICES[service] ?? service;

// A block's parameters as names people know them by: whom it names, and the places it holds in.
const split = (block: Pick<BlockView, `all`>) => {
    const { place = [], one = [] } = Object.groupBy(block.all, ({ size }) => (size === `place` ? `place` : `one`));
    return { who: one, places: place };
};
const nameOf = ({ shown, value }: BlockView[`all`][number]): string => shown ?? value;

/** Who is blocked: the account, the address, a whole place, or everybody new on a service. */
export const whoOf = (block: Pick<BlockView, `all` | `newcomers`>): string => {
    if (block.newcomers !== undefined) {
        return t(`blocked.newcomers`, { service: serviceName(block.newcomers.service) });
    }
    const { who, places } = split(block);
    return (who.length > 0 ? who : places.slice(0, 1)).map(nameOf).join(` + `);
};

/** What the name is, and the place the block holds in when it holds in one alone. */
export const whatOf = (block: Pick<BlockView, `all`>): string => {
    const { who, places } = split(block);
    const [first = places[0]] = who;
    if (first === undefined) {
        return ``;
    }
    const within = who.length > 0 ? places : places.slice(1);
    return within.length === 0 ? first.what : t(`blocked.within`, { what: first.what, place: within.map(nameOf).join(`, `) });
};

/** The page's filter, read over what the row shows. */
export const blockMatches = (block: BlockView, search: string): boolean => {
    const needle = search.trim().toLowerCase();
    return needle === `` || [whoOf(block), whatOf(block), block.why, block.on?.title ?? ``].some((text) => text.toLowerCase().includes(needle));
};
