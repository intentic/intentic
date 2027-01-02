// What a package is made of, as the pieces a claim can name: each function, class, constant or declaration at the top of
// a file, under a digest of its own code. Comments, spacing, quotes and trailing commas are not code, and neither is a
// type, which does nothing when it runs.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parsers } from "../../checks/lib/parsers.mjs";
import { kotlinUnits, lexedUnits } from "./lexer.mjs";

const LEXED = /\.(?:blood|rs)$/u;
const PARSED = /\.(?:[cm]?[jt]sx?|vue)$/u;
// A golden or fixture file is a test's too: only what ships is claimed.
const NOT_SHIPPED =
    /\.d\.[cm]?ts$|\.(?:[\w-]+\.)?(?:test|spec|bench)\.|_tests?\.blood$|(?:^|\/)(?:package\.blood|[\w.-]+\.config\.[cm]?[jt]s|tests?|testing|fixtures?|generated|dist|node_modules|target)(?:\/|$)/u;

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

const typescript = () => {
    const loaded = parsers();
    if (loaded === undefined) {
        throw new Error("reading TypeScript needs this checkout's node_modules: run `pnpm install`");
    }
    return loaded;
};

// The tokens of one node. A string is its value, whichever quotes it wears, and each statement's end is marked, since a
// line break alone can end one.
const nodeTokens = (ts, source, root) => {
    const tokens = [];
    const visit = (node) => {
        if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) {
            return;
        }
        if (ts.isStringLiteral(node)) {
            tokens.push(JSON.stringify(node.text));
            return;
        }
        const children = node.getChildren(source);
        if (children.length === 0) {
            const text = node.getText(source);
            if (text !== "" && node.kind !== ts.SyntaxKind.SemicolonToken) {
                tokens.push(text);
            }
            return;
        }
        // `[a, ,]` holds one hole more than `[a, ]`, so a comma after a hole stays.
        const last = children.at(-1);
        const drops =
            node.kind === ts.SyntaxKind.SyntaxList &&
            last.kind === ts.SyntaxKind.CommaToken &&
            children.length > 1 &&
            children.at(-2).kind !== ts.SyntaxKind.OmittedExpression;
        for (const child of drops ? children.slice(0, -1) : children) {
            visit(child);
        }
        if (ts.isStatement(node)) {
            tokens.push(";");
        }
    };
    visit(root);
    return tokens;
};

const isType = (ts, statement) =>
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement) ||
    (ts.isExportDeclaration(statement) && statement.isTypeOnly) ||
    (ts.canHaveModifiers(statement) && (ts.getModifiers(statement) ?? []).some(({ kind }) => kind === ts.SyntaxKind.DeclareKeyword));

const statementName = (ts, source, statement) => {
    if (ts.isVariableStatement(statement)) {
        return statement.declarationList.declarations.map(({ name }) => name.getText(source)).join(",");
    }
    if (ts.isExportDeclaration(statement)) {
        return `export ${statement.moduleSpecifier?.text ?? "names"}`;
    }
    return statement.name?.getText(source) ?? (ts.isExportAssignment(statement) || ts.isFunctionDeclaration(statement) ? "default" : "statement");
};

const parsedUnits = (text, path) => {
    const { ts } = typescript();
    const kind = path.endsWith("x") ? ts.ScriptKind.TSX : undefined;
    const source = ts.createSourceFile(path.endsWith(".vue") ? `${path}.ts` : path, text, ts.ScriptTarget.Latest, true, kind);
    const imports = new Map();
    const units = [];
    for (const statement of source.statements) {
        if (ts.isImportDeclaration(statement)) {
            // Where the module lies is the folder layout's business; which file it is stays.
            const from = statement.moduleSpecifier.text.replace(/^(?:\.{1,2}\/)+(?:.*\/)?/u, "");
            const { name, namedBindings } = statement.importClause ?? {};
            if (name !== undefined) {
                imports.set(name.text, `${from} default`);
            }
            if (namedBindings !== undefined && ts.isNamespaceImport(namedBindings)) {
                imports.set(namedBindings.name.text, `${from} *`);
            }
            for (const each of namedBindings !== undefined && ts.isNamedImports(namedBindings) ? namedBindings.elements : []) {
                imports.set(each.name.text, `${from} ${(each.propertyName ?? each.name).text}`);
            }
        } else if (!isType(ts, statement)) {
            units.push({ name: statementName(ts, source, statement), tokens: nodeTokens(ts, source, statement) });
        }
    }
    return { units, imports };
};

// A component is its script's declarations, its template and each of its style blocks.
const vueUnits = (text, path) => {
    const { descriptor } = typescript().sfc.parse(text, { filename: path, sourceMap: false });
    const scripts = [descriptor.script, descriptor.scriptSetup].filter((block) => block !== null).map((block) => parsedUnits(block.content, path));
    const markup = (name, block) =>
        block === null
            ? []
            : [
                  {
                      name,
                      tokens: block.content
                          .replaceAll(/<!--[\s\S]*?-->/gu, " ")
                          .split(/\s+/u)
                          .filter(Boolean),
                  },
              ];
    return {
        units: [
            ...scripts.flatMap(({ units }) => units),
            ...markup("template", descriptor.template),
            ...descriptor.styles.flatMap((style) => markup("style", style)),
        ],
        imports: new Map(scripts.flatMap(({ imports }) => [...imports])),
    };
};

// A name used twice in one file (two `impl From<…>`, two statements) is told apart by its place among them.
const numbered = (units) => {
    const seen = new Map();
    return units.map((unit) => {
        const count = (seen.get(unit.name) ?? 0) + 1;
        seen.set(unit.name, count);
        return count === 1 ? unit : { ...unit, name: `${unit.name}~${count}` };
    });
};

const wordsIn = (tokens) => new Set(tokens.flatMap((token) => token.match(/[\p{L}\p{N}_$]+/gu) ?? []));

/** The units of one file's `text`: `{ name, digest, size, words }`, `size` in tokens, `words` every name it mentions. */
export const unitsOf = (text, path) => {
    const kotlin = path.endsWith(".kt");
    const { units, imports } = kotlin
        ? kotlinUnits(text)
        : LEXED.test(path)
          ? lexedUnits(text, path.endsWith(".blood"))
          : path.endsWith(".vue")
            ? vueUnits(text, path)
            : parsedUnits(text, path);
    const file = kotlin ? sha256(text) : undefined;
    return numbered(units).map(({ name, tokens }) => {
        const words = wordsIn(tokens);
        const used = [...imports].filter(([each]) => words.has(each)).map(([each, from]) => `${each} = ${from}`);
        return {
            name,
            digest: kotlin ? sha256(`${name}\0${file}`) : sha256([...tokens, "", ...used.toSorted()].join("\0")),
            size: tokens.length,
            words,
        };
    });
};

const git = (root, ...args) => {
    const { status, stdout, stderr } = spawnSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    if (status !== 0) {
        throw new Error(`git ${args[0]}: ${stderr.trim()}`);
    }
    return stdout;
};

/** Whether a path holds code a claim can be about. */
export const isShipped = (path) => {
    if (/(?:^|\/)scripts\//u.test(path) && !/(?:^|\/)src\//u.test(path)) {
        return false;
    }
    if (path.endsWith(".kt")) {
        return !/(?:^|\/)src\/(?:[\w]*[Tt]est[\w]*|testFixtures)\//u.test(path) && !NOT_SHIPPED.test(path);
    }
    return (LEXED.test(path) || PARSED.test(path)) && !NOT_SHIPPED.test(path);
};

/** Every unit of the package at `dir` (a path from `root`), named `<file>#<name>` with the file told from the package. */
export const packageUnits = (root, dir) =>
    git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", dir)
        .split("\0")
        .filter((path) => path !== "" && isShipped(path.slice(dir.length + 1)) && existsSync(join(root, path)))
        .flatMap((path) =>
            unitsOf(readFileSync(join(root, path), "utf8"), path).map((unit) => ({ ...unit, name: `${path.slice(dir.length + 1)}#${unit.name}` })),
        );

/** The digest `<file>` or `<file>#<unit>` has now, the file told from `root`; undefined when there is none. */
export const digestAt = (root, reference) => {
    const [path, name] = reference.split("#");
    if (!existsSync(join(root, path))) {
        return undefined;
    }
    const text = readFileSync(join(root, path), "utf8");
    if (name === undefined) {
        return { sha256: sha256(text) };
    }
    const unit = unitsOf(text, path).find((each) => each.name === name);
    return unit === undefined ? undefined : { tokenSha256: unit.digest };
};
