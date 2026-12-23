# intentic.dev: Landing page blueprint

The page that converts, section by section: selling **intentic-app** (app.intentic.dev). The one
thing sold (a persistent **sandbox** per co-piloted specialized agent, with
any browser as a **window** onto it), the voice rules, the glossary, and the objection bank live in
[messaging.md](messaging.md); roles and pains (P1–P7) in [positioning.md](positioning.md).

**Core thesis (the spine):** your team hands jobs to agents, the agents go on when everyone leaves,
and nothing reaches your tree until you have read it. Every section proves that sentence or answers an
objection to it. It is a **single page**: one continuous scroll, no variants.

## One question per band, one picture per answer (2026-12-22)

**Recorded decision. It supersedes the verb tour (2026-08-09), the building-site drawing (`#build`,
2026-09-14 and 2026-09-15) and the chat-box comparison (`#workspace`, 2026-08-15).** The owner's
complaint: the page opens on the app itself, "then keeps showing boring screenshot after screenshot",
and the visitor has already seen the app. Measured at 1440 wide, the page was 14,348 px and the tour
alone was 5,103 px of it. Its first screenshot was the hero's board a second time.

Every band now has to name the question it answers. No question is answered twice, and each answer has
its own kind of picture:

| Band | The visitor's question | Picture |
| --- | --- | --- |
| `#hero` | What is it? | The app, live |
| `#day` | What would we use it for, and what happens when we leave? | A day in three lanes |
| `#review` | How do I stay in control? | One diff that contradicts the chat |
| `#access` | What does sharing it expose? | The access map |
| `#measured` | Does it waste my plan? | A chart |
| `#economics` | What does it cost? | A roster of plans |
| `#trust` | Who is behind it? | Evidence rows |
| `#faq` | What else could stop me? | Questions |
| `#connect` | Where do I start? | Three doors |

What went, and why:

- **The building site.** It asked a stranger to decode a metaphor whose answer was "your software",
  after the hero had already shown the app. It also carried "Save 38% on tokens", a typed number with no
  source, on a page that measures 42% and 50% further down.
- **The tour.** Four of its stages were a screenshot or a catalogue of something the hero runs live. The
  fifth, the automation drawing, explains a mechanism, so it moved to `/docs/automations/`, beside the
  section it illustrates. What the tour said about jobs, connections and automations is now one drawing
  (`#day`), with a small team in it.
- **"Why a workspace".** Two lists of nouns, a chat box against a workspace. `#review` shows the same
  argument happening once: the chat says it is done, the diff shows the failing test was switched off.
- **"Three steps" and the closing banner.** Three numbered steps explained one path, and the banner was
  the third copy of the hero's two buttons. Both are now the three doors of `#connect`.

**The rules that keep it this way:**

- The app is on the page once, live, in the hero. No band below it carries a screenshot. A capture belongs
  on the docs page that explains it.
- One story runs through the page. The checkout job whose plan waits in the hero is approved in `#day` and
  its diff is read in `#review`. If the demo's story changes, all three change.
- A new band has to name a question in the table that is not answered yet, or replace the band that
  answers it badly.
- The questions come before the ask: `#faq` ("Before you install it") sits above `#connect`.

**Why the spine changed (2026-08-02, do not quietly revert it).** The page used to argue *"everyone
else lets you edit the prompt; we let you edit the environment"*. That is a **reason to believe**, not
a promise: it only lands on a reader already deep in the agent-tooling debate, and it cost four
consecutive bands (`#contrast`, `#anatomy`, `#sandbox`, `#integrations`) restating one abstract point
at four altitudes. Around them sat five more "and also" bands: a Discord teammate, team sharing, a
whole company of agents, a website Visitor chat. Fourteen sections, **16,254 px at 1440 wide, about
eighteen screens**, and the reported effect was exactly what that adds up to: *"individually all
interesting, together I lost track of what the product is."*

So the page now makes one claim and proves it, and the flexibility is **stated once** in a quiet band
near the bottom instead of demonstrated nine times. That band is also the honest framing:
`_extensions/README.md` calls the app *"a lean core + an extension system (the VSCode bet)"*, and
automations, Discord, Slack, IMAP, memory, pipelines and the Visitor chat webchat really are things you
bolt on. Result: **9,592 px, five arguments and one index**, 10,298 px once `#trust` joined it.

**The environment argument did not die: it was demoted.** It rides in the FAQ's "How is this
different from a custom GPT", in the docs' Connections page (the sandbox and its installed tools), and
across `/compare/`. What it no longer
gets is four bands of the landing page.

**Re-centered 2026-08-07 (recorded decision).** The headline claim moved off the IDE frame and onto
what the infrastructure buys (persistence and reach) as the brand line
`Workstation for your agents. / A window for you.` (messaging.md's retired-framing list has the
line it replaced and the reason). This was a re-center, not a re-cut.

**Plain-worded 2026-08-12 (recorded decision, supersedes the 2026-08-07 brand line; its pronoun is in
turn superseded 2026-08-15, below).** The brand line became `You delegate. They work. / You approve.`
Both of the old nouns charged the reader a
translation: "workstation" reads as a desktop PC, and "a window for you" made the buyer a spectator
of a product whose whole stance is that the human approves the plan and reads every diff. The
claim itself did not move: the headline carries the stance and the subhead carries what it leaves
out. Nothing else on the page changed, and the retired-framing list in messaging.md holds the full
reason. (What the subhead carries changed later the same day, see the hero in the section list: it
is visibility now, not scale and persistence.)

**Said what it is 2026-08-15 (recorded decision, supersedes the pronoun and the subhead above).** The
brand line became `You delegate. Agents work. / You approve.`, and the subhead led with the
category: `A workspace for coding agents. Nothing happens out of sight.` The trigger was readers, not
taste: strangers who read the landing page, the About page, the docs and the demo still could not say
what the product was, and the model they built instead came off the nav's loudest words: that
intentic is a place to publish snippets for LLM agents. Two faults, one cause. `They` had no
antecedent anywhere above the fold, so the stance had no subject; and no line in the first screen
named the category, because every candidate had been ruled out for arguing a differentiator too early
(ownership answers a fear, persistence sells the reader's absence, scale was the crowded sentence).
Those rules were right about differentiators and wrong by omission about the category, which is not a
differentiator at all. The claim did not move and no band changed: the headline still carries the
stance, the subhead still carries visibility as its second beat, and the shot underneath is still the
proof. The page title and meta description were re-cut the same way, category first, because a search
result and a pasted link are the two places this product is met with no page around it.

**Economic promise 2026-09-20 (recorded decision, supersedes the 2026-08-15 brand line).** The
brand line is now `More work. Less AI waste. / Same subscriptions.`, and the subhead stays
`A workspace for coding agents.` The stance line had done its job once the category sat in the
subhead; the hero could name what the product buys back instead. Superseded 2026-11-26 by `Shared AI agents.`
(section 1 below); the brand line is the sign-off since. The words are in messaging.md, "The canonical copy".

**Plain words everywhere 2026-08-15 (recorded decision, same pass).** The hero was not the only band
running on slogans, so every section was rewritten to the simplest wording that is still accurate. The
standing rule, which the copy rules above now enforce section by section rather than only in the hero:
**no sentence may lean on a word the reader has not been given.** `#verbs` led with "Run a fleet. Stay
in control." over "Run them, wire them to your systems": two abstractions and a pronoun, a second
screenful with nothing in it to hold; it now says "Run agents. Connect your tools. Read every change."
over "Each agent works in its own worktree, so many can run at once and they won't conflict." Card lines
lost their floating pronouns ("It plans first" became "The agent writes a plan"). `Host` said "hand off
the day-to-day" and now says what that is: move it to a server, invite your team.
`#economics` carries each provider's own brand mark, drawn from `@intentic/constants` so the site and the
app's session labels cannot show different logos. The hero chip "Bring your own agent" became "Works with Claude, Codex and
Grok": the old one assumed the reader knew what an agent was and had one, which was the assumption the
whole first screen was making.

**The ownership ledger is retired 2026-08-15 (recorded decision, same pass).** The band headed "Your
code never leaves your machine" is gone, and `#workspace` has its slot. Three reasons. It answered a
fear the reader had not had yet, a whole screenful before the page asked for anything. Its heading was a
slogan with a qualifier underneath long enough to undo it (the hosted box lives on our provider's disk).
And its argument was already made in full by the trust band's first card, including that qualifier and a
link to the detail, so the page was making its safety case twice and its product case not at all. What
replaced it is the question the hero raises and the page never answered: you approve everything, so what
do you approve *with*. Ownership keeps the hero chip, the economics band, `#trust`, `/where-it-runs/`,
`/privacy` and the FAQ. Do not re-add it as a band.

**Re-cut around the verbs 2026-08-09, retired 2026-12-22.** The four-beat `#loop` and the six-row
`#extend` became one tour (`#verbs`), because the same powers were told three times. The tour then told
most of them a fourth time, as screenshots of what the hero runs live.

**Deliberately not on this page (all of it has a home).** Each surface with its own screens and figures
lives in the docs (Parallel agents, Connections, Automations, Review & land). Also off the page: the
workforce triptych and the company topology (`/docs/autonomous-employees/`, `/docs/reference-architecture/`),
team sharing in detail (`/docs/access/`) and Visitor chat (`/docs/visitor-chat/`). Adding any of those back
as a band is a regression: the band whose question it touches links there instead.

**Deployment is not part of the product (do not re-add).** The monorepo happens to include a
deployment engine, but it is just one of the many tools an agent can run (like `psql`, a headless
browser, or `docker`). It is never a band, a card, a "superpower", a "sidecar", or an FAQ headline on
this page.

**The building site is retired 2026-12-22 (`#build`, `TempleFigure.astro`, `temple.ts`).** It drew what you
bring as stone, agents as a crew and your software as the temple going up. Before that it was a car engine
for a day. The lesson from both: a stranger who has just seen the app does not need a metaphor for it. The
drawing is in git history. The temple photograph behind the first and last screens is untouched.

**The camp lives in the docs, and only there (2026-09-15, recorded decision).** The Machines page (`/docs/machines/`, "One machine, up close") explains
machine, sandbox, agent, role and project as a building camp: the camp is the machine, each bay in it is a
sandbox, each worker is an agent, the board hanging in a bay is the role its workers read, and the buildings
going up beyond the wall are the projects. Until 2026-12-23 a worker stood for a sandbox, which contradicted every
other docs page (agents do the work, the sandbox is where). It was drawn as an octopus for a day — one body whose arms have brains of their own — and
that was a second metaphor, allowed on the argument that a docs reader has already bought the claim and can
afford the switch. The camp stays in the temple photograph's own world of stone and builders. Both directions of
the old mistake are still regressions: do not promote the camp onto this page, which has no room for four
definitions, and do not delete it from the docs as a rule violation. Both halves are read by
`_tools/checks/metaphor-home.mjs`, which finds the picture by its shape rather than its path and refuses a
home page that reaches it, a docs shelf that does not, and a second module defining the same four nouns —
this paragraph stood alone for a day and was edited on the first turn that touched the drawing.

## Where the page lives

- Copy: `_site/site-content/src/landing.ts`, a single `LandingContent` object. Change copy there,
  not in the `.astro` files. There is **no `SITE_VARIANT`, no `/preview` route, and no a/b/c
  variants**: that system is retired. Bands whose words are shared or drawn keep them elsewhere: `#trust`
  in `about.ts`, `#day` in `day.ts`, `#review` in `review-scene.ts`, `#access` in `access-map.ts` and
  `#measured` in `benchmarks.ts`.
- Structure: `_site/site/src/components/Landing.astro` renders the `LandingContent`;
  `_site/site/src/pages/index.astro` is the single entry.
- **The look is the whole site's, not this page's.** The carved-stone treatment: a photographed temple
  wall behind the first screen, engraved serif display type, gold rules and turned corners, lotus
  bullets: was tried out on its own URL first and is now the design system every page here is built
  from: `_site/site/src/styles/global.css` holds the metals, the type tiers and the shared recipes, and
  `styles/home.css` holds only this page's own arrangement. There is no second dress on a second URL any
  more, and there is still **no `SITE_VARIANT`, no `/preview` route, and no a/b/c variants**. A second
  set of **words** is the thing that stays retired.
  Its rules (copy budgets, grounds, materials, glyphs, the Tip, motion, figures, band compositions) are
  written down in [`_site/site/DESIGN.md`](../../_site/site/DESIGN.md), and the components that hold them
  are the kit in `_site/site/src/components/kit/`.
- Meta: title/description come from `_site/site-content/src/page-meta.ts` /
  `_site/site-content/src/site.ts` (ORG_DESCRIPTION): one page, one set of strings.
- Screenshots: `_site/site/src/assets/product/`, all written by one harness:
  `node --experimental-strip-types _tools/e2e/shots/capture.mts` after
  `pnpm --filter @intentic/demo build`. It drives the DEMO build of the real app (the recorded
  "acme-shop" workspace the live demo runs on), so the site, the demo and the shots tell one story and a
  re-shoot needs no database, API or tunnel. Whole surfaces are captured; a page that wants a detail crops
  in CSS.
- The Product menu: `_site/site-content/src/product.ts`, `runOptions` (the four machines) and `addOns`
  (the device apps, extensions). Adding one there gives it a menu row, a footer link and an llms.txt entry.

## Conversion model

- **Primary conversion**: `Get started free` → app.intentic.dev (sign-in with Google or an emailed code). Every scroll
  depth offers a path back to it.
- **Secondary**: `See the source` → github.com/intentic/intentic, the trust-through-transparency
  path. The sandbox + CLI that run on your machine are MIT; this is *not* framed as "the open-source
  engine" or a standalone deploy tool.
- Accuracy rules:
  - The `intentic.dev/connect` one-liner is **sandbox onboarding** shown in-product after sign-in.
    On the landing page it appears on the server door of `#connect`, under "One command, once you have
    signed in": never as a standalone "install intentic" instruction.
  - Requirements stated honestly wherever setup is shown: a machine with Docker (auto-installed
    with confirmation), a Google account or any email address, **no Cloudflare account required**.
  - There are no feature tiers: every sandbox you run yourself, capability and shared workspace is
    included. The one paid thing is a hosted sandbox, and the page must not say "nothing is paid"
    or "no limits" in a way that contradicts `/pricing/` (2026-10-15).
  - The one picture of the app is the app: the hero runs the demo. Every other picture on the page is a
    drawing in the figure grammar, and it draws what happens, never a screen the app doesn't render.

## Page architecture

One page, one continuous scroll, nine bands. Section ids in parens. The question each band answers is in
the table at the top of this file and in the comment that opens `Landing.astro`.

1. **Hero (`#hero`)**: a one-line chip (free and open source, and where it runs: Windows, Linux, the
   browser), the headline `Shared AI agents.` with the shared-agent emblem, a subhead that answers "shared"
   and names the plans it runs on with each provider's mark, two CTAs (the install first, the browser beside
   it), and **one frame running the app itself** (below).

   **The first screen was re-inked (2026-11-26)** after side-by-side reviews preferred openbot.run's on
   reading alone: contrast, a busy background, a subhead that named nothing. The headline is lit ivory
   Lora 500 (was the temple's stone, #ab8c6c), the subhead parchment at reading size, the plate steps back
   so the devatas frame the words instead of standing beside them, and the lotus on the frame throws a warm
   light up the wall and along the frame's top edge. A sans headline over a plain ground with a gold halo
   was built and shown beside it, and rejected: it read as anyone's product. The chip is one line ABOVE
   the headline, not the row of fact chips under the CTAs cut on 2026-09-06.

   The
   subhead **says what the product is**: nothing else above the fold did, and that is precisely what
   readers bounced on. Visibility is shown by the live app, not said; scale is shown by the board a click
   away inside it; persistence lives in the meta description and the FAQ; ownership stays out of the first screen
   (it answers a fear, it does not create a want). (P1, P2, P6)

   **Cut from the fold, and the slots with them (2026-09-06): do not re-add.** The subhead's second beat
   ("Nothing happens out of sight."), a literal restatement line under the subhead, a row of three fact
   chips under the CTAs, and a `finalCta` slot for the closing band. Each had been authored in `landing.ts`
   and then dropped from the page as noise, and the leftover slots were later mistaken for a rendering bug
   and rendered. `landing.ts` now carries no field for any of them.

   **The band is symmetric, because the picture behind it is.** The plate is a framed plaque with a
   devata standing in each outer third and a deliberately empty middle; the copy sits on that middle,
   capped at 44rem, and the product is laid out UNDER it rather than beside it. An off-centre column
   over this art reads as a misprint. The band itself takes no measure: the frame takes its width
   from the window exactly as the plate does, the whole 78rem stack since it went live (an app is read
   at its own size), so the two track each other at every size.

   **The frame is the app, live (2026-10-26), not a slideshow of it.** The stills that cycled here, and the
   press that sent a visitor off to `/demo/`, gave way to the demo running in the hero's own window
   (`landing/live-demo.ts`; the demo's half is `src/embed.ts`), as openbot.run does: the reader clicks into
   the product where they first see it. It opens on the calm board with the checkout agent's chat docked
   beside it, its plan waiting on Approve (2026-11-26; with no chat open, half the frame was an empty
   "Start a conversation" pane). It stands on a poster, `hero-home`, captured from the same `hero`
   recording at the frame's own 1280×720, which is the page's LCP and all a reader without JavaScript gets.
   A wide screen loads the frame once the page is idle and the frame is in view, and swaps it in when the app
   says it has drawn; it is drawn at 1280×720 and scaled to the frame, never below 0.75, so the app's type
   stays readable. Phones, and readers asking for less data, keep the poster until they press it, and get the
   app over the whole window: a phone-sized app inside the page would be a scroll trap. "Full screen" lifts
   the same frame over the page and back without reloading it. The frame is a guest: storage of its own,
   no focus until it is pressed, and it never moves the page's scroll. `prefers-reduced-motion` cuts the
   swap instead of fading it.

   **The bar is furniture inside the plate's frame, and it is the SAME bar on every page.** It is
   transparent everywhere, and what sits behind it is the plate: this page's hero paints its own, and
   every other page gets the same art at the same scale from `PageBackdrop` (veiled below the bar's
   height, so the carved band the bar lives in is untouched and the prose underneath is not fighting a
   devata). Measured, the bar on a docs page differs from the bar here by 0.27 of 255. A cut-down strip
   was tried first and thrown out: re-encoding changed the carving, and an absolutely-positioned overlay
   over the bar swallowed every click in the navigation.

   Its height is `--bar-height` in global.css: a stylesheet value (`clamp(3.4rem, 5.625vw, 7.1rem)`),
   not something a script measures. Pinning the plate to its own 16:9 ratio made the art's scale a
   single term (`width / 1600`) and the carved band is 90 of those units, which is 5.625vw. That is
   the whole reason every page can have this bar: there is nothing left for only this page to compute.
2. **One working day (`#day`)**: the hero's subhead promises three things (build apps, automate routine
   work, organize files), so the drawing has three lanes, in those words. Each lane is a job on a clock:
   who asked for it, what the agent did, who answered. The night is a dark panel with "Nobody is online"
   on it, and two of the bars run through it. That is the claim the page could only say before: the work
   goes on when everyone has left, and another person can pick it up. It also shows, in passing, what
   the retired tour had a stage for: a plan that waits for a yes, a failed build and a schedule starting an
   agent, a phone, Discord, three providers. Under it, the services an agent can use, as marks, and any MCP
   server. The sandbox is named "on a server", because a laptop that sleeps would not do this.
   Words in `day.ts`, figure in `DayFigure.astro`. (P1, P2, P4, P5)
3. **You cannot approve what you cannot read (`#review`)**: the objection the day raises. On the left,
   what a chat box shows: "Done", all tests pass. On the right, the same moment here: the diff, with
   the failing test switched off, and the reply that sends the agent back. The left side is one sentence on
   purpose. Below, what else is on the same screen: its terminal, every other file, the app running, the
   cost. Words in `review-scene.ts`, figure in `ReviewFigure.astro`. (P1, P6)
4. **Who reaches what (`#access`)**: the next objection, for whoever would share it: what do I hand over?
   The access map, one person lit at rest. (P4)
5. **Measured (`#measured`)**: ADEMark's field for a "hi", with the two ratios. Every figure is computed
   from the receipts. (P7)
6. **Economics (`#economics`)**: "intentic is free. Agents use plans you already pay for.", then the nine
   accounts as a row of marks, each with the plan it takes, and a link to `/pricing/`. (P7)
7. **About the creator (`#trust`)**: the last doubt before installing. The page is about to ask a visitor
   to run a container on their own machine and hand it a GitHub token and a database password. The
   creator's name, then rows of evidence (self-hosted, open source, it builds itself) and the sentence
   that says it is new. Copy in `about.ts`, shared with `/about/` so the two cannot drift. (P1, P4)
8. **FAQ (`#faq`)**: see below.
9. **Where should your agents live? (`#connect`)**: the close, on the temple plate. Three doors: this
   computer, our machine in your browser, your server. Each says what it costs, what it starts from (the
   systems, the address, the command) and the one fact that separates them after a page about working
   nights: whether it goes on with the laptop shut. Prices and that fact are read from `runOptions` in
   `product.ts`, so they match `/where-it-runs/`, which the band links to for the four-way comparison. (P3)

### The trust band's rules (they are what keep it from backfiring)

- **Verifiability, not popularity.** No logo wall, no testimonials, no "trusted by N developers". The
  product is weeks old; the honest version of that is a *position*, and card four says so outright. A
  trust section that concedes nothing reads as marketing and takes the other three cards down with it.
- **No slot that can render a zero.** An empty social-proof counter costs more trust than it buys:
  `atlas-protocol.com/about/`, which this band's shape is adapted from, demonstrates it at its own foot
  with "0 TOTAL POPULATION · 0 RECENTLY ACTIVE". Do not add a metric that could be zero or one.
- **The commit numbers are measured, never typed.** `gitStats()` in `_site/astro-integrations` counts
  `agent@intentic.dev`-authored commits at build time: the number changes with every land, and it is
  the strongest asset on the site precisely because it is checkable: *the fleet on this page shipped
  the page*. It refuses shallow clones and falls back to the sentence without a figure rather than
  reporting "1 of 1".
- **Nothing that is not already public** on github.com/radarsu, linkedin.com/in/radarsu or radarsu.com.
- The contact address lives on `/about/` only, split into spans and assembled by script on first
  interaction, so no `\S+@\S+` exists in the served markup.

The objection bank from messaging.md renders as FAQ with FAQPage JSON-LD (kept in sync with
messaging.md, deployment kept out of it), in topic columns (`faqGroups`) of native disclosures.

The FAQ **survived the 2026-08-02 cut almost whole** (only "What are automations?" left, folded into
the `run-a-fleet` answer with a link to the guide that owns it). It is not part of what blurred the
page: a visitor self-selects into a band, the answers carry the arguments the bands no longer make, and
it is the page's only FAQPage-eligible content. Do not trim it for length.

## Product is what a reader can get (2026-12-21)

**Recorded decision: the feature pages are retired (do not quietly bring them back).** From 2026-08 the
Product menu listed four "verbs" (Agent Workspace, Integrations, Automations, Approvals), each with a page
under `/features/`. They were four views of one workspace, not four things anyone chooses between; they
repeated the home page's tour and the docs, and three copies of one claim drifted apart (one said every
agent starts in plan mode). Over 90 days they drew 15 to 75 views each and opened 9 visits between them.

- **Product** now lists what a reader gets: **Run it on** (Cloud sandbox, Desktop app, Your server,
  Intentic OS: `runOptions` in `site-content/src/product.ts`) and **Add to it** (the Android and Wear OS
  apps, the Extensions gallery: `addOns`). The panel's one action is the live demo, which is the workspace
  itself.
- **Each machine has a page of its own** (2026-12-22): `/cloud/`, `/download/`, `/server/` and `/os/`. Until then
  the cloud and the server opened their rows of the `/where-it-runs/` table, which named a price and a button and
  answered nothing else. `/where-it-runs/` compares the four and is reached by "Compare all four" in the footer.
- **What the workspace does** is the home page's `#day` and `#review`, which link the docs pages that explain
  it (Connections, Automations, Review & land).
- **The screens and figures** the feature pages held moved into those docs pages (`DocsShot.astro` frames
  a capture at the prose column's width). The platform-boundary figure was dropped, not moved: "every
  credential stays in your sandbox" is not true as drawn (docs/capabilities, "Where the credentials live").
- **Old addresses** `/features/<verb>/` and `/product/<verb>/` redirect to those docs pages,
  `/features/host/` to `/server/`, and `/features/` to the home page (`_site/site/worker.ts`).

Rules that still hold for the docs' screens:

- **Screenshot-first.** A real screen from the demo build; where a subject has no honest screenshot
  (isolation, an automation's trigger and check), a DIAGRAM, never a mockup.
- **No invented numbers.** Measured numbers have a page of their own, never a number in a hero:
  `/benchmarks/` (ADEMark's token tests beside Claude Code alone, every figure computed from the published
  receipts), which the home page's `#measured` band summarises before "What it costs".
- The demo fixture (`_site/demo/src/fixture/`) is the world every shot is taken in, so enriching it improves
  the public demo and the marketing shots in the same commit.

## The comparison shelf (`/compare/*`)

The second content-driven shelf, and it works the same way: `_site/site-content/src/compare.ts` holds the
five families plus one `ComparePage` per competitor, and `_site/site/src/pages/compare/` renders them with
one hub and one template. Positioning and the rules that keep it honest live in
[positioning.md](positioning.md#competitive-frame); do not re-argue them here.

What is a *layout* decision rather than a positioning one:

- **The hub leads with a jump strip, not an argument.** A visitor arrives wanting to find their tool and
  leave; every page is linkable inside the first viewport, before the two-questions band and before the
  families. The families sit last because their job is to answer for the tools that will never have a page.
- **Nav is one row inside Resources (2026-09-06), not a tab and not a mega-menu.** A tab would introduce a
  field of rivals before the doubt exists; a row is read only by someone who opened the menu looking for
  this kind of page. Its scent line names the field, because "Compare" alone asks the reader to guess
  whether their tool is in there. The footer band stays.
- **The verdict comes before the table.** A reader who stops after "The short answer" has still been told the
  truth; a reader who only scans the table sees the marked rows. Overlap before differences, `pickThem` last
  and at full weight.
- **The table is a real `<table>` that restacks under 48rem**: `data-side` carries the column header down
  into the stacked view, because a three-column table of sentences at 380px is one word per line.
- No screenshots on these pages. They compare products, not surfaces; the product shelf is one click away and
  is where the UI argument is made.

### No pricing band on this page; a pricing page exists (2026-09-06)

The landing page carries no pricing block: the free story is the hero chip, the economics band, the price
line on each door of `#connect` and the FAQ answer "Is any of it paid?", and the `SoftwareApplication` `offers` price "0" says it for
SEO. `/pricing/` and a bar link now exist, reversing the older "no pricing link anywhere" rule: "pricing" is
the highest-intent click on a developer-tool site, and a visitor who finds no link assumes the price is
hidden, not that the product is free. Copy is `site-content/src/pricing.ts`; every figure derives from
`hosted.ts`. The one paid thing is a hosted sandbox.

Reviewed 2026-12-22, on the worry that a pricing link makes intentic look paid: kept in the bar, now with "Free"
beside the label (`note` in `nav.ts`). In the 60 days before, `/pricing/` was the most-read page after the home page
(302 daily visitors), and 44% of home-page visitors outside Poland who opened a second page opened it. Taking
the link away would leave that question unanswered, not unasked.

Note for any auto-improver (`loop.md`): **do not** add a pricing band to the landing page, **do not** delete
the pricing page as a rule violation, and **do not** re-add deployment-engine framing: the deployment engine
is not part of the product.

### No new bands (deliberate: the 2026-08-02 cut)

The third recorded no, and the easiest one to undo by accident. **A capability that deserves attention
belongs on its docs page and, at most, a moment in `#day`; it does not get a band of its own.** Before adding a section, check whether the thing already has a `/docs/*` page: if it does, the honest
move is a link. Fourteen bands is what cost this page its meaning.

**The one carve-out, and its boundary.** `#trust` was added later the same day and is not a breach of
the rule above: the rule governs *capability* creep, and trust is not a capability. A visitor who does
not believe you never reaches the curl command at all, so the band is conversion-critical rather than a
nice-to-have, and it answers a question the page provably was not answering: the founder existed only
in the JSON-LD, told to Google and never to the reader. That is the shape of a legitimate exception:
**an unanswered objection on the path to the CTA, not a feature that wants more room.** A feature never
qualifies. If a future band cannot be described as "the reader will not act until this is answered",
it belongs on a docs page, not on a band of its own.

## Conversion checklist

- [ ] `Get started free` resolves to a working app.intentic.dev sign-in.
- [ ] `See the source` resolves to github.com/intentic/intentic.
- [ ] Every section ends within one viewport of a CTA.
- [ ] The page is still one claim. Read it cold and answer "what is this product?" in one sentence.
- [ ] `#trust` still concedes something, and still shows no number that could be zero.
- [ ] The `#trust` commit figures came from git, not from a paste: check a real `astro build`, not dev.
- [ ] Full-page height at 1440 has not crept back over ~10,000 px (it was 16,254, then 9,592, then 14,348;
  it is ~8,900 after the 2026-12-22 re-cut).
- [ ] Every band answers a question in the table at the top, and no two answer the same one.
- [ ] No screenshot below the hero.
- [ ] The only price on the page is a hosted sandbox's, on its door, and it matches `/pricing/`.
- [ ] `prefers-reduced-motion` respected (`.fade-in` noscript fallback: keep).
- [ ] Lighthouse ≥ 95 perf/SEO/a11y on `/` (static Astro + inlined CSS baseline: keep).
- [ ] Follow-up asset (not launch-blocking): 30–60s screen capture, an agent given a job, its plan
  approved, a diff reviewed and committed.

## Brand note (decision recorded)

The design system's signal color is orange `#d8531c`; keep the cut-metal orange system. The hero
visual and product screenshots must not clash with the page around them.
