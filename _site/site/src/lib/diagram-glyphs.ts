import type { AutomateTrigger } from "@intentic/site-content/automate";
import { ICONS, type IconName } from "@intentic/ui/icons";
import type { Glyph } from "@intentic/ui/glyph";
import type { GlyphName } from "./navIcons";

/** The access map's subjects, named as the app's map names them (`mapWords.ts` GROUP_ICONS, MapNodeButton's marks). */
export type MapGlyphName = "key" | "link" | "folder" | "pencil" | "eye" | "bolt" | "globe" | "desktop" | "wifi" | "sparkles" | "times";

/** Diagram content names a subject; the editor owns its drawing. Provider artwork stays outside this map. */
export type DiagramGlyphName = GlyphName | AutomateTrigger["icon"] | "skip" | MapGlyphName;

const DIAGRAM_ICONS = {
    agents: "robot",
    integrations: "link",
    automations: "automations",
    approvals: "approvals",
    "self-hosting": "infrastructure",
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
} as const satisfies Record<DiagramGlyphName, IconName>;

export const diagramGlyph = (name: DiagramGlyphName): Glyph => ICONS[DIAGRAM_ICONS[name]];
