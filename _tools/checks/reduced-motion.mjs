// Keep prefers-reduced-motion inside ui/motion so Appearance settings govern it; inspect app, kit and extension sources, excluding tests.
// Ban animate-* and motion-reduce: in app shell, kit and extensions (not web features); request/navigation styles must start no CSS animations.
// Skeletons use the shared SMIL sheen: one timeline for every bar on screen, and a repaint of the bars alone.
import { animationClasses, cssAnimations, motionAskers, motionReduceVariants, skeletonProblems } from "./lib/reduced-motion.mjs";

const EDITOR = /^(?:_editor\/web\/src|_editor\/ui\/src|_extensions\/[^/]+\/src)\//;
const SHELL_KIT_EXTENSIONS = /^(?:_editor\/web\/src\/app|_editor\/ui\/src|_extensions\/[^/]+\/src)\//;
// The one place the OS is asked: choice.ts and loops.ts.
const MOTION_MODULE = "_editor/ui/src/motion/";
// The widget a customer's own page embeds: no Appearance setting reaches it, so the OS is the one to ask.
const EMBEDDED = "_extensions/visitor-chat/src/widget/";
const UTILITIES = "_editor/ui/src/styles/utilities.css";
const REQUEST_DRIVEN = [
    "_editor/ui/src/styles/press.css",
    "_editor/ui/src/styles/file-viewer.css",
    "_editor/web/src/features/workspace/explorer/WorkspaceTree.vue",
];

const CLASSES = `a CSS animation utility in the app shell, the kit or an extension: draw the motion with the kit (<Icon spin>), or keyframes of the component's own that slow under data-motion="reduced"`;
const VARIANTS = `motion-reduce: at a call site: it belongs in utilities.css, where the answer is made once for every component`;
const PLACEHOLDERS = `a request-backed placeholder or effect started as a CSS animation`;

const motionFindings = (text, path) => [
    ...(/\.(?:ts|vue|css)$/.test(path) && !path.startsWith(MOTION_MODULE) && !path.startsWith(EMBEDDED)
        ? motionAskers(text).map(({ line }) => ({ line, why: `` }))
        : []),
    ...(SHELL_KIT_EXTENSIONS.test(path) && /\.(?:ts|vue)$/.test(path)
        ? [
              ...animationClasses(text).map(({ line, match }) => ({ line, why: match, heading: CLASSES })),
              ...motionReduceVariants(text).map(({ line }) => ({ line, why: ``, heading: VARIANTS })),
          ]
        : []),
    ...(path === UTILITIES
        ? skeletonProblems(text).map((why) => ({ index: Math.max(0, text.indexOf(`.skeleton`)), why, heading: PLACEHOLDERS }))
        : []),
    ...(REQUEST_DRIVEN.includes(path)
        ? cssAnimations(text).map(({ line }) => ({ line, why: `starts motion from request or navigation state`, heading: PLACEHOLDERS }))
        : []),
];

export const rules = [
    {
        id: "reduced-motion",
        subjects: (path) => EDITOR.test(path) && !path.endsWith(".test.ts"),
        allow: false,
        find: motionFindings,
        // The rules about a file by its name: one gone from the tree is a rule pointing at nothing.
        whole: (tree) =>
            [UTILITIES, ...REQUEST_DRIVEN]
                .filter((path) => tree.read(path) === undefined)
                .map((path) => ({ path, why: `is no longer in the tree: point the rule at where it moved`, heading: PLACEHOLDERS })),
        heading: `reduced motion asked of the OS outside @intentic/ui/motion, where the Appearance setting cannot reach it: read \`data-motion\` (motion.css) instead`,
    },
];
