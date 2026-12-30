# activity

The turns in the Sandbox hub's Agent runs section, under Records beside Security & changes (the audit trail): a read-only record of what woke the agent, which provider calls it made and how each turn went.

```mermaid
flowchart LR
    daemon["Daemon<br/>wakes · turns · outbound calls"] --> log["activity.jsonl<br/>history root"]
    log -->|"GET /activity"| view(["activity"])
    status["Gateway and voice status"] -->|"GET /activity/status"| view
    audit["Audit trail"] -->|"GET /audit"| view
    manifests["Listener manifests"] -->|"GET /extensions"| view
    view --> rail["Source filter"]
    view --> timeline["Episode timeline"]
```

- Runs in the browser, compiled into the web bundle as a first-party extension. It has no backend: the daemon writes the log in [activity-store.ts](../../_sandbox/sandbox/src/activity/activity-store.ts), outside `/work`. An unfenced agent runs as root and can still write it; only the audit trail's forwarded copy is out of its reach. Someone below maintainer sees only the entries of conversations they may see.
- `episodes.ts` folds the event-per-append log into episodes (one turn, message or event) and sources (who set it off: a connection or the owner typing). Pure functions, tested without Vue.
- A connection is named by its listener manifest's automation label (`useSourceNames.ts`, from `GET /extensions`), so a newly installed gateway is named without a release here; only the sources no extension owns (you, a schedule, web chat) carry this extension's own translated words.
- Pages back through the log as far as the chosen time window needs, up to the daemon's prune ceiling. It never polls: the daemon's `activity` push refreshes the feed, and writes to `automations.json` or extension enablement refresh the status.
- An open turn says how many audit records its agent caused while it ran (`RunChanges.vue`, `GET /audit`, maintainers only) and opens them in Security & changes.
- It never badges. The editor's Agent runs section shows it as Turns (`embeds` in `sandboxNav.ts`), beside the safety judge's and privacy shield's records, which stay when this is off.

## Key files

- [src/extension.ts](src/extension.ts) — registers the view on the `sandbox` surface.
- [src/useActivity.ts](src/useActivity.ts) — paged feed query, live status and window coverage.
- [src/episodes.ts](src/episodes.ts) — events to episodes and sources.
- [src/ActivityView.vue](src/ActivityView.vue) — the tab: filters in the URL, source rail, timeline.
- [intentic-extension.json](intentic-extension.json) — the routes it may read and the files that invalidate it.

## Commands

```sh
pnpm --filter @intentic/ext-activity test
```
