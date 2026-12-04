// What i18n-literals reads for a label translated once, where it is defined, instead of when it is read. `t` reads the
// language live at each call, so a `t(…)` that runs at module scope keeps whatever language (and whatever catalogs) the
// app had when the module loaded, and one at the top of a `<script setup>` keeps the one the component mounted in: a
// reader who switches language goes on seeing the old words. A call inside any function, arrow, getter or method runs
// when that is called, which is where a label belongs (a `computed(() => t(…))`, a `label: () => t(…)`).
// Kept apart from the check so its suite can feed it text.

/** A node whose body runs when it is called, not when the code around it is evaluated. */
const deferred = (ts, node) => ts.isFunctionLike(node) || ts.isClassStaticBlockDeclaration(node);

/**
 * Each `t(…)` call in `code` that runs as the code is evaluated, outside every function, as `{ line, text }`, where
 * `line` counts from `firstLine` (the line `code` starts on in its file).
 */
const eagerTranslations = (ts, code, path, firstLine = 1) => {
    const source = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true);
    const found = [];
    const visit = (node) => {
        if (deferred(ts, node)) {
            return;
        }
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === `t`) {
            found.push({ line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + firstLine, text: node.getText(source) });
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
};

/** A single-file component's `<script>` and `<script setup>` blocks, each as `{ content, line }`, `line` where it starts. */
const scriptBlocks = (sfc, source, path) => {
    const { descriptor } = sfc.parse(source, { filename: path });
    return [descriptor.script, descriptor.scriptSetup]
        .filter((block) => block != null)
        .map((block) => ({ content: block.content, line: block.loc.start.line }));
};

/** Each eager `t(…)` in a `.ts` module or a `.vue` component's scripts, by the file's own line numbers. */
export const eagerTranslationsIn = ({ ts, sfc }, source, path) =>
    path.endsWith(`.vue`)
        ? scriptBlocks(sfc, source, path).flatMap(({ content, line }) => eagerTranslations(ts, content, path, line))
        : eagerTranslations(ts, source, path);
