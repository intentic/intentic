// The words this repository has retired, and what each became. Read by `_tools/checks/vocabulary.mjs`, which refuses a
// tree that spells one of them again, and by anything else that needs the list as data rather than as prose.
// A word is here because it named more than one idea or had to be taught.
//
// A pattern is the SPELLINGS of the retired word, not the English word itself: `slice` stays legal because
// `Array.prototype.slice` owns it, so what is refused is `SliceSchema`, never `text.slice(0, 5)`.

/** @type {readonly {id: string, pattern: RegExp, became: string, since: string}[]} */
export const RETIRED = [
    {
        id: "slice",
        pattern: /\b(SliceSchema|SlicesListSchema|SliceFolderSchema|SliceIdParamSchema|SandboxSlices|useSlices|SlicePicker|slice-scope)\b/,
        became: "area",
        since: "2026-09-20",
    },
    {
        id: "desk-role",
        pattern: /\b(isDesk|deskFence|useDeskFence|deskPaths|deskAllowedPath|deskless|DeskPicker|DESK_HOME|DESK_ROOTS|deskReach)\b/,
        became: "guest",
        since: "2026-09-21",
    },
    {
        id: "desk-home",
        pattern: /\b(DeskView|DeskTile|DeskPeek|useDesk|useDeskActions|DESK_DIR_ACTIONS|resetDesk|deskGrid|deskLayout|deskOrder|deskResults|showDesk)\b/,
        became: "home",
        since: "2026-09-21",
    },
    {
        // `maker` stays the AUDIENCE (`audience: "maker"`, useAudience().maker); only the product's spellings are refused.
        id: "maker-product",
        pattern:
            /\b(MAKER_VARIANT|MAKER_PATH|MAKER_SHOTS|MAKER_REPOS|MakerLanding|MakerShot|makerLanding|makerEdition|buildMakerAppSchema|makerRoster|makerSessions)\b|[Ii]ntentic [Mm]aker|profile=maker|mode=maker|data-variant="maker"|temple-maker/,
        became: "desk (intentic desk is the product; the audience it serves keeps `maker`)",
        since: "2026-09-24",
    },
    {
        id: "front-desk",
        pattern: /\b(FRONT_DESK|FrontDesk|frontDesk|front-desk|Front Desk|front desk)\b/,
        became: "visitor chat",
        since: "2026-09-21",
    },
    {
        id: "card-persona",
        pattern: /\b(personaCard|reachableCards)\b|wearing this card/,
        became: "role (a persona until 2026-11-18)",
        since: "2026-09-21",
    },
    {
        // The code's names for the card, not the word: the stored and wire spellings an older sandbox or editor still
        // sends (`personas.json`, `personaRouting`, a grant need's `persona`, the Roles organisation section's id) are
        // read on purpose where they are converted.
        id: "persona-role",
        pattern:
            /\b(PersonaSchema|PersonasListSchema|PersonaPowersSchema|PersonasStore|filePersonasStore|personasDocument|usePersonas|turnPersona|TurnPersona|capPersona|PersonaForm|SandboxPersonas|ChatPersonaMenu|BuiltInPersona|personaAllowsCapability|personaHome|personaFence|personaLimits)\b/,
        became: "role",
        since: "2026-11-18",
    },
    {
        // A member's access level, which "role" stopped naming when personas were renamed roles. The useTier note that says
        // what it was called is the one spelling left, in prose.
        id: "member-role-tier",
        pattern: /\b(MemberRoleSchema|MemberRole|GrantedRoleSchema|GrantedRole|roleAtLeast|MEMBER_ROLE_RANK)\b|\buseRole\(/,
        became: "tier (MemberTier, GrantedTier, tierAtLeast, useTier)",
        since: "2026-11-18",
    },
    {
        id: "card-request",
        pattern:
            /\b(CARD_FIELDS|CardField|TranscriptCards|holdsCard|settledCards|cancelledCards|raiseCard|liveCardRun|offer-card|card-status|PermissionCardSchema|PlanCardSchema|QuestionCardSchema|ParkedCardSchema|CardDocumentSchema|planCard|questionCard|permissionCard|browserHelpCard|terminalHelpCard|capabilityOfferCard|paymentOfferCard|credentialOfferCard)\b/,
        became: "request",
        since: "2026-09-21",
    },
    {
        id: "card-catalog",
        pattern: /\b(CatalogCard|contributionCard|connectableCards|cardDiscriminator|contributedCardOf|hostCard|hostCardOf|CapabilityCardParamSchema)\b/,
        became: "catalog entry",
        since: "2026-09-21",
    },
    {
        id: "host-device",
        // `HostConfig` is absent on purpose: it is DOCKER's own inspect key, which the carve-out below already
        // exempts, and matching the bare word renamed five `docker inspect` readers to a key that never exists.
        pattern: /\b(hostContract|HostFacts|HostFactsSchema|HostScopes|HostScopesSchema|HostConfigSchema|hostHandler)\b|host\.contract|host\.handler|kind: "host"|kind === "host"|kind !== "host"|z\.literal\("host"\)|"kind": "host"/,
        became: "device (extension-host, docker host and the `host` ADDRESS field are untouched)",
        since: "2026-09-21",
    },
    {
        id: "anchor-checkpoint",
        pattern: /\b(TurnAnchor|TurnAnchors|turnAnchors|takeSteerAnchors|anchorSteeredMessage|forgetAnchors|anchorWorktree|AnchorDeps|unanchored)\b|agent\/anchors|turn-anchors|steer-anchors|anchor-worktree/,
        became: "checkpoint (the UI-positioning and regex senses of `anchor` are untouched)",
        since: "2026-09-21",
    },
    {
        id: "gate-guard",
        pattern: /\b(CommandGate|CommandGateOptions|createCommandGate|GateSubject|GateOutcome|outboundGate|outboundGateHooks|SigninGate|signinGate)\b|command-gate|outbound-gate/,
        became: "guard, or wall for the sign-in one (the release gate keeps the word)",
        since: "2026-09-21",
    },
    {
        id: "loop-agent",
        pattern: /\b(agentLoopNote|loopKeepsBuildStarted|loop-behind)\b|the background loop|the resident loop|the foreground loop|Loop (stopped|stalled) —/,
        became: "agent or process (the workflows Loop feature keeps the word)",
        since: "2026-09-21",
    },
    {
        id: "seat-rail",
        pattern: /\b(RailSeat|GhostSeat|seatPolicy|SeatPolicy|seatedTiles|railSeats|railSeated|stableSeats|seatedOnlyByVisit|unseated)\b/,
        became: "tile (the account-seat sense of `seat` is untouched)",
        since: "2026-09-21",
    },
    {
        id: "reload-restart",
        // RELOAD IS F5 AND NOTHING ELSE. A reader with a browser open reads "reload" as refreshing the page, so a
        // button that says it while restarting their whole sandbox teaches exactly the wrong reflex. The sandbox
        // restarts; the page reloads. Only the sandbox-restart sense is refused here: `location.reload()`, "reload
        // the page", hot reload, `systemctl daemon-reload` and the extension host's own reload all keep the word.
        pattern:
            /\b(dev-reload|reloadSandbox|reloadOnDevice|reloadCommand|copyReloadCommand)\b|[Rr]eload(ing|s|ed)? (the |this |your |a )?(sandbox|daemon|container)\b|[Ss]andbox reload\b/,
        became: "restart (the PAGE still reloads; hot reload and `systemctl daemon-reload` are untouched)",
        since: "2026-09-22",
    },
    {
        id: "area-shell",
        pattern: /\b(AreaTile|AreaRow|areaReachable|areaIcon|areaBands|areaCommands|shellAreas|extensionAreas|lastAreaPath|FloatingArea|ChatArea)\b|Every area is on the rail|Rail Area/,
        became: "section",
        since: "2026-09-21",
    },
    {
        // A teleport target a surface publishes is a SLOT; `dock` is left to a panel living in the main window rather than
        // floating in its own.
        id: "dock-slot",
        pattern: /\b(dockSlots|chatDock|chatFullDock|chatBarDock|previewDock|terminalDock)\b/,
        became: "slot (panelSlots.ts: chatSlot, chatFullSlot, chatBarSlot, previewSlot, terminalSlot)",
        since: "2026-09-25",
    },
    {
        // The stored `ui-board-dock-*` preference keys are exempt by shape: renaming them would close every open panel.
        id: "status-dock",
        pattern: /\b(StatusDock|AgentsDock|boardDock|defineDockState|DockSegment|DockState|DOCK_MAX_HEIGHT|DOCK_MIN_HEIGHT|DOCK_DEFAULT_HEIGHT)\b|[Ss]tatus dock/,
        became: "status bar (features/agents/status-bar/)",
        since: "2026-09-25",
    },
    {
        // `peek` is left to one idea: a tab opened as a look (Conversation.peek). A hover card is a quick look, and the
        // quick bar no longer unfolds anything: its turns are read on /chat.
        id: "peek-look",
        pattern:
            /\b(HomePeek|homePeek|PicturePeek|picturePeek|PeekBox|peekBox|PeekKind|PeekPlan|peekPlan|peekContent|peekLines|PEEK_LINES|PEEK_BYTES|FilePeek|filePeek|attachmentPeeks?|peekOmitted|peekLead|chatBarPeek)\b|chat-quick-peeking|chat-peeking|chat-peek-(card|turns)|[Bb]ottom strip/,
        became: "quick look (a card a hover raises); `peek` names only a tab opened as a look",
        since: "2026-09-25",
    },
    {
        // A COLOUR IS NOT A STATE. "Main is red" asks a reader to know what the colour stood for; "main's CI fails" says
        // it. Only the CI-status spellings are refused: a colour that is a colour (a token, a palette entry, a terminal
        // code, `color: red`, a red dot, a field's red treatment, Spanish `red`) keeps the word.
        id: "red-green-status",
        pattern:
            /\b(CiMainRed|CiRed|MainRed|RedDecision|mainReds?|ciRed|ciGreen)(?![a-z])|data-main-red|\bmain(?:'s| is| was| stays| stayed)(?: still)? red\b|\b(?:[Ww]ent|[Gg]oes|[Gg]one|[Gg]oing|[Tt]urned) (?:red|green)\b|\b(?:is|was|are|were|stays|stayed) still (?:red|green)\b|\b(?:CI|main|suite|pipeline|build|tree|branch|check|release|deploy|job|run)(?:'s)? (?:is|was|went|goes|turned|turns|stays|stayed|comes back|came back) (?:red|green)\b|\b[Rr]ed (?:runs?|rows?|main|streaks?|builds?|pipelines?|releases?|jobs?|canary|checks?|CI)\b|\b[Gg]reen (?:runs?|pipelines?|builds?|releases?|main|CI)\b|\bCI(?:'s)? (?:red|green)\b|\b[Uu]ntil (?:it's |it is |main is |the suite is )?green\b|\buntil-green\b|\b(?:release|ship|shipping|merge|land) on green\b|\bgreen rate\b/,
        became: "failing / passing: a run, job, check, gate or branch fails or passes, never red or green",
        since: "2026-09-28",
    },
    {
        // A date left for someone to fill in. Every replicate of one task in the 2026-12-04 instruction ablation (9 of 9,
        // whichever instructions it had) dated its change with the day as an X: a day it never looked up.
        id: "placeholder-date",
        pattern: /\b20\d\d-(?:[01]\d|[xX]{2})-(?:[0-3][xX]|[xX]{2})\b/,
        became: "the real date (`date -u +%F`), or no date",
        since: "2026-12-04",
    },
];

/**
 * Every retired spelling this text still carries, as `{id, became, line}` findings: of every entry, or of `entries`
 * alone, which is how a caller that already knows which entries cannot match a text skips them.
 */
export const retiredIn = (text, entries = RETIRED) => {
    const findings = [];
    const lines = text.split("\n");
    for (const entry of entries) {
        const probe = new RegExp(entry.pattern.source);
        for (const [index, line] of lines.entries()) {
            if (probe.test(line)) {
                findings.push({ id: entry.id, became: entry.became, line: index + 1, text: line.trim().slice(0, 120) });
            }
        }
    }
    return findings;
};
