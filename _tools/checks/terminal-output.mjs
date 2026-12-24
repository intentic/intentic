// Everything a person sees in a terminal from intentic draws through one of two renderers: _hosts/ic/src/ui.blood for
// `ic` (ui.rs for the Rust ic of Intel Macs), _devices/local-agent/src/ui.ts for `intentic-machine` (both held to one layout fixture). A `println!` or a
// `process.stdout.write` beside them is a line in its own voice, which is how fifteen commands came to look like
// fifteen unrelated scripts. The rules are docs/ops/cli-output-protocol.md. Machine output (a --json document, a marker
// line a parser reads) is a right reason to write directly: say so with `// allow(terminal-output): <reason>`.

// Which files speak to a person, how each prints directly, and what in it is not printing to a person.
const SOURCES = [
    {
        about: `ic`,
        matches: (path) => path.startsWith(`_hosts/ic/src/`) && path.endsWith(`.blood`),
        // The renderer itself, and answer.blood, which stands in for the standard output of a run asked with --json.
        exempt: (path) => /^_hosts\/ic\/src\/(?:ui(?:\.blood|\/)|answer\.blood$)/.test(path) || path.endsWith(`_tests.blood`),
        print: /\bStdio\.(?:e?print(?:ln)?|write_(?:out|err)\w*)\s*\(/g,
        body: (text) => text,
    },
    {
        about: `ic for Intel Macs`,
        matches: (path) => path.startsWith(`_hosts/ic/src/`) && path.endsWith(`.rs`),
        // The renderer itself, and main.rs, which only defines the crate's println!/eprintln! (rerouted under --json).
        exempt: (path) => path === `_hosts/ic/src/ui.rs` || path === `_hosts/ic/src/main.rs` || /(^|\/)tests?(\.rs|\/)/.test(path),
        print: /\b(?:e?println!|e?print!)\s*\(/g,
        // ic keeps its unit tests in a trailing `#[cfg(test)] mod tests { … }`, which may print what it likes. Only an
        // inline module ends the body: a `#[cfg(test)] mod helpers;` declaration near the top is not the tests.
        body: (text) => {
            const at = text.search(/^#\[cfg\(test\)\]\s*\n\s*mod\s+\w+\s*\{/m);
            return at === -1 ? text : text.slice(0, at);
        },
    },
    {
        about: `intentic-machine`,
        matches: (path) => path.startsWith(`_devices/machine/src/`) && /\.[cm]?ts$/.test(path),
        exempt: (path) => /\.(test|spec|bench)\.[cm]?ts$/.test(path) || /(^|\/)(tests?|fixtures?)\//.test(path) || path.endsWith(`.d.ts`),
        print: /\b(?:console\.(?:log|error|warn|info)|(?:this\.)?process\.(?:stdout|stderr)\.write)\s*\(/g,
        body: (text) => text,
    },
];

const sourceOf = (path) => SOURCES.find((candidate) => candidate.matches(path));

const directPrints = (text, path) => {
    const { body, print } = sourceOf(path);
    return [...body(text).matchAll(print)].map((match) => ({ index: match.index, why: `prints directly instead of through the renderer` }));
};

export const rules = [
    {
        id: "terminal-output",
        subjects: (path) => sourceOf(path)?.exempt(path) === false,
        find: directPrints,
        heading: `a new line printed beside the renderer: draw it through ui.blood / ui.ts (docs/ops/cli-output-protocol.md), or, for machine output, say why with // allow(terminal-output): <reason>`,
    },
];
