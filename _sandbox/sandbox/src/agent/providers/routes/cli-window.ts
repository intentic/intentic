/** The widest window Claude Code is told of: the CLI's own round figure for its 1M models. */
export const CLI_WIDE_WINDOW = 1_000_000;

/**
 * A model's window as Claude Code is told it. Said for every model whose window is known: the CLI (2.1.353) takes a model
 * it does not know for a 1M one, and would fill a smaller one past what its vendor accepts before it compacted.
 */
export const windowEnv = (window: number | undefined): Record<string, string> => {
    if (window === undefined) {
        return {};
    }
    return window < CLI_WIDE_WINDOW
        ? { CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(window) }
        : { CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(CLI_WIDE_WINDOW), CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(CLI_WIDE_WINDOW) };
};
