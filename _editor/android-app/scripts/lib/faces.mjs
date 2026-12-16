// The colours the app's faces are drawn in beyond the roles: a card's paint, the button tiers' plates, the land pill, the
// reader's bubble, a waiting card, the picked plate and its hatch, the scrim and the room's light (ui/Ui.kt draws them).
// Each is read from the web's own CSS: a custom property, or a property of the rule that paints that thing (a button
// tier's plate is only ever written in its rule), so `theme.mjs --check` fails the day the web repaints one. The few the
// web draws no colour for are constants here, each saying where its number comes from. Sanctum is the dark scheme.
import { TRANSPARENT } from "./colour.mjs";
import { evaluate, rule, shadows, stops } from "./css.mjs";

// The kit's button tiers (_editor/ui primeng.css), in the selectors it writes them with.
const KIT_TONE = `.p-button:where(:not(.p-button-secondary, .p-button-info, .p-button-contrast, .p-button-text, .p-button-outlined, .p-button-link))`;
const KIT_ACCENT_DAY = `:root:not([data-mode="dark"]) .p-button:where(:not(.p-button-secondary, .p-button-info, .p-button-contrast, .p-button-text, .p-button-outlined, .p-button-link, .p-button-success, .p-button-warn, .p-button-danger))`;
const KIT_SUCCESS = `.p-button-success`;
const KIT_SUCCESS_DAY = `:root:not([data-mode="dark"]) .p-button-success`;
const KIT_PLATE = `.p-button:where(:not(.p-button-text, .p-button-link, .p-button-outlined))`;
const KIT_BORING = `.p-button-secondary:where(:not(.p-button-text, .p-button-link))`;
// Sanctum's plates (_editor/web skins/sanctum.css): limestone for the accent, basalt for the boring tier, verdigris for
// a committing success.
const SKIN_ACCENT = `[data-skin="sanctum"] .p-button:where(:not(.p-button-secondary, .p-button-info, .p-button-contrast, .p-button-text, .p-button-outlined, .p-button-link, .p-button-danger, .p-button-warn, .p-button-success, .ui-button-loud))`;
const SKIN_BORING_TONE = `[data-skin="sanctum"] .p-button-secondary:where(:not(.p-button-text, .p-button-link))`;
const SKIN_BORING = `[data-skin="sanctum"] .p-button:where(.p-button-secondary, .p-button-danger, .p-button-warn):where(:not(.p-button-text, .p-button-outlined, .p-button-link))`;
const SKIN_SUCCESS = `[data-skin="sanctum"] .p-button.p-button-success:where(:not(.p-button-text, .p-button-outlined, .p-button-link))`;
const SKIN_CARD = `[data-skin="sanctum"] .session-card`;
const SKIN_PROMPT = `[data-skin="sanctum"] .chat-surface`;
// The web's own surfaces (_editor/web styles.css, chat.css).
const BOARD_CARD = `.agents-board .session-card, .ground-canvas .session-card`;
const PROMPT = `.chat-surface`;
const WAITING = `.chat-dock-row[data-dock-tone="ask"]`;
const RUNG = `.composer-effort-seg::before`;

/**
 * `[resourceName, colour]` pairs per scheme, `{ light, dark }`, in the order below. `sheets` holds the CSS texts (kit,
 * skin, web, chat); `values` the root's custom properties per scheme (roles.mjs `schemes`).
 */
export const faceColours = (sheets, values) => {
    const look = (scheme) => {
        const root = values[scheme];
        const lookup = (local) => (name) => local?.get(name) ?? root.get(name);
        // A property of a rule, evaluated with the custom properties that rule sets itself in scope.
        const prop = (css, selector, name) => {
            const found = rule(css, selector);
            const value = found.get(name);
            if (value === undefined) {
                throw new Error(`${selector} sets no ${name}`);
            }
            return { value, lookup: lookup(found) };
        };
        return {
            colour: (text) => evaluate(text, lookup()),
            rule: (css, selector, name, locals) => {
                const { value, lookup: within } = prop(css, selector, name);
                return evaluate(value, locals === undefined ? within : (key) => locals.get(key) ?? within(key));
            },
            // The colour of one layer of a shadow, a rule's or a custom property's.
            shadow: (text, at) => pick(shadows(text, lookup()), at).colour,
            ruleShadow: (css, selector, name, at) => {
                const { value, lookup: within } = prop(css, selector, name);
                return pick(shadows(value, within), at).colour;
            },
            stop: (text, at) => pick(stops(text, lookup()), at).colour,
            ruleStop: (css, selector, name, at) => {
                const { value, lookup: within } = prop(css, selector, name);
                return pick(stops(value, within), at).colour;
            },
        };
    };
    const { kit, skin, web, chat } = sheets;
    const day = look(`light`);
    const night = look(`dark`);
    // The board's card ground (`.agents-board .session-card`): its 145° paint from the high stop to the low one.
    const card = (s, stop) => s.colour(of(web, BOARD_CARD, stop));
    const faces = [
        // A CARD on the board, painted at 145° from its high stop to its low one, with a lit lip along its top. By night the
        // web's board paint (`.agents-board .session-card`) in Sanctum's stone, and Sanctum's ledge. By day the approved
        // mock's: the room's light on the card, near white at its top left, where the web's board paint greys the top
        // stop toward the ink (#f3efec, a hair off the #f5ede7 canvas, so the card's lit corner melted into the room).
        // Its lip is the kit's.
        [`card_face_top`, day.colour(`#fffcfa`), card(night, `--session-card-fill-hi`)],
        [`card_face_bottom`, day.colour(`#faf4ef`), card(night, `--session-card-fill-lo`)],
        [`card_lip`, day.shadow(`var(--ui-lip)`, 0), night.shadow(of(skin, SKIN_CARD, `--card-ledge`), 0)],
        // THE ACCENT TIER: by day the primary tint with the accent's ink, its edge the tone at a fifth; by night limestone.
        // A sheen falls down its top and a shade sits at its foot (the plate's gradient), and a lip lights its top edge.
        [`button_accent`, day.rule(kit, KIT_ACCENT_DAY, `--ui-button-wash`), night.rule(skin, SKIN_ACCENT, `background-color`)],
        [`button_accent_sheen`, TRANSPARENT, night.ruleStop(skin, SKIN_ACCENT, `background-image`, 0)],
        [`button_accent_shade`, TRANSPARENT, night.ruleStop(skin, SKIN_ACCENT, `background-image`, -1)],
        [`button_accent_content`, day.rule(kit, KIT_ACCENT_DAY, `--ui-button-ink`), night.rule(skin, SKIN_ACCENT, `color`)],
        [`button_accent_line`, day.rule(kit, KIT_TONE, `border-color`), night.rule(skin, SKIN_ACCENT, `border-color`)],
        [`button_accent_lip`, day.ruleShadow(kit, KIT_PLATE, `box-shadow`, 0), night.ruleShadow(skin, SKIN_ACCENT, `box-shadow`, 0)],
        // THE BORING TIER: the content at 8% by day; basalt, the stone tinted by the content, by night.
        [`button_boring`, day.rule(kit, KIT_BORING, `background`), night.rule(skin, SKIN_BORING, `background-color`, rule(skin, SKIN_BORING_TONE))],
        [`button_boring_sheen`, TRANSPARENT, night.ruleStop(skin, SKIN_BORING, `background-image`, 0)],
        [`button_boring_content`, day.rule(kit, KIT_BORING, `color`), night.rule(kit, KIT_BORING, `color`)],
        [`button_boring_line`, day.colour(border(kit, KIT_BORING)), night.rule(skin, SKIN_BORING, `border-color`)],
        [`button_boring_lip`, day.ruleShadow(kit, KIT_PLATE, `box-shadow`, 0), night.ruleShadow(skin, SKIN_BORING, `box-shadow`, 0)],
        // LAND NOW is the accent tier in the success tone (CardLandPresses): the success tint with a green edge by day,
        // the verdigris plate with dark ink by night.
        [`land`, day.rule(kit, KIT_SUCCESS_DAY, `--ui-button-wash`), night.rule(skin, SKIN_SUCCESS, `background-color`)],
        [`land_sheen`, TRANSPARENT, night.ruleStop(skin, SKIN_SUCCESS, `background-image`, 0)],
        [`land_shade`, TRANSPARENT, night.ruleStop(skin, SKIN_SUCCESS, `background-image`, -1)],
        [`land_content`, day.rule(kit, KIT_TONE, `color`, rule(kit, KIT_SUCCESS)), night.rule(skin, SKIN_SUCCESS, `color`)],
        [`land_line`, day.rule(kit, KIT_TONE, `border-color`, rule(kit, KIT_SUCCESS)), night.rule(skin, SKIN_SUCCESS, `border-color`)],
        [`land_lip`, day.ruleShadow(kit, KIT_PLATE, `box-shadow`, 0), night.ruleShadow(skin, SKIN_SUCCESS, `box-shadow`, 0)],
        // THE READER'S OWN WORDS: the prompt's fill (its lift, a drop by day and a glint by night, the transcript leaves
        // out: a row there is flat text over the ground).
        [`bubble`, day.rule(chat, PROMPT, `--chat-prompt-fill`), night.rule(skin, SKIN_PROMPT, `--chat-prompt-fill`)],
        // A CARD WAITING ON THE READER (the dock's ask tone), and the hairline the approved mock rings it with, which the
        // web leaves out: the accent's fill at a tenth, `--ask-line` in the mock (#c35500 and #c9a05c at 10%).
        [`ask`, day.rule(chat, WAITING, `--chat-dock-fill`), night.rule(chat, WAITING, `--chat-dock-fill`)],
        [`ask_line`, day.colour(ASK_LINE), night.colour(ASK_LINE)],
        // A PICKED THING IS RAISED: its plate's gradient, the hairline round it, its lip, and the hatch on its face.
        [`raised_top`, day.stop(`var(--ui-raised)`, 0), night.stop(`var(--ui-raised)`, 0)],
        [`raised_bottom`, day.stop(`var(--ui-raised)`, -1), night.stop(`var(--ui-raised)`, -1)],
        [`raised_lip`, day.shadow(`var(--ui-raised-shadow)`, 0), night.shadow(`var(--ui-raised-shadow)`, 0)],
        [`raised_edge`, day.shadow(`var(--ui-raised-shadow)`, 1), night.shadow(`var(--ui-raised-shadow)`, 1)],
        [`hatch`, day.stop(`var(--ui-hatch)`, 0), night.stop(`var(--ui-hatch)`, 0)],
        // A RAISED TRAY'S LIGHT (the composer): the lip along its top and the face falling down from it.
        [`lip`, day.shadow(`var(--ui-lip)`, 0), night.shadow(`var(--ui-lip)`, 0)],
        [`face_sheen`, day.stop(`var(--ui-face)`, 0), night.stop(`var(--ui-face)`, 0)],
        [`scrim`, day.colour(`var(--ui-scrim)`), night.colour(`var(--ui-scrim)`)],
        // THE ROOM'S LIGHT, gold from the window's top left, under everything by night. By day the room is the plain
        // canvas (the web lights its cards, not its ground, and the approved mock's light phone is flat).
        [`room_light`, TRANSPARENT, night.stop(`var(--ui-room-light)`, 0)],
        [`room_light_far`, TRANSPARENT, night.stop(`var(--ui-room-light)`, 1)],
        ...shellFaces(day, night),
        ...rungFaces(day, night, chat),
        ...codeFaces(day, night, chat),
    ];
    return {
        light: faces.map(([name, light]) => [name, light]),
        dark: faces.map(([name, , dark]) => [name, dark]),
    };
};

// THE COMPOSER'S EFFORT RUNGS (chat.css `.composer-effort-seg::before`): an unlit rung, and the brand a lit one is mixed
// from, at half for the weakest and nearly all of it for the strongest (effortScale.ts effortRungFill, which ComposerRungs
// applies per step). Each `[name, day, night]`.
const rungFaces = (day, night, chat) => [
    [`effort_rung`, day.colour(`var(--color-primary-500)`), night.colour(`var(--color-primary-500)`)],
    [`effort_rung_off`, day.rule(chat, RUNG, `background-color`), night.rule(chat, RUNG, `background-color`)],
];

// Redesign area 8 (code blocks): the colours a code token is drawn in by its role (the core's SYNTAX_*), each
// `[name, day, night]`. A block stands on the web's well (the `terminal` role, the mock's `--well`) inside its subtle
// rule (`line_subtle`), which are roles already. Keyword, string, function and number are the approved mock's `.code .k`,
// `.s`, `.f` and `.n`, warm in both looks where the web's light-plus and dark-plus are VS Code's own; the mock leaves the
// rest of a block in the text's ink. A comment, which the mock draws none of, is the web's: chat.css's shell comment,
// light-plus and dark-plus's green.
const codeFaces = (day, night, chat) => [
    [`syntax_keyword`, day.colour(`#a0522d`), night.colour(`#d6a46a`)],
    [`syntax_string`, day.colour(`#2f7d4a`), night.colour(`#9fbe8f`)],
    [`syntax_function`, day.colour(`#2160ab`), night.colour(`#92b3c9`)],
    [`syntax_number`, day.colour(`#9a6500`), night.colour(`#d0b380`)],
    [`syntax_comment`, day.rule(chat, `.sh-comment`, `color`), night.rule(chat, `[data-mode="dark"] .sh-comment`, `color`)],
];

// Redesign area 3 (shell): the bottom bar, a tile's count and a sandbox's logo, each `[name, day, night]`.
const shellFaces = (day, night) => [
    // THE DOCK, the web phone's rail turned along the foot and floated as a pane of frosted glass (shell/Dock.kt): the
    // card's own colour laid over what scrolls under it, which shows through blurred (API 31+); its hairline, darker than
    // the old bar's since it now stands on content; and the lit lip along its top, the kit's `inset 0 1px 0`.
    [`dock`, day.colour(`color-mix(in srgb, var(--color-card) 64%, transparent)`), night.colour(`color-mix(in srgb, var(--color-card) 74%, transparent)`)],
    [`dock_edge`, day.colour(`rgba(74, 56, 30, 0.12)`), night.colour(`rgba(255, 240, 210, 0.09)`)],
    [`dock_lip`, day.colour(`rgba(255, 255, 255, 0.9)`), night.colour(`rgba(255, 246, 228, 0.1)`)],
    // A TILE'S COUNT: the fill's plate with its ink by day; by night the mock's pale gold (`--badge`), which the
    // stone's gold fill read too dark against, with limestone's ink.
    [`badge`, day.colour(`var(--color-primary-fill)`), night.colour(`#dcc48f`)],
    [`badge_content`, day.colour(`var(--color-fill-content)`), night.colour(`#1d160e`)],
    // A SANDBOX'S LOGO with no picture: its letter on white by day, gold on a lifted stone by night (the mock's
    // `--logo-bg` and `--logo-ink`).
    [`logo`, day.colour(`#ffffff`), night.colour(`#2c2722`)],
    [`logo_content`, day.colour(`var(--color-content)`), night.colour(`var(--color-link)`)],
];

const ASK_LINE = `color-mix(in srgb, var(--color-primary-fill) 10%, transparent)`;

const pick = (list, at) => {
    const found = list.at(at);
    if (found === undefined) {
        throw new Error(`no layer ${at} among ${list.length}`);
    }
    return found;
};

// One custom property a rule sets, as raw text, for evaluating in a scheme.
const of = (css, selector, name) => {
    const value = rule(css, selector).get(name);
    if (value === undefined) {
        throw new Error(`${selector} sets no ${name}`);
    }
    return value;
};

// The colour in a `border` shorthand (`1px solid <colour>`).
const border = (css, selector) => {
    const value = of(css, selector, `border`);
    const colour = value.replace(/^\s*[\d.]+px\s+solid\s+/, ``);
    if (colour === value) {
        throw new Error(`${selector}'s border is not "<width> solid <colour>": ${value}`);
    }
    return colour;
};
