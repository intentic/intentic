/* AGENTS ON THIS COMPUTER ITSELF (2026-11-24): a harness the reader already has (Claude Code, Codex), run in the
   window's folder outside every sandbox, with the sandbox's own chat on it (local/agents/). The turns are the app's
   sidecar's to run and serve (_devices/host-agents); the app holds only a first message written for a window before it
   opened. (2026-12-08) It also kept the reader's yes to agents here, asked on a screen of its own before any turn,
   until the owner had that step removed: agents on this computer are simply on. */
export interface LocalAgentsHost {
    /**
     * A first message the app holds for this window's folder (the recovery panel's "Ask an agent on this computer"),
     * handed over once; nothing when none waits, or it was written for another window's folder.
     */
    takeDraft(): Promise<string | undefined>;
    /** Calls `listener` whenever the app says such a message waits for some window; the returned function stops it. */
    onDraft(listener: () => void): () => void;
}
