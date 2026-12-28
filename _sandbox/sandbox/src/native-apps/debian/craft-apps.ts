import type { AppCategory, AppFact } from "@intentic/sandbox-contract/schemas/native-apps";
import { opt } from "../../opt.js";
import type { SandboxCheck } from "./checked.js";
import { CRAFT_MARKS } from "./craft-marks.js";
import type { CatalogApp } from "./linux-catalog.js";
import { GRIDCRAFT_SHOT, WORDCRAFT_SHOT } from "./shots.js";

/* THE CRAFT APPS (2026-12-27): ArtCraft's suite of open-source desktop apps in Rust, WordCraft for Word documents,
   GridCraft for Excel's and sixteen more, all of them MIT or Apache-2.0 and drawn by one toolkit (egui on wgpu). Debian and
   Flathub carry none, so each installs from its maker's own .deb, which needs nothing this image lacks. All were
   looked up in winget and Homebrew on 2026-12-27; one without an id there is not in it.

   Every one was installed and opened in ghcr.io/intentic/sandbox:stable that day with no network, twice: on an X desktop,
   and as a Wayland window under a sway with no X server, which is how Intentic OS shows an app natively. Then once more on
   an Intentic OS PC, on its Intel UHD 630: they draw with OpenGL, since the image has no Vulkan driver, and seventeen of
   the eighteen opened. PhotoCraft ended at its first start, its own threads locking each other out of OpenGL while it
   built its GPU compositor (github.com/storytold/photocraft/issues/16382), so it is started with the flag its maker gives
   for that, with which it opened there. PhotoCraft, LightCraft and EffectCraft work images out on the CPU over OpenGL.
   With Debian's mesa-vulkan-drivers added all three opened on that PC and PhotoCraft needed no flag: once the image has
   Vulkan, take the flag out.

   Left out: ArtCraft's own launcher, which installs and updates the suite itself, where this sandbox would not know of it
   and a rebuild would lose it. */

type CraftId = keyof typeof CRAFT_MARKS;

interface CraftApp {
    readonly id: CraftId;
    readonly name: string;
    readonly summary: string;
    readonly category: AppCategory;
    // The plate its icon is drawn on, seen at the tile's corners.
    readonly color: string;
    readonly winget?: string;
    readonly brew?: true;
    // What the run saw it do beside opening its window.
    readonly did?: readonly string[];
    readonly untested?: readonly string[];
    readonly note?: string;
    readonly shot?: string;
    // Given to it at every start.
    readonly args?: readonly string[];
}

// Its maker's page calls each of them "in development" or an "early alpha". That is a limit worth knowing before a person's
// own documents go into it, so each says `issues`, the one verdict whose note the Apps view shows, though every run worked.
const EARLY = "Early software, by its maker's own word: keep a copy of any file that matters.";
const ON_THE_CPU = `${EARLY} It works out images on the CPU here, slower than on a graphics card, and says so when it opens.`;

const APPS: readonly CraftApp[] = [
    {
        id: "wordcraft",
        name: "WordCraft",
        summary: "Word processor that reads and writes Word documents",
        category: "office",
        color: "#3B5BDB",
        winget: "ArtCraft.WordCraft",
        brew: true,
        did: ["Edits and saves a Word document"],
        shot: WORDCRAFT_SHOT,
    },
    {
        id: "gridcraft",
        name: "GridCraft",
        summary: "Spreadsheets that open and save Excel files",
        category: "office",
        color: "#1F9D55",
        winget: "ArtCraft.GridCraft",
        brew: true,
        did: ["Opens an Excel file", "Calculates a formula"],
        shot: GRIDCRAFT_SHOT,
    },
    {
        id: "deckcraft",
        name: "DeckCraft",
        summary: "Slide shows that open and save PowerPoint files",
        category: "office",
        color: "#F26B1D",
        winget: "ArtCraft.DeckCraft",
        brew: true,
        did: ["Opens a PowerPoint file"],
        untested: ["Presents a slide show"],
    },
    {
        id: "pdfcraft",
        name: "PdfCraft",
        summary: "Reads, edits, combines, signs and protects PDF files",
        category: "office",
        color: "#B70228",
        winget: "ArtCraft.PdfCraft",
        brew: true,
        did: ["Opens a PDF"],
        untested: ["Edits or signs a PDF"],
    },
    {
        id: "photocraft",
        name: "PhotoCraft",
        summary: "Image editing with layers, masks and brushes",
        category: "design",
        color: "#3E7DE2",
        winget: "ArtCraft.PhotoCraft",
        brew: true,
        did: ["Opens an image"],
        note: ON_THE_CPU,
        args: ["--safe-gpu"],
    },
    {
        id: "lightcraft",
        name: "LightCraft",
        summary: "Photo library that also develops raw files",
        category: "design",
        color: "#F2A516",
        winget: "ArtCraft.LightCraft",
        brew: true,
        did: ["Imports a photo"],
        note: ON_THE_CPU,
    },
    {
        id: "vectorcraft",
        name: "VectorCraft",
        summary: "Vector illustration with a pen tool, artboards and SVG",
        category: "design",
        color: "#CB5946",
        winget: "ArtCraft.VectorCraft",
        brew: true,
        did: ["Opens an SVG"],
    },
    {
        id: "designcraft",
        name: "DesignCraft",
        summary: "Page layout for books, magazines and brochures",
        category: "design",
        color: "#7BB51C",
        winget: "ArtCraft.DesignCraft",
        brew: true,
    },
    {
        id: "figcraft",
        name: "FigCraft",
        summary: "Interface design with components and prototypes",
        category: "design",
        color: "#02DA96",
        winget: "ArtCraft.FigCraft",
        brew: true,
        did: ["Opens an SVG"],
    },
    {
        id: "anicraft",
        name: "AniCraft",
        summary: "2D vector animation on a timeline",
        category: "design",
        color: "#C7B504",
        brew: true,
    },
    {
        id: "texturecraft",
        name: "TextureCraft",
        summary: "Paints materials straight onto 3D models",
        category: "design",
        color: "#C2672B",
        winget: "ArtCraft.TextureCraft",
        brew: true,
        did: ["Opens a 3D model"],
    },
    {
        id: "materialcraft",
        name: "MaterialCraft",
        summary: "Builds materials for 3D models from a graph of nodes",
        category: "design",
        color: "#178A9C",
        winget: "ArtCraft.MaterialCraft",
        brew: true,
    },
    {
        id: "cadcraft",
        name: "CADCraft",
        summary: "2D drafting that opens DXF drawings",
        category: "design",
        color: "#14A2C6",
        winget: "ArtCraft.CadCraft",
        brew: true,
        did: ["Opens a DXF drawing"],
    },
    {
        id: "stencilcraft",
        name: "StencilCraft",
        summary: "Prepares artwork for laser, vinyl and blade cutters",
        category: "design",
        color: "#702387",
        did: ["Opens an SVG"],
    },
    {
        id: "filmcraft",
        name: "FilmCraft",
        summary: "Video editing with colour and effects",
        category: "media",
        color: "#8B5CF6",
        winget: "ArtCraft.FilmCraft",
        brew: true,
        did: ["Imports a video", "Plays sound"],
        untested: ["Exports a video"],
    },
    {
        id: "effectcraft",
        name: "EffectCraft",
        summary: "Motion graphics and visual effects in layers",
        category: "media",
        color: "#E0368F",
        winget: "ArtCraft.EffectCraft",
        brew: true,
    },
    {
        id: "soundcraft",
        name: "SoundCraft",
        summary: "Records, edits and mixes audio and MIDI on many tracks",
        category: "media",
        color: "#14A9C4",
        winget: "ArtCraft.SoundCraft",
        brew: true,
        did: ["Imports a recording", "Plays sound"],
        untested: ["Records from a microphone"],
    },
    {
        id: "craft-anything",
        name: "Craft Anything",
        summary: "Takes websites, apps and files apart to show how they work",
        category: "tools",
        color: "#4E7BFB",
        winget: "ArtCraft.CraftAnything",
        brew: true,
    },
];

export const CRAFT_APPS: readonly CatalogApp[] = APPS.map(({ id, name, summary, category, color, winget, brew, args }) => ({
    id,
    name,
    summary,
    category,
    publisher: "ArtCraft",
    homepage: `https://getartcraft.com/apps/${id}`,
    mark: { color, image: CRAFT_MARKS[id] },
    builds: ["linux", "windows", "macos"],
    packages: { ...opt("winget", winget), ...opt("brew", brew && id) },
    sandbox: { desktop: [`ai.storyteller.${id}`], vendor: id, ...opt("args", args) },
}));

const facts = (labels: readonly string[], state: AppFact["state"]): AppFact[] => labels.map((label) => ({ label, state }));

export const CRAFT_CHECKS: Readonly<Record<string, SandboxCheck>> = Object.fromEntries(
    APPS.map(({ id, did = [], untested = [], note = EARLY, shot }) => [
        id,
        {
            verdict: "issues",
            at: "2026-12-27",
            note,
            facts: [...facts(["Opens its window", ...did], "works"), ...facts(untested, "untested")],
            shots: shot === undefined ? [] : [shot],
        },
    ]),
);
