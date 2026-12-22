// An extension's manifest names only the @intentic/* packages its imports may reach (lib/extension-deps.mjs, the same
// list as the `_extensions/**` no-restricted-imports override in .oxlintrc.json): a dependency the linter would refuse
// to import is a coupling waiting for its first import, and one a published extension would install beside it. And the
// other way round: outside _extensions only the packages CONSUMERS names may depend on an extension, each only through
// the specifiers it lists.
import { ALLOWED, BUILD_ONLY, CONSUMERS, consumerFindings, manifestFindings, SHIPPED, specifierFindings } from "./lib/extension-deps.mjs";
import { perTree } from "./lib/tree.mjs";
import { readWorkspaceGraph } from "./lib/workspace-graph.mjs";

const MANIFEST = "/package.json";
// Only the manifests pnpm links as members are read: a fixture's or a seed's package.json installs nothing.
const membersOf = perTree((tree) => new Set([...readWorkspaceGraph(tree).packages.values()].map(({ dir }) => dir)));

const CODE = /\.(ts|mts|js|mjs|vue)$/;
// The CONSUMERS package a source file belongs to, when its imports are held to a list.
const hostOf = (path) =>
    CODE.test(path) && !path.includes("/dist/") ? [...CONSUMERS].find(([dir, { specifiers }]) => specifiers !== undefined && path.startsWith(`${dir}/`))?.[1] : undefined;
const shippedFields = Object.keys(ALLOWED).filter((field) => field !== "devDependencies");

const manifestIn = (dir, text) =>
    dir.startsWith("_extensions/")
        ? manifestFindings(text)
        : consumerFindings(text, dir).map((finding) => ({
              ...finding,
              heading: `A package outside _extensions depends on an extension it may not (lib/extension-deps.mjs CONSUMERS): an extension stands on the SDK and nothing stands on it, apart from the web app's bundle (the extensions _extensions/delivery.json marks \`image\`) and the entries CONSUMERS names. Move what both need into the SDK or sandbox-contract, or, if this package really hosts the extension, add it to CONSUMERS with its reason`,
          }));

export const rules = [
    {
        id: "extension-deps",
        subjects: (path) => path.endsWith(MANIFEST) || hostOf(path) !== undefined,
        allow: false,
        crossFile: true,
        find: (text, path, { tree }) => {
            if (path.endsWith(MANIFEST)) {
                const dir = path.slice(0, -MANIFEST.length);
                return membersOf(tree).has(dir) ? manifestIn(dir, text) : [];
            }
            return specifierFindings(text, hostOf(path).specifiers).map((finding) => ({
                ...finding,
                heading: `A host of an extension imports it past the entry it is allowed (lib/extension-deps.mjs CONSUMERS): reach the extension through that entry, or export what is needed from it`,
            }));
        },
        heading: `An extension depends on an @intentic/* package outside the extension SDK (_extensions/README.md): ${shippedFields.join(", ")} may name ${SHIPPED.join(", ")}; devDependencies may add ${BUILD_ONLY.join(", ")}. Reach the rest through the SDK, or move what is needed into one of those packages`,
    },
];
