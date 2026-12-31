// WHAT FAILS CI, as distinct from what a check is about. A check's `gate` in manifest.mjs says whether a finding means
// the tree is broken (`code`) or costs its readers (`tidy`), and every hand-run and per-edit caller keeps reading it.
// CI asks a narrower question with `--report` (run.mjs): does this finding stop a product from
// working, being built the same way twice, being released correctly, or being safe? Only the checks below answer yes,
// and only they fail a CI job. Every other check is REPORTED: its findings become warning annotations on the lines they
// name and a block in the job's summary, and the job passes. Measured over main's pushes 2026-10-23..11-05 (222 runs,
// 134 failed, main failing 61% of the time), the first failing job was `quick` 27 times and `preflight` 10, and inside
// them every check that failed was one this list reports: i18n-keys 13, dead-code 7, code-shape 6, layout 3,
// test-programs 3, and seven tidiness rules once or twice each. A failing main on those woke the sandbox's CI fix agent
// for a wording or naming finding, and hid the failures that mattered behind them.
//
// Each id carries its one-line reason. checks-ci.test.mjs holds the two lists to manifest.mjs: every check is in exactly
// one.
export const CI_BLOCKING = {
    "control-chars": "a literal control byte hides text from review (bidi overrides, terminal escapes): a safety question",
    lockfile: "the lockfile must record the manifests, or no install reproduces the tree",
    workflows: "the fork boundary and permission ceilings are what keep a fork's code off the self-hosted fleet",
    "release-notes": "the release body is built from these headings; a mismatch publishes a wrong or empty release",
    "contract-shrink": "an undeclared shrink of the wire contract breaks every client older than the change",
    "remoted-protocol": "an agent that cannot adopt the remoted the release before started ends every open remote terminal at the upgrade",
    engines: "engines.json blessing a version the repo does not pin releases a floor nothing was tested on",
    "system-part": "an undeclared change of the image's system part is a release that running sandboxes switch to without it, or never take",
    "tool-pins": "the image's tool pins disagreeing means two builds of one commit carry different tools",
    "daemon-indexes": "the daemon's generated indexes out of step with their source ship routes and state the code does not have",
    "scripts-kit": "the install scripts' generated regions out of step with their source ship an installer nobody wrote",
    "build-cache": "the image's build-cache contract is what makes an image build reproducible",
    "mirror-roots": "removing a build output an agent turn overlays breaks every live worktree mounted on it",
    "publish-set": "a publish set that is not dependency-closed and ordered releases packages whose dependencies are missing",
    "publish-retry": "which publish failures a release rides out decides whether a half-published release can happen",
    "release-api": "a release script's GitHub write that fails quietly leaves a release half made",
    "quote-splices": "a value spliced into a command between bare quotes is a shell injection",
    "daemon-sync-io": "a blocking call on the daemon's one loop freezes every conversation, terminal and button behind a slow disk",
    "extension-kit": "an extension importing what its engines floor lacks fails to load on the hosts it says it supports",
};

// The reported checks, each with why its finding is not one that should fail main.
export const CI_REPORTED = {
    licences: "a review queue for third-party licences; the reviewed list grows by hand, so it reports until it is clean",
    "test-programs": "a test file's name and budget tier, or a script named over the type checker: hygiene, and the tests themselves still run and gate",
    "ingress-shrink": "reports while it proves itself; the platform's own tests of what older machines send still gate",
    "stored-history": "reports while it proves itself; a released shape that no conversion brings to today's schema already fails the daemon's typecheck",
    "compat-tags": "a dead fallback is code nobody reaches; raising the floor is the change that should delete it, and it says so on that change",
    "state-floor": "a conversion left below the state floor is code no supported sandbox reaches; raising the floor is the change that should delete it, and it says so on that change",
    "daemon-boundaries": "layering and import shape (ratcheted); a cycle that really breaks shows in the build and tests",
    "editor-boundaries": "layering and import shape (ratcheted); a cycle that really breaks shows in the build and tests",
    "desktop-boundaries": "layering and import shape; the app is built the same whichever layer a module names",
    "runtime-deps": "reports until it is proved on main; a production install that lacks a package fails the image smoke",
    "contract-paths": "how a route is spelled, not whether it works",
    "route-literal": "how an address is spelled, not whether it works",
    "crypto-primitives": "a classical primitive outside the suites works today and is a policy debt, charged to the change that adds it",
    i18n: "translation catalog hygiene; a missing translation falls back to English",
    "i18n-keys": "i18n key hygiene: a missing key renders its own path, a wording bug rather than a broken product",
    "reduced-motion": "an accessibility style rule",
    "timing-hazards": "a flake risk in test code, not a broken product; a new one is charged to the change that adds it",
    "product-polling": "an idle cost, not a broken product; a new poll is charged to the change that adds it",
    "process-tiers": "which helper starts a process",
    "view-lifetime": "a write a closing view can lose or repeat; the product works while the view stays open, and a new site is charged to the change that adds it",
    "primitive-tiers": "hand-rolled copies of shared helpers",
    "format-tiers": "which formatter a number goes through",
    "vue-model-names": "how a defineModel is named",
    "i18n-literals": "English typed into a template",
    "time-zones": "how a date or cron is written",
    "doc-map": "documentation structure: the map's limits, and that it names every package and guide",
    "md-links": "documentation links",
    "dead-code": "unused exports and dependencies (ratcheted)",
    "tooltip-words": "hover label wording",
    "row-lines": "a list row's wording",
    folds: "how a fold on the board moves; one drawn by hand opens and shuts all the same",
    "drawn-roles": "one look per role in the editor",
    tailwind: "class-attribute style",
    marks: "icon placement style",
    buttons: "button component choice",
    "app-buttons": "a button of the phone app drawn in another tier than the web's; the press works either way",
    "app-words": "a word the phone app kept after the web dropped it",
    "app-copies": "a copy the phone app carries is a step behind the web; the mobile workflow fails on it",
    "app-wire": "something the daemon says that the phone app has no word for: the app works without it, and a new one is charged to the change that adds it",
    "agent-runs": "which button a press is drawn with; the agent starts either way",
    recipes: "kit recipe usage",
    tones: "colour token usage",
};

/** Whether a failure of check `id` fails a CI job run with `--report`. */
export const blocksCi = (id) => Object.hasOwn(CI_BLOCKING, id);
