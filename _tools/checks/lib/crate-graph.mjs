// A Rust crate's module graph against its layers (desktop-boundaries.mjs), read by pattern since the checks run
// pre-install: which file names a module of another file, by a path from `crate::`, `super::` or `self::`, by a module it
// declares itself (`mod x;`), or by a name a `use` brought in. Suites (`#[cfg(test)] mod x { … }`, `x/tests.rs`) are not
// what the crate is made of and are left out, as is a path inside a comment or a literal.
import { addEdge } from "./cycle-edges.mjs";
import { layeredSink, layering } from "./layers.mjs";
import { maskedRust } from "./rust-mask.mjs";

/** The end of the block that opens at or after `at`: just past its closing brace. */
const blockEnd = (code, at) => {
    let depth = 0;
    for (let to = code.indexOf("{", at); to !== -1 && to < code.length; to += 1) {
        if (code[to] === "{") {
            depth += 1;
        } else if (code[to] === "}") {
            depth -= 1;
            if (depth === 0) {
                return to + 1;
            }
        }
    }
    return code.length;
};

const SUITE = /#\[cfg\((?:all\()?test\b[^\]]*\]\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+\w+\s*\{/gu;

/** The file's code: prose, literals and the suites in it blanked, every line still its line. */
const codeOf = (text) => {
    let code = maskedRust(text);
    for (const { index, 0: opened } of [...code.matchAll(SUITE)].reverse()) {
        const end = blockEnd(code, index + opened.length - 1);
        code = code.slice(0, index) + code.slice(index, end).replace(/[^\n]/gu, " ") + code.slice(end);
    }
    return code;
};

// `a::{b, c::{d, e as f}}` as the paths it names, `self` being the path before the brace.
const expanded = (tree) => {
    const open = tree.indexOf("{");
    if (open === -1) {
        const [path] = tree.trim().split(/\s+as\s+/u);
        return path === "" ? [] : [path.replace(/\s+/gu, "")];
    }
    const head = tree.slice(0, open).trim();
    const parts = [""];
    let depth = 0;
    for (const char of tree.slice(open + 1, tree.lastIndexOf("}"))) {
        depth += char === "{" ? 1 : char === "}" ? -1 : 0;
        if (char === "," && depth === 0) {
            parts.push("");
        } else {
            parts[parts.length - 1] += char;
        }
    }
    return parts.flatMap((part) => expanded(part)).map((path) => (path === "self" ? head.replace(/::$/u, "") : `${head}${path}`));
};

/** The module a file is (`windows/links` for windows/links.rs, `` for lib.rs), as the crate's paths name it. */
const moduleOf = (path) => path.replace(/\.rs$/u, "").replace(/\/mod$/u, "").replace(/^(?:lib|main)$/u, "");

/**
 * `sources` maps a path under the crate's src to its text. Every name of another module's, once per pair of files and
 * module, as `{ from, to, line }`; `to` is the deepest module the path reaches (`windows/links` for
 * `crate::windows::links::handle_link`).
 */
export const crateImports = (sources) => {
    const modules = new Set([...sources.keys()].map(moduleOf));
    const found = [];
    for (const [file, text] of sources) {
        const code = codeOf(text);
        const here = moduleOf(file);
        const own = new Set([...code.matchAll(/\bmod\s+(\w+)\s*;/gu)].map(([, name]) => name));
        const seen = new Set();
        const reach = (parts, index) => {
            let at = here === "" ? [] : here.split("/");
            let rest = parts;
            if (parts[0] === "crate") {
                at = [];
                rest = parts.slice(1);
            } else if (own.has(parts[0])) {
                rest = parts;
            } else {
                while (rest[0] === "super" || rest[0] === "self") {
                    at = rest[0] === "super" ? at.slice(0, -1) : at;
                    rest = rest.slice(1);
                }
            }
            for (const part of rest) {
                if (!modules.has([...at, part].join("/"))) {
                    break;
                }
                at = [...at, part];
            }
            const to = at.join("/");
            if (to !== here && to !== "" && !seen.has(to)) {
                seen.add(to);
                found.push({ from: here, to, line: code.slice(0, index).split("\n").length });
            }
        };
        const names = own.size === 0 ? "" : `|${[...own].join("|")}`;
        const rest = code.replace(/\b(?:pub(?:\([^)]*\))?\s+)?use\s+([^;]+);/gu, (whole, tree, index) => {
            for (const path of expanded(tree)) {
                const parts = path.split("::");
                if (["crate", "super", "self"].includes(parts[0]) || own.has(parts[0])) {
                    reach(parts, index);
                }
            }
            return whole.replace(/[^\n]/gu, " ");
        });
        for (const { 0: path, index } of rest.matchAll(new RegExp(`(?<![\\w:.])(?:crate|super|self${names})(?:::\\w+)+`, "gu"))) {
            reach(path.split("::"), index);
        }
    }
    return found;
};

/** The crate's imports against `layers` (lib/layers.mjs): upward ones per `from -> to`, and the modules no layer places. */
export const crateLayering = (sources, layers) => {
    const { placeOf } = layering(layers);
    const sink = layeredSink(addEdge);
    const placed = (module) => {
        const place = placeOf(module);
        return { unit: place?.unit ?? module, layer: place?.layer, top: module, path: module };
    };
    const imports = crateImports(sources);
    for (const { from, to, line } of imports) {
        // The crate's root declares and starts them all: it is above every layer, and nothing imports it by path.
        if (from !== "") {
            sink.record(placed(from), placed(to), `${from}.rs:${line}`);
        }
    }
    return { imports, upward: sink.upward, upwardSites: sink.upwardSites, unplaced: sink.unplaced };
};
