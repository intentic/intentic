// The look this build wears, for the pages: what BaseLayout puts in the head and which screenshots a page ships.
import lookSheet from "../../styles/look.css?raw";
import { lookColour, lookScheme, lookTokens, type Scheme, type Worn, wornLooks } from "./look";

const files = import.meta.glob<string>("../../styles/looks/*.css", { eager: true, query: "?raw", import: "default" });
const sheets = Object.fromEntries(Object.entries(files).map(([path, css]) => [path.replace(/^.*\/([\w-]+)\.css$/u, "$1"), css]));

export interface SiteLook extends Worn {
    readonly scheme: Scheme;
    /** The canvas, for a browser's own bars. */
    readonly themeColour: string;
}

export const SITE_LOOKS: readonly SiteLook[] = wornLooks(lookSheet).map((worn) => ({
    ...worn,
    scheme: lookScheme(worn.look, sheets),
    themeColour: lookColour(lookTokens(worn.look, sheets), "--color-canvas"),
}));

/** The cuts of a look's picture (scripts/plate-art.mjs) and the window each is for, as the looks' stylesheets ask for them. */
export const PLATE_CUTS = [
    { cut: "phone", media: "(width <= 48rem)" },
    { cut: "wide", media: "(width > 48rem)" },
] as const;
