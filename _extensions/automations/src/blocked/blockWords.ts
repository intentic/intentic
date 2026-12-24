import type { BlockView } from "@intentic/sandbox-contract/schemas/blocks";
import { t } from "../i18n.js";

// How a block is said on the page: who by the name a person knows them by, and beside it what that name is and where the
// block holds. The daemon's own words for a value ("GitHub account") come with it, one per service, untranslated as the
// service's name is.

/** A service as people write it, from the daemon's id for it. */
const SERVICES: Readonly<Record<string, string>> = { github: `GitHub`, gitlab: `GitLab`, mail: `Mail`, slack: `Slack`, discord: `Discord`, telegram: `Telegram`, whatsapp: `WhatsApp`, webchat: `Visitor chat`, s2s: `Messages` };
const serviceName = (service: string): string => SERVICES[service] ?? service;

/** Who is blocked: the account, the address, or everybody new on a service. */
export const whoOf = (block: Pick<BlockView, `all` | `newcomers`>): string => {
    if (block.newcomers !== undefined) {
        return t(`blocked.newcomers`, { service: serviceName(block.newcomers.service) });
    }
    const [first, ...rest] = [...block.all.filter(({ size }) => size !== `place`), ...block.all.filter(({ size }) => size === `place`)];
    return first === undefined ? `` : [first, ...rest.filter(({ size }) => size !== `place`)].map(({ shown, value }) => shown ?? value).join(` + `);
};

/** What the name is, and the place the block holds in when it holds in one alone. */
export const whatOf = (block: Pick<BlockView, `all`>): string => {
    const [first] = [...block.all.filter(({ size }) => size !== `place`), ...block.all];
    const places = block.all.filter((parameter) => parameter.size === `place` && parameter !== first).map(({ shown, value }) => shown ?? value);
    if (first === undefined) {
        return ``;
    }
    return places.length === 0 ? first.what : t(`blocked.within`, { what: first.what, place: places.join(`, `) });
};

/** The page's filter, read over what the row shows. */
export const blockMatches = (block: BlockView, search: string): boolean => {
    const needle = search.trim().toLowerCase();
    return needle === `` || [whoOf(block), whatOf(block), block.why, block.on?.title ?? ``].some((text) => text.toLowerCase().includes(needle));
};
