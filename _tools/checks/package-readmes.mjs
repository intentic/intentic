// Every package (a directory with a package.json, Cargo.toml, pyproject.toml or go.mod, found the way
// `intentic-docs validate` finds them: lib/readme-packages.mjs) has a README.md with an H1 and a lead sentence under
// it, the package's one-liner wherever it is named, and is short enough to be read whole. Its Key files links are md-links's to resolve.
import { manifestsOf, packageOf, PAGE_MAX_WORDS, readmeProblem } from "./lib/readme-packages.mjs";

const WHY = {
    missing: "has no README.md: every package is documented by its own",
    "no-h1": "has a README.md with no `# H1`: the heading names the package",
    "no-lead": "has a README.md with no lead sentence under its H1: that sentence is the package's one-liner",
    long: `has a README.md past ${PAGE_MAX_WORDS} words: cut it to what the code cannot say for itself, and do not move the rest to another page`,
};
const README = "/README.md";

export const rules = [
    {
        id: "package-readmes",
        // A package is judged by its manifest, which a change to its README brings.
        subjects: (path) => packageOf(path) !== undefined,
        brings: (path, tree) => (path.endsWith(README) ? manifestsOf(path.slice(0, -README.length)).filter((manifest) => tree.read(manifest) !== undefined) : []),
        allow: false,
        crossFile: true,
        find: (_text, path, { tree }) => {
            const dir = packageOf(path);
            const first = manifestsOf(dir).find((manifest) => tree.read(manifest) !== undefined);
            const problem = first === path ? readmeProblem(tree.read(`${dir}${README}`)) : undefined;
            return problem === undefined ? [] : [{ path: `${dir}${README}`, why: `${dir} ${WHY[problem]}` }];
        },
        heading: "a package's README.md is missing, says nothing about it, or is too long to be read",
    },
];
