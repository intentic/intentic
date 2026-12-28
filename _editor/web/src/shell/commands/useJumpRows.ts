import { iconForEntry, type IconName } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { nameScore } from "@intentic/ui/name-search";
import { basename, parentDir } from "@intentic/ui/path";
import { computed, ref, type Ref } from "vue";
import { useRouter } from "vue-router";
import { rankCommands } from "../../workbench/commands/commandSearch";
import {
    groupJumpRows,
    type JumpGroup,
    type JumpKind,
    type JumpQuery,
    parseJumpQuery,
    type ScoredRow,
    UNSCOPED_CAP,
} from "../../workbench/commands/jumpSearch";
import { formatChord, isApplePlatform } from "../../workbench/commands/keybindings";
import { recentCommandIds, rememberCommand } from "../../workbench/commands/recentCommands";
import { commandLabel, commands, type RegisteredCommand, runCommand } from "../../workbench/commands/useCommands";
import { effectiveKeybinding } from "../../workbench/commands/useKeymap";
import { categoryLabel, SANDBOX, SETTINGS } from "../../workbench/commands/categories";
import { useHubSearch } from "../../workbench/hub/useHubSearch";
import { arriveAt } from "../../workbench/hub/useHubSearchPanel";
import { agentDisplayTitle, agentStandingMeta } from "../../models/agent-status/agentStatus-meta";
import { previewOf } from "../../models/conversations/panel/useChat-strip";
import { sessionIdFrom } from "../../features/agents/fleet/sessionRef";
import { useAgents } from "../../models/fleet/useAgents";
import { useTier } from "../../client/sandbox/useTier";
import { useTerminalDoor } from "../../components/heldPlace";
import { useTerminalsQuery } from "../../models/terminal/terminalsQuery";
import { useTerminalPanel } from "../../models/terminal/useTerminalPanel";
import { openScore } from "../../models/workspace/search/artifactFiles";
import { useFuzzyFiles } from "../../models/workspace/search/useFuzzyFiles";
import { recentFiles } from "../../models/workspace/search/recentFilesStore";
import { useWorkspaceTabs } from "../../models/workspace/tabs/useWorkspaceTabs";
import { here, page } from "../../lib/routes/links";
import { FIND_FLOOR } from "../../models/computer-files/computerFiles";
import { useComputerDoors, useComputerRows } from "./useComputerRows";

// Every source the palette can answer from, as one list of rows: the fleet, the workspace's files, the connected
// computers' (useComputerRows.ts), the sandbox's terminals and the command registry. Each kind ranks its own rows (jumpSearch orders the kinds against each other),
// and each row carries what it takes to draw and to run it, so QuickOpen.vue holds a list and a keyboard and nothing
// about where a row came from.

export interface PaletteRow extends ScoredRow {
    // Unique across kinds: the active row and the scroll map key off it.
    readonly key: string;
    readonly title: string;
    // Dimmed after the title: a file's folder, an agent's standing, what a terminal is running, a command's id.
    readonly detail: string | undefined;
    readonly icon: IconName;
    // Tint for the icon, an agent's status colour; absent draws it muted, as every other kind is.
    readonly tone: string | undefined;
    // Right-aligned chord, for a command bound to one.
    readonly chord: string | undefined;
    // Listed from history rather than matched: open tabs, commands run recently. Heads its own block.
    readonly recent: boolean;
    readonly run: () => void;
}

export interface JumpSection {
    readonly kind: JumpKind;
    readonly heading: string;
    readonly rows: readonly PaletteRow[];
}

// One file as a row: ranked against the query, or listed with a score of 0 when it is an open tab offered below the
// search floor. `remembered` is a match useFuzzyFiles lifted for having been opened recently.
const fileRow = (path: string, text: string, recent: boolean, open: (path: string) => void, remembered = false): PaletteRow => ({
    kind: `file`,
    key: `file:${path}`,
    // Clamped: the score's short-path bonus can exceed 1, which would outrank every other kind by arithmetic.
    score: recent ? 0 : Math.min(1, openScore(text, path) ?? 0),
    remembered,
    title: basename(path),
    detail: parentDir(path),
    icon: iconForEntry(basename(path), `file`, false),
    tone: undefined,
    chord: undefined,
    recent,
    run: () => open(path),
});

const headingOf = (kind: JumpKind, recent: boolean): string => {
    switch (kind) {
        case `agent`:
            return t(`shell.quickOpen.agents`);
        case `file`:
            return recent ? t(`shell.quickOpen.recentlyOpened`) : t(`shared.files`);
        case `computer`:
            return t(`shell.quickOpen.computers`);
        case `terminal`:
            return t(`shell.quickOpen.terminals`);
        default:
            return recent ? t(`shell.quickOpen.recentCommands`) : t(`shell.quickOpen.commands`);
    }
};

// One kind, one heading — except the commands half with nothing typed, which opens on what was run recently and ranks
// the rest below it. Two headings there, and only there: a query has one answer, ranked.
const sectionsOf = (group: JumpGroup<PaletteRow>): readonly JumpSection[] => {
    const recent = group.rows.filter((row) => row.recent);
    if (recent.length === 0 || recent.length === group.rows.length) {
        return [{ kind: group.kind, heading: headingOf(group.kind, recent.length > 0), rows: group.rows }];
    }
    return [
        { kind: group.kind, heading: t(`shell.quickOpen.recentlyUsed`), rows: recent },
        { kind: group.kind, heading: t(`shell.quickOpen.allCommands`), rows: group.rows.slice(recent.length) },
    ];
};

// Commands run recently, in that order, dropped as soon as a query is typed: ranking is a better answer than habit once
// someone has said what they're after. A remembered command whose surface isn't mounted is simply not listed.
const useRecentCommands = (text: Ref<string>) =>
    computed<readonly RegisteredCommand[]>(() =>
        text.value.length > 0
            ? []
            : recentCommandIds.value.flatMap((id) => {
                  const entry = commands.value.find((candidate) => candidate.command === id);
                  return entry === undefined ? [] : [entry];
              }),
    );

// A single setting inside a hub page, found by its own name or the words people use for it (hubSearch.ts), as a
// destination beside the "Sandbox: …" and "Settings: …" pages the registry already holds — which is why the pages
// themselves are left out here. Only once something is typed (the hub search answers nothing to an empty query): a few
// hundred settings in the `>` list would bury the commands it is for. Answers the ranked commands with the settings
// ranked in among them; stable, so a setting and a command that score the same keep the command first.
function useSettingRows(text: Ref<string>) {
    const router = useRouter();
    const { results } = useHubSearch(text);
    const rows = computed<readonly PaletteRow[]>(() =>
        results.value.flatMap((result) =>
            result.setting === undefined
                ? []
                : [
                      {
                          kind: `command`,
                          key: `setting:${result.key}`,
                          score: result.score,
                          title: `${categoryLabel(result.hub === `sandbox` ? SANDBOX : SETTINGS)}: ${result.title}`,
                          detail: result.trail,
                          icon: result.icon,
                          tone: undefined,
                          chord: undefined,
                          recent: false,
                          run: (): void => {
                              void router.push(result.to);
                              arriveAt(result);
                          },
                      },
                  ],
        ),
    );
    return computed(
        () =>
            (ranked: readonly PaletteRow[]): readonly PaletteRow[] =>
                [...ranked, ...rows.value].toSorted((left, right) => right.score - left.score),
    );
}

export function useJumpRows(query: Ref<string>, isOpen: Ref<boolean>) {
    const router = useRouter();
    const { fleet, agentById } = useAgents();
    const { tabs } = useWorkspaceTabs();
    const { sessions } = useTerminalsQuery();
    const { canShip } = useTier();
    const terminalDoor = useTerminalDoor();
    const terminal = useTerminalPanel();
    // Resolved once so command rows render their shortcut in native form (⇧⌘P vs Ctrl+Shift+P).
    const isMac = isApplePlatform();

    const doors = useComputerDoors(isOpen);
    const parsed = computed((): JumpQuery => parseJumpQuery(query.value, doors.value.length > 0));
    const text = computed(() => parsed.value.text);
    const onComputers = computed(() => isOpen.value && parsed.value.kind === `computer`);
    const computers = useComputerRows(doors, text, onComputers);
    const wants = (kind: JumpKind): boolean => parsed.value.kind === undefined || parsed.value.kind === kind;

    const openAgent = (id: string): void => void router.push(here(page.agent(id)));
    // Navigates to the file's workspace URL; useWorkspaceRoute opens it, whichever area we're coming from.
    const openFile = (path: string): void => void router.push(here(page.workspace(path)));

    // A pasted session id takes over the palette; any of its four spellings are accepted (sessionRef). Read off the raw
    // query when unscoped, since one of those spellings is an absolute worktree path.
    const sessionRef = computed(() => {
        if (parsed.value.kind !== undefined && parsed.value.kind !== `agent`) {
            return undefined;
        }
        return sessionIdFrom(parsed.value.kind === undefined ? query.value : text.value, (id) => agentById(id) !== undefined);
    });

    const agentRows = computed<readonly PaletteRow[]>(() => {
        if (!wants(`agent`)) {
            return [];
        }
        return (
            fleet.value
                .flatMap((agent): PaletteRow[] => {
                    const title = agentDisplayTitle(agent, previewOf(agent.id));
                    // The branch stands in for the id: it is the spelling a reader has actually seen (`agent/<id>`).
                    const score = nameScore(title, agent.branch ?? agent.id, text.value);
                    if (score === undefined) {
                        return [];
                    }
                    const meta = agentStandingMeta(agent);
                    return [
                        {
                            kind: `agent`,
                            key: `agent:${agent.id}`,
                            score,
                            title,
                            detail: meta.label,
                            icon: meta.icon,
                            tone: meta.class,
                            chord: undefined,
                            recent: false,
                            run: () => openAgent(agent.id),
                        },
                    ];
                })
                // Stable, so an unqueried palette keeps the fleet's own order: what needs you, then what you touched last.
                .toSorted((left, right) => right.score - left.score)
        );
    });

    // Idle while a session reference is showing, and while the query is scoped to another kind.
    const filesActive = computed(() => isOpen.value && wants(`file`) && sessionRef.value === undefined);
    const { paths: filePaths, floor, searching, pending, truncated, error } = useFuzzyFiles(text, filesActive);
    // Below the search floor the file half lists what is already open, which is the other half of "go to a file".
    const listingTabs = computed(() => text.value.length < floor.value);

    const fileRows = computed<readonly PaletteRow[]>(() => {
        if (!wants(`file`)) {
            return [];
        }
        if (listingTabs.value) {
            return tabs.value.flatMap((tab) => (tab.kind === `file` ? [fileRow(tab.path, text.value, true, openFile)] : []));
        }
        // Every remembered file among the matches is one useFuzzyFiles lifted to the head.
        const remembered = new Set(recentFiles());
        return filePaths.value.map((path) => fileRow(path, text.value, false, openFile, remembered.has(path)));
    });

    const terminalRows = computed<readonly PaletteRow[]>(() => {
        // Terminals are a maintainer's surface, or the organisation's admins' alone: to anyone else the daemon refuses the
        // socket, so there is nothing to offer.
        if (!wants(`terminal`) || !canShip.value || !terminalDoor.value) {
            return [];
        }
        // Unscoped, only the sessions someone keeps — an agent's own shell, a job and a background process are listed
        // when the palette is pointed at terminals and not before, exactly as the panel's strip hides them.
        const kept =
            parsed.value.kind === `terminal`
                ? sessions.value
                : sessions.value.filter((session) => session.kind === `shell` || session.kind === `panel`);
        return kept
            .flatMap((session): PaletteRow[] => {
                const title = session.label ?? session.name;
                const score = nameScore(title, session.name, text.value);
                if (score === undefined) {
                    return [];
                }
                return [
                    {
                        kind: `terminal`,
                        key: `terminal:${session.name}`,
                        score,
                        title,
                        detail: session.command,
                        icon: `code`,
                        tone: session.running ? undefined : `text-subtle`,
                        chord: undefined,
                        recent: false,
                        run: () => terminal.openFocused(session.name),
                    },
                ];
            })
            .toSorted((left, right) => right.score - left.score);
    });

    const recentCommands = useRecentCommands(text);
    const withSettings = useSettingRows(text);

    const commandRow = (entry: RegisteredCommand, recent: boolean): PaletteRow => {
        // The effective chord (override or default), read reactively so a live remap updates the hint.
        const chord = effectiveKeybinding(entry.command, entry.keybinding);
        return {
            kind: `command`,
            key: `command:${entry.command}`,
            score: nameScore(commandLabel(entry), entry.command, text.value) ?? 0,
            title: commandLabel(entry),
            detail: entry.command,
            icon: (entry.icon ?? `chevron-right`) as IconName,
            tone: undefined,
            chord: chord === undefined ? undefined : formatChord(chord, isMac),
            recent,
            run: (): void => {
                // Remembered on the press, not on success: what the reader reached for is the same either way.
                rememberCommand(entry.command);
                runCommand(entry, `palette`);
            },
        };
    };

    const commandRows = computed<readonly PaletteRow[]>(() => {
        if (!wants(`command`)) {
            return [];
        }
        const recent = recentCommands.value;
        // An unqueried palette is a list of the reader's own things — agents, open files, commands they have run — so
        // the registry's alphabetical head is not offered beside them. The `>` scope is where the whole list lives.
        if (parsed.value.kind === undefined && text.value === ``) {
            return recent.map((entry) => commandRow(entry, true));
        }
        const ranked = rankCommands(commands.value, text.value).filter((entry) => !recent.includes(entry));
        return [...recent.map((entry) => commandRow(entry, true)), ...withSettings.value(ranked.map((entry) => commandRow(entry, false)))];
    });

    const sections = computed<readonly JumpSection[]>(() => {
        const id = sessionRef.value;
        if (id !== undefined) {
            // One offer, since a session reference means one thing; the id is echoed so the reader can verify the match.
            const agent = agentById(id);
            return [
                {
                    kind: `agent`,
                    heading: t(`shared.agent`),
                    rows: [
                        {
                            kind: `agent`,
                            key: `agent:${id}`,
                            score: 1,
                            title: agent === undefined ? t(`shell.quickOpen.openAgent`) : agentDisplayTitle(agent, previewOf(agent.id)),
                            detail: id,
                            icon: `robot`,
                            tone: undefined,
                            chord: undefined,
                            recent: false,
                            run: () => openAgent(id),
                        },
                    ],
                },
            ];
        }
        const rows = [...agentRows.value, ...fileRows.value, ...computers.rows.value, ...terminalRows.value, ...commandRows.value];
        return groupJumpRows(rows, parsed.value.kind === undefined ? UNSCOPED_CAP : Number.POSITIVE_INFINITY).flatMap(sectionsOf);
    });

    return {
        parsed,
        sections,
        rows: computed<readonly PaletteRow[]>(() => sections.value.flatMap((section) => section.rows)),
        /** Whether a connected computer can be searched, so the palette offers to. */
        computers: computed(() => doors.value.length > 0),
        // The state of whichever files are asked for, here or on a computer: the sources that can be slow, cut short or refused.
        floor: computed(() => (onComputers.value ? FIND_FLOOR : floor.value)),
        searching: computed(() => (onComputers.value ? computers.searching.value : searching.value)),
        pending: computed(() => (onComputers.value ? computers.pending.value : pending.value)),
        truncated: computed(() => (onComputers.value ? computers.truncated.value : truncated.value)),
        error: computed(() => (onComputers.value ? computers.error.value : error.value)),
    };
}

/**
 * The palette over files alone, for a window with nothing else to jump to (local/LocalFiles.vue: no fleet, no terminals,
 * no command registry, no route to navigate). The same file half as above, each row opened by `open`, and the whole
 * query is the file query: no prefix narrows it, since there is nothing else to narrow to.
 */
export function useFileJumpRows(query: Ref<string>, isOpen: Ref<boolean>, open: (path: string) => void) {
    const { tabs } = useWorkspaceTabs();
    const parsed = computed<JumpQuery>(() => ({ kind: `file`, text: query.value.trim() }));
    const text = computed(() => parsed.value.text);
    const { paths, floor, searching, pending, truncated, error } = useFuzzyFiles(text, isOpen);
    const listingTabs = computed(() => text.value.length < floor.value);
    const rows = computed<readonly PaletteRow[]>(() => {
        const listed = listingTabs.value ? tabs.value.flatMap((tab) => (tab.kind === `file` ? [tab.path] : [])) : paths.value;
        return listed.map((path) => fileRow(path, text.value, listingTabs.value, open));
    });
    const sections = computed<readonly JumpSection[]>(() =>
        rows.value.length === 0 ? [] : [{ kind: `file`, heading: headingOf(`file`, listingTabs.value), rows: rows.value }],
    );
    return { parsed, sections, rows, computers: ref(false), floor, searching, pending, truncated, error };
}
