import type { AutomateTrigger } from "@intentic/site-content/automate";
import { ICONS, type IconName } from "@intentic/ui/icons";
import { type Glyph, glyphBody } from "@intentic/ui/glyph";
import type { GlyphName } from "./navIcons";

/** The access map's subjects, named as the app's map names them (`mapWords.ts` GROUP_ICONS, MapNodeButton's marks). */
export type MapGlyphName = "key" | "link" | "folder" | "pencil" | "eye" | "bolt" | "globe" | "desktop" | "wifi" | "sparkles" | "times";

/** People, the screens and machines around a sandbox, and what its agents reach. */
type AroundGlyphName =
    | "user"
    | "users"
    | "browsers"
    | "screen"
    | "mobile"
    | "server"
    | "cloud"
    | "home"
    | "github"
    | "google"
    | "waveform"
    | "lock"
    | "eye-slash"
    | "wrench"
    | "moon"
    | "arrow-down"
    | "arrow-left";

/** Where work runs: the editor's browser, its security explainer's platform, its tunnel's lock and its Capabilities
    (`AREA_ICONS` capabilities). */
type PlaceGlyphName = "browser" | "platform" | "lock" | "capabilities";

/** The docs' scenes of what travels over the network: what is carried, held, checked and sealed. */
export type DocsGlyphName =
    | "paperclip"
    | "issue"
    | "credits"
    | "check"
    | "unlock"
    | "cog"
    | "file"
    | "file-pdf"
    | "database"
    | "search"
    | "send"
    | "shield"
    | "clock"
    | "sort-desc"
    | "list-check";

/** Setting it up (/download/, the picker, Intentic OS): what setup does and costs, and what the app keeps. A sandbox,
    a machine, the screens it is reached from, the command line and the ways out reuse the names above. */
type SetupGlyphName = "download" | "sign-in" | "play" | "check" | "clock" | "disk" | "shield" | "update" | "restart" | "warning" | "keep";

/** The rest of the site's pictures of the product: a feature page's figures, a Discord thread, the extensions page's
    capabilities. A result, a missing thing and an addition are the editor's plus, minus and check. */
type ProductGlyphName = "discord" | "bell" | "plus" | "minus";

/** Intentic OS's screen (/os/): a game's tab, and the sound beside the clock. */
type ScreenGlyphName = "gamepad" | "volume";

/** Diagram content names a subject; the editor owns its drawing. Provider artwork stays outside this map. */
export type DiagramGlyphName =
    | GlyphName
    | AutomateTrigger["icon"]
    | "skip"
    | MapGlyphName
    | AroundGlyphName
    | PlaceGlyphName
    | SetupGlyphName
    | DocsGlyphName
    | ProductGlyphName
    | ScreenGlyphName;

const DIAGRAM_ICONS = {
    agents: "robot",
    integrations: "link",
    automations: "automations",
    approvals: "approvals",
    "self-hosting": "infrastructure",
    // Where it runs: cloud, desktop and server are below; the OS is the app's chip.
    os: "cpu",
    // What can be added to a running sandbox: the app draws a connected phone or watch as one handset.
    phone: "mobile",
    watch: "mobile",
    learn: "book",
    sandbox: "box",
    orchestration: "sitemap",
    guides: "globe",
    blog: "file-edit",
    compare: "flow-columns",
    benchmarks: "usage",
    changelog: "file",
    community: "comments",
    code: "code",
    api: "ports",
    extensions: "extensions",
    // The network extension's own mark in the app (_extensions/network/intentic-extension.json).
    network: "globe",
    branch: "git-branch",
    command: "terminal",
    info: "info-circle",
    arrow: "arrow-right",
    push: "git-branch",
    alert: "exclamation-circle",
    payment: "credit-card",
    email: "envelope",
    message: "comments",
    schedule: "automations",
    skip: "minus",
    // The network (docs): what an agent carries, what a holder keeps, how a reader checks.
    paperclip: "paperclip",
    issue: "issue",
    credits: "usage",
    check: "check",
    unlock: "unlock",
    cog: "cog",
    file: "file",
    "file-pdf": "file-pdf",
    database: "database",
    search: "search",
    send: "send",
    shield: "shield",
    clock: "clock",
    "sort-desc": "sort-desc",
    "list-check": "list-check",
    key: "key",
    link: "link",
    folder: "folder",
    pencil: "pencil",
    eye: "eye",
    bolt: "bolt",
    globe: "globe",
    desktop: "desktop",
    wifi: "wifi",
    sparkles: "sparkles",
    times: "times",
    // The app's access map names its machines the same way: `MACHINE_ICONS`.
    user: "user",
    users: "users",
    browsers: "browsers",
    screen: "screen",
    mobile: "mobile",
    server: "server",
    cloud: "cloud",
    home: "home",
    github: "github",
    google: "google",
    waveform: "waveform",
    lock: "lock",
    "eye-slash": "eye-slash",
    wrench: "wrench",
    moon: "moon",
    "arrow-down": "arrow-down",
    "arrow-left": "arrow-left",
    // Where work runs; `lock` above serves the tunnel too.
    browser: "browsers",
    platform: "server",
    capabilities: "plug",
    // Setting it up; `check`, `clock` and `shield` above serve it too.
    download: "download",
    "sign-in": "sign-in",
    play: "play",
    disk: "database",
    update: "arrow-circle-up",
    restart: "refresh",
    warning: "exclamation-triangle",
    keep: "save",
    // The rest of the product's pictures.
    discord: "discord",
    bell: "bell",
    plus: "plus",
    minus: "minus",
    gamepad: "gamepad",
    volume: "volume-up",
} as const satisfies Record<DiagramGlyphName, IconName>;

export const diagramGlyph = (name: DiagramGlyphName): Glyph => ICONS[DIAGRAM_ICONS[name]];

/** A subject's glyph as an inline `<svg>` string, for markup a component cannot hold (`set:html`, a row the download
    picker builds). `cls` sizes and colours it; `size` gives it pixel width and height. Always decorative: the words
    beside it say what it is. */
export const glyphSvg = (name: DiagramGlyphName, cls = "", size?: number): string =>
    `<svg viewBox="0 0 24 24"${size === undefined ? "" : ` width="${size}" height="${size}"`} class="${cls}" focusable="false" aria-hidden="true">${glyphBody(diagramGlyph(name))}</svg>`;
