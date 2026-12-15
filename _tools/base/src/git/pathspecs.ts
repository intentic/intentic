// How the runner (runner.ts) reads and rewrites a git command's arguments before git sees them: which verb they name,
// and the pathspecs after the last `--`.

// First bare, non-flag word in args; not args[0], which is always a flag from GIT_GLOBAL_ARGS (e.g.
// --no-optional-locks).
export const subcommandOf = (args: readonly string[]): string | undefined => {
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index]!;
        // -c and -C each take a separate value token; skip that token too.
        if (arg === "-c" || arg === "-C") {
            index += 1;
            continue;
        }
        if (!arg.startsWith("-")) {
            return arg;
        }
    }
    return undefined;
};

// Filenames after the last `--` get a `:(literal)` prefix so glob characters in real names (`[slug]`) cannot match
// siblings; PLUMBING_PATHS verbs take literal filenames already and are excluded. Two pathspecs are the caller's own
// words, not a name, and pass as written: the tree's top (`:/`) and a selection by attribute (`:(attr:…)`, or
// `:(exclude,attr:…)`), which is how a land leaves out what the repository marks derived.
const PLUMBING_PATHS = new Set(["update-index", "hash-object", "check-ignore", "check-attr"]);
const MAGIC = /^(?::\/|:\((?:exclude,)?attr:[^)]+\))$/;

export const literalPathspecs = (args: readonly string[]): readonly string[] => {
    const separator = args.lastIndexOf("--");
    if (separator === -1 || separator === args.length - 1 || PLUMBING_PATHS.has(subcommandOf(args) ?? "")) {
        return args;
    }
    return [...args.slice(0, separator + 1), ...args.slice(separator + 1).map((path) => (MAGIC.test(path) ? path : `:(literal)${path}`))];
};

// GIT'S ATTRIBUTE RACE (git 2.47.3, 2026-12-15). A worktree diff with an attribute pathspec now and then kills git itself
// ("double free or corruption", "corrupted size vs. prev_size", a segfault): the index preload (core.preloadIndex, on by
// default) matches every entry against the pathspec on several threads at once, and in a sparse checkout each thread
// reads the `.gitattributes` it needs out of the object store, which is not safe to do from two threads. The workspace's
// root repository carries core.sparseCheckout, so 12 of 400 `diff HEAD -- :(attr:merge=derived)` died there, failing
// the Changes panel's scan and a land's commit message ("Couldn't write a commit message"); 0 of 400 with the preload
// off. Off for exactly the commands that name such a pathspec: a diff between two commits never preloads, and a worktree
// diff of the derived files alone ran faster without it (17 ms against 23 ms on intentic).
const ATTRIBUTE_PATHSPEC = /^:\((?:exclude,)?attr:/;

/** Args as the runner hands them to git: pathspecs literal (literalPathspecs), and no preload threads where one selects by attribute. */
export const pathspecArgs = (args: readonly string[]): readonly string[] => {
    const literal = literalPathspecs(args);
    const separator = args.lastIndexOf("--");
    const byAttribute = separator !== -1 && args.slice(separator + 1).some((path) => ATTRIBUTE_PATHSPEC.test(path));
    return byAttribute ? ["-c", "core.preloadIndex=false", ...literal] : literal;
};
