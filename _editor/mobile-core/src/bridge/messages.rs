//! Every shape that crosses the bridge as JSON. typeshare reads this file to write the app's Kotlin (and Swift) types,
//! so a field is added here and nowhere else. Ids are 32-bit: typeshare refuses 64-bit integers, which JSON numbers
//! cannot carry exactly in every language it targets.

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

/// What the core needs to start: where the platform and the web editor live.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    /// The platform API, `https://api.intentic.dev`.
    pub api_url: String,
    /// The web editor, `https://app.intentic.dev`: what the shared WebView loads.
    pub web_url: String,
    /// This app's WebAuthn origin, `android:apk-key-hash:<base64url(sha256(signing certificate))>`, which a daemon
    /// admits for the editor's passkeys once the editor's asset links list the certificate. Absent, passkeys are off.
    #[serde(default)]
    pub passkey_origin: Option<String>,
    /// 32 random bytes, base64, that seal the sessions the store keeps. The app keeps them wrapped by a key in the
    /// Android Keystore and unwraps them for each start, so the store on disk is useless without this device's
    /// Keystore.
    pub secret_key: String,
}

/// What the app asks the core to do. Each call is numbered; its answer comes back as [`Event::Reply`].
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", content = "content")]
// A request is made once per tap and dropped once handled: `Send`'s options being larger than the rest costs nothing.
#[allow(clippy::large_enum_variant)]
pub enum Request {
    /// Answered with the same text: proves the round trip, and is what the bridge benchmark times.
    Ping {
        echo: String,
    },
    /// Mails a six-digit sign-in code to `email`.
    SendEmailCode {
        email: String,
    },
    SignInWithEmailCode {
        email: String,
        code: String,
    },
    /// A Google ID token from Credential Manager, minted for the web client id.
    #[serde(rename_all = "camelCase")]
    SignInWithGoogle {
        id_token: String,
    },
    /// The answer to [`Event::GoogleTokenWanted`]: a fresh Google ID token for the signed-in account, got without
    /// showing anything, or absent when Google would not give one silently. Sandboxes waiting on it connect with it.
    #[serde(rename_all = "camelCase")]
    GoogleToken {
        id_token: Option<String>,
    },
    /// Finishes a sign-in made in the browser: the handoff the `intentic://` link carried and the PKCE verifier the
    /// app kept when it opened the browser.
    RedeemHandoff {
        handoff: String,
        verifier: String,
    },
    SignOut,
    /// Reads the sandboxes again from the platform.
    RefreshSandboxes,
    /// Makes `sandbox` (the platform's id for it) the one the board shows, and connects to it.
    OpenSandbox {
        sandbox: String,
    },
    /// Shows `agent`'s conversation: its kept rows at once, then its newest page, then its live run as it streams.
    /// Rows are read with `Core.rowCount` and `Core.row` as [`Event::Rows`] says they changed.
    OpenConversation {
        agent: String,
    },
    /// Stops following `agent`'s conversation and lets its rows go.
    CloseConversation {
        agent: String,
    },
    /// Reads the page of rows above the first one shown.
    OlderRows {
        agent: String,
    },
    /// Sends a message: into `agent`'s conversation, or a new one when `agent` is absent (the answer names it). It
    /// shows in the conversation at once and is kept until the daemon takes it, so a send made offline goes out when
    /// the sandbox is back.
    Send {
        agent: Option<String>,
        text: String,
        /// Files already uploaded, as workspace paths ([`Request::Upload`]).
        attachments: Vec<String>,
        /// A fork's first send: the conversation it was cut from (area 4, conversation chrome).
        #[serde(default, rename = "forkOf")]
        fork_of: Option<ForkOf>,
        /// Every choice the composer made for this message: model, where it runs, when it goes.
        #[serde(default)]
        options: SendOptions,
    },
    /// Stops `agent`'s running turn.
    Stop {
        agent: String,
    },
    /// Answers the card a turn is parked on. `sandbox` absent means the open one; named, it answers in that sandbox
    /// with no conversation open, from a core a notification started too (redesign area 2). The card's ask on the
    /// board clears at once, and comes back if the daemon refuses the answer. Failed with code `SECRET_NOT_KEPT`, and nothing
    /// answered, when a secret in it could not be stored.
    Answer {
        answer: CardAnswer,
        #[serde(default)]
        sandbox: Option<String>,
    },
    // Area 1 (board & navigation): acting on agents by id, from the board and the conversation alike. Each answers
    // Done or Failed; the board itself follows from the roster the daemon publishes, and from the write's own answer
    // at once.
    /// Puts conversations away: their work is committed to their branches and kept. Failed with code
    /// `ARCHIVE_REFUSED` (the daemon's reason as the message) when none moved, `NOTHING_TO_ARCHIVE` when none could.
    Archive {
        agents: Vec<String>,
    },
    /// Brings archived conversations back to the board: the archive's Restore, and an archive's Undo.
    Restore {
        agents: Vec<String>,
    },
    /// Retitles a conversation (1 to 80 characters).
    Rename {
        agent: String,
        title: String,
    },
    /// Has the next message of a conversation kept for good open a new topic, where this reader may (`SessionFacts.topics`): its
    /// messages stay, and the agent is told nothing of them.
    NewTopic {
        agent: String,
    },
    /// Merges a conversation's work into the workspace; answered with [`Outcome::LandRefused`] when the daemon applied nothing.
    /// `sandbox` absent means the open one; named, it lands there with nothing open (redesign area 2: a notification's Land).
    Land {
        agent: String,
        #[serde(default)]
        sandbox: Option<String>,
    },
    /// Puts the signed-in person's emoji on a conversation, or takes it back.
    React {
        agent: String,
        emoji: String,
        on: bool,
    },
    /// Marks conversations so their permission cards (and their subagents') are approved without asking, or takes
    /// the mark off.
    AutoApprove {
        agents: Vec<String>,
        on: bool,
    },
    /// Stops a conversation's turn, its workflow runs and every agent below it: [`Outcome::FamilyStopped`].
    StopFamily {
        agent: String,
    },
    /// Disarms every outside condition a conversation watches, or `watch` alone.
    StopWatching {
        agent: String,
        watch: Option<String>,
    },
    /// What was said, searched in the live fleet and the archive together (two characters at least):
    /// [`Outcome::AgentHits`].
    #[serde(rename_all = "camelCase")]
    SearchAgents {
        query: String,
        match_case: bool,
    },
    /// The open sandbox's archive, newest first: [`Outcome::Cards`].
    ArchivedAgents,
    /// Deletes every archived conversation for good, everybody's: branch, words and history.
    PurgeArchive,
    /// This phone's FCM token, new or rotated: registered on the platform's relay and subscribed on each sandbox.
    RegisterPush {
        token: String,
    },
    /// What a notification said: `sandbox` and `tag` are what the relay's FCM message carried. Answered with
    /// [`Outcome::Notification`], whose words are absent when the daemon no longer has them.
    Notification {
        sandbox: String,
        tag: String,
    },
    /// What the shared WebView needs to be signed in as this app is: the platform's session cookie, and the open (or
    /// named) sandbox's daemon session for the page's `intenticEmbed.adoptSession`. Answered with
    /// [`Outcome::WebSession`]. These are credentials: the app hands them to its own WebView and nowhere else.
    WebSession {
        sandbox: Option<String>,
    },
    /// What Credential Manager needs to sign in to `sandbox` with a passkey, or to add one when `register`: answered
    /// with [`Outcome::PasskeyOptions`].
    PasskeyOptions {
        sandbox: String,
        register: bool,
    },
    /// Credential Manager's answer (`authenticationResponseJson`, or `registrationResponseJson` when `register`),
    /// which the daemon turns into a session; the link then connects.
    PasskeyResponse {
        sandbox: String,
        register: bool,
        json: String,
    },
    /// The app came into sight (`true`) or left it. Out of sight the core closes the sandbox's live stream, which
    /// would otherwise count the person present and hold back their notifications.
    Visible {
        visible: bool,
    },
    // Area 4 (conversation chrome): the session sheet, the strips and the dock over the composer, message actions.
    /// What the header, the session sheet and the strips over the composer say about `agent`, read from the open
    /// sandbox's roster as it last came: answered with [`Outcome::SessionFacts`], `facts` absent for an agent the roster
    /// does not hold (a draft).
    SessionFacts {
        agent: String,
    },
    /// The open sandbox's own answers for a conversation that gives none, which the session sheet's toggles and a new
    /// agent's landing show: answered with [`Outcome::SessionDefaults`].
    SessionDefaults,
    /// Whether `agent`'s finished work lands by itself; absent clears its own answer, so it follows the sandbox's.
    #[serde(rename_all = "camelCase")]
    SetAutoLand {
        agent: String,
        auto_land: Option<bool>,
    },
    /// Whether `agent`'s turns go ahead with their own recommendation; absent follows its starter or the guardrails.
    SetProceed {
        agent: String,
        proceed: Option<bool>,
    },
    /// How much of `agent` reaches this person; absent goes back to the default.
    Notify {
        agent: String,
        level: Option<NotifyLevel>,
    },
    /// Whether this person is told of `agent`'s next ending, once, whatever else is running.
    TellWhenDone {
        agent: String,
        on: bool,
    },
    /// Throws `agent`'s work away: its working copies, its branches and its entry.
    Discard {
        agent: String,
    },
    /// Asks somebody who may land `agent`'s work to, for a reader who may not.
    RequestLand {
        agent: String,
    },
    /// Ends `job`, a command `agent` left running past its own call.
    StopJob {
        agent: String,
        job: String,
    },
    /// Answers what `agent`'s last reply left for the person (`SessionFacts.left`) with one message that sets each answer beside
    /// what it answers. What was only turned down comes off the record and sends nothing: answered with [`Outcome::Sent`] or
    /// Done. Failed with code `SECRET_NOT_KEPT`, and nothing sent or taken off, when a secret in it could not be stored.
    AnswerLeft {
        agent: String,
        /// Those answered; a question left out is said to have none yet, and an offer left out stays on offer.
        answers: Vec<LeftAnswer>,
        /// The composer's words, which go after the answers in the one message, so of the questions only the answered are in it;
        /// with a note a message always goes.
        #[serde(default)]
        note: Option<String>,
        /// The files staged with the note.
        #[serde(default)]
        attachments: Vec<String>,
        /// The composer's choices for the message, where there is one.
        #[serde(default)]
        options: SendOptions,
    },
    /// Carries `agent` on from where its last turn stopped: a turn the sandbox holds runs again as it was, else the
    /// agent is told to continue. Nothing of the person's is added.
    Continue {
        agent: String,
    },
    /// Sends what is booked in `agent` now, ahead of its time (`Booked`): that booking alone, every other keeping its own.
    SendBooked {
        agent: String,
    },
    /// The messages of `agent` no turn has taken yet, in the order they go: answered with [`Outcome::Waiting`]. Read from
    /// what is held here, so it answers with no connection.
    Waiting {
        agent: String,
    },
    /// The agents a message to `agent` can be booked to wait for: answered with [`Outcome::WaitTargets`], from the roster as
    /// it last came. No `agent` for a new conversation's first.
    WaitTargets {
        agent: Option<String>,
    },
    /// What the next message to `agent` starts from: answered with [`Outcome::NextMessage`].
    NextMessage {
        agent: String,
    },
    /// Tells the sandbox what `agent`'s next turn goes on, whoever starts it, and moves its waiting messages there: `options`'
    /// provider, loop, model, effort and account. Taken, the board says it ([`BoardCard::picked`]); refused, it goes with the
    /// next message, which names it.
    Pick {
        agent: String,
        options: SendOptions,
    },
    /// Sends the waiting messages `ids` of `agent` now, whatever they wait for ([`WaitingWhy`]). What the sandbox holds
    /// goes to `options`' provider, model, effort and account where it names a provider, else as it was sent.
    SendWaiting {
        agent: String,
        ids: Vec<String>,
        #[serde(default)]
        options: SendOptions,
    },
    /// Takes waiting message `id` back. A person's words go into `agent`'s composer ([`Event::Draft`]), ahead of what it
    /// holds; anything else is gone. Answered with [`Outcome::TakenBack`].
    TakeBack {
        agent: String,
        id: String,
    },
    /// Books the waiting messages `ids` of `agent` for another moment.
    BookWaiting {
        agent: String,
        ids: Vec<String>,
        booking: Booking,
    },
    /// Books a [`Request::Continue`] of `agent`.
    BookContinue {
        agent: String,
        booking: Booking,
    },
    /// What waits on a person in `agent`'s open conversation, oldest first: answered with [`Outcome::Asks`].
    Asks {
        agent: String,
    },
    /// What a long press on row `index` of `agent`'s open conversation offers: answered with
    /// [`Outcome::MessageActions`], absent for a row that is not there.
    MessageActions {
        agent: String,
        index: u32,
    },
    /// Goes back to `message_id` (a person's message): the files as they stood then, every later message dropped, and
    /// the rows read again. Refused while a turn runs.
    #[serde(rename_all = "camelCase")]
    Rewind {
        agent: String,
        message_id: String,
    },
    /// Reports a message to the people who run intentic: `text` is its words as the reader saw them
    /// ([`MessageActions::speech`]), cut to what the platform takes.
    ReportMessage {
        reason: ReportReason,
        text: String,
    },
    // Area 4 (conversation chrome), previews only.
    /// Debug builds and the bench only: adds a pending card of each kind to `agent`'s open conversation (the fixture's),
    /// so the dock over the composer can be looked at without a sandbox.
    FixtureAsks {
        agent: String,
    },
    // Area 3, the composer: what its pickers list, a file to attach, and the draft kept per conversation.
    /// The models a message can go to here, by provider, with the accounts that pay for each and how full their plans
    /// are. Answered with [`Outcome::Models`].
    Models,
    /// The account the sandbox would run a message on `provider` and `model` on, were it sent now naming none. Answered with
    /// [`Outcome::PlacedOn`].
    PlacedOn {
        provider: String,
        model: Option<String>,
    },
    /// This sandbox's runners, the other computers a new conversation can run on. Answered with [`Outcome::Runners`].
    Runners,
    /// Whether a new conversation on `provider` and its loop had better start on another computer now, this one being
    /// busy. Answered with [`Outcome::StartElsewhere`].
    StartElsewhere {
        provider: String,
        harness: Option<String>,
    },
    /// The roles a turn can act as. Answered with [`Outcome::Roles`].
    Roles,
    /// Every repository's branches, newest first, for a new conversation's "Start from". Answered with
    /// [`Outcome::Branches`].
    Branches,
    /// Workspace files whose names match `query` (two characters or more), for `@`. Answered with [`Outcome::Files`].
    FindFiles {
        query: String,
    },
    /// The `/` commands `provider`'s agent publishes (Claude when absent). Answered with [`Outcome::Commands`].
    Commands {
        provider: Option<String>,
    },
    /// Copies `file` (a path in the app's own storage, which the core reads and leaves where it is) into the open
    /// sandbox's workspace as `name`, for the next message. Answered with [`Outcome::Uploaded`].
    Upload {
        file: String,
        name: String,
    },
    /// Keeps what the composer holds for `agent`'s conversation (a new one when absent), here and in the sandbox, so
    /// every device of the person's shows it. `was`: what the box held when it was last kept or read, which says what
    /// was changed when the words moved elsewhere meanwhile. Words that end up other than `words` come back as
    /// [`Event::Draft`].
    KeepDraft {
        agent: Option<String>,
        was: DraftWords,
        words: DraftWords,
    },
    /// The unsent words held for `agent`, or for a new conversation. Answered with [`Outcome::Draft`].
    Draft {
        agent: Option<String>,
    },
    /// Keeps the New agent box's words as a draft on its own ([`Event::Drafts`]) and empties the box: `was` and `words`
    /// as [`Request::KeepDraft`]'s, so nothing typed since is left behind.
    ParkDraft {
        was: DraftWords,
        words: DraftWords,
    },
    /// The New agent box holds the draft that will open `agent` from now on, and whatever it held becomes one on its
    /// own. Answered with [`Outcome::Draft`], the words it holds then.
    TakeDraft {
        agent: String,
    },
    /// Whether a new conversation here can be private, and whether it starts so. Answered with [`Outcome::Seal`].
    Seal,
    /// Debug builds and the bench only: holds `agent`'s conversation as the spike's fixture (`json`, the contents of
    /// `_editor/mobile-core/fixtures/soft-deletes.json`) inflated to `rows` rows, with no sandbox. When `stream_ms`
    /// is above 0, the fixture's turn then streams in for that long, starting `stream_delay_ms` later, as live rows.
    #[serde(rename_all = "camelCase")]
    OpenFixture {
        agent: String,
        json: String,
        rows: u32,
        stream_ms: u32,
        stream_delay_ms: u32,
    },
    // Transcript rows (the parity work's area 2): a press on a row's fold, the settings every row reads, and the
    // specimen transcript the bench draws.
    /// Opens or folds part `part` of row `index` of `agent`'s conversation: a press on a `SPAN_PRESS` whose action is
    /// `ACT_FOLD`, its value the part. Said back as the [`Event::Rows`] that redraws the row.
    Fold {
        agent: String,
        index: u32,
        part: u32,
    },
    /// What every row reads: the language it is worded in (a BCP 47 tag; English for one the web has no catalog for),
    /// whether every run shows its steps rather than folding them ("Always show steps"), and the phone's offset from
    /// UTC in minutes, for a row's clock. Every open conversation is drawn again when one of them changed.
    #[serde(rename_all = "camelCase")]
    RowSettings {
        locale: String,
        show_steps: bool,
        utc_offset_minutes: i32,
    },
    /// Debug builds and the bench only: holds `agent`'s conversation as `json`, a JSON list of transcript rows (the
    /// core's `fixtures/specimen.json`), finished and with no sandbox.
    OpenSpecimen {
        agent: String,
        json: String,
    },
    // Redesign area 2 (core): the reads and writes the bottom bar, the board's answers, the answer sheet, the
    // notifications and the sandbox sheet need.
    /// Everything `agent` waits on a person for, oldest first, without opening its conversation: answered with
    /// [`Outcome::Asks`]. `sandbox` absent means the open one; named, it reads that sandbox with its kept session (or
    /// one minted for it), from a core a notification started too. Read from the conversation's open rows when it is
    /// open, else from the daemon (its live run, else its newest turn); an [`AskCard`]'s `index` then counts from that
    /// run's first row.
    PendingAsks {
        agent: String,
        #[serde(default)]
        sandbox: Option<String>,
    },
    /// The board or the sandbox sheet came on screen (`true`) or left it. While it is on screen and the app is in
    /// sight, every other sandbox is asked what waits there once, then every 45 s ([`Event::Waiting`]).
    WatchSandboxes {
        on: bool,
    },
    // Redesign area 3 (shell): the account sheet's read.
    /// How many sandboxes this account deleted can still come back (`GET /rpc/sandbox/trash`, those whose recovery
    /// window is open): answered with [`Outcome::Deleted`]. The account sheet's "Recently deleted" row shows it.
    DeletedSandboxes,
    // Redesign area 7 (notifications): what a notification reads and says in a sandbox with nothing open, from a core
    // a notification started too.
    /// `agent`'s card in `sandbox`, read fresh from its daemon (`GET /agents/{id}`), for a notification to offer what
    /// the card would (Land on work ready to land): answered with [`Outcome::Card`].
    NotifyCard {
        sandbox: String,
        agent: String,
    },
    /// A notification's Reply that answers no card: `text` goes to `agent` in `sandbox` as a message. Answered with
    /// [`Outcome::Sent`]; nothing is kept to go later, so a failure says so at once.
    NotifyMessage {
        sandbox: String,
        agent: String,
        text: String,
    },
    /// Decline, pressed on a live call ringing this phone: turns `call` away in `sandbox` for everyone there, so it stops
    /// ringing on their every device. Answered with [`Outcome::Done`], also when the call was over already.
    DeclineCall {
        sandbox: String,
        call: String,
    },
    // Redesign area 3b (shell): the board's moon.
    /// Says the owner is leaving the open sandbox (`leaving`), or is still there after all, as the web board's moon does
    /// (`BoardAway.vue`): `whenAway` read fresh and written back with `leftAt` set to now or taken out. Answered with
    /// [`Outcome::Done`]; [`BarCounts::when_away`] says it again at once.
    Leave {
        leaving: bool,
    },
}

// Area 3, the composer: what a message carries beside its words, and what its pickers list.

/// What a message carries beside its words. Each choice left out keeps what the conversation already runs with; those
/// marked "first message" are read only from the message that opens a conversation.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SendOptions {
    /// Workspace paths the words `@`-mention; one that names no file is dropped rather than refused.
    pub mentions: Vec<String>,
    /// The model provider (`claude`, `codex`, `endpoint/<id>`…); Claude when absent.
    pub provider: Option<String>,
    pub model: Option<String>,
    /// Auto, first message: the sandbox reads the message and picks the model (and its account and effort) before it
    /// goes; `provider` and `model` are what it goes on when the reading names none.
    pub auto: bool,
    /// How hard the model thinks: `low`, `medium`, `high`, or a level the model lists.
    pub effort: Option<String>,
    pub thinking: Option<bool>,
    pub fast: Option<bool>,
    /// Which agentic loop runs it (`native`, `claude-code`…); the provider's own when absent.
    pub harness: Option<String>,
    /// Which connected account pays, picked by hand.
    pub account: Option<String>,
    /// Which role the turn acts as; every account when absent.
    pub acts_as: Option<String>,
    /// Work in the conversation's own copy of the repositories rather than the shared tree.
    pub isolated: Option<bool>,
    /// First message: one of this sandbox's runners to run on, by id; this sandbox when absent.
    pub runner: Option<String>,
    /// First message: start it private (true) or shared (false).
    pub private: Option<bool>,
    /// First message: whether its finished work lands by itself, as its own answer to the sandbox's setting.
    pub lands: Option<bool>,
    /// First message: start from this branch of one repository rather than the main line.
    pub from_branch: Option<StartBranch>,
    /// First message: start from another conversation's copy, by its id, as the person's own ask.
    pub from_copy: Option<String>,
    /// With `from_copy`: a check of that work rather than the person's own ask.
    pub check: Option<CheckKind>,
    /// Hold it until then (epoch milliseconds) instead of starting a turn now.
    pub send_at: Option<f64>,
    /// Hold it until this conversation has finished and its work has landed.
    pub send_after: Option<String>,
    /// With `send_after`: wait only for that conversation's turn to end, not for its work to land.
    pub send_after_turn: bool,
    /// `send_at` is when the spent allowance it would go on is back, not a time of the person's own.
    pub send_at_reopen: bool,
    /// What it starts from ([`NextMessage`]), asked for over what the sandbox would do by itself.
    pub next_way: Option<NextWay>,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum CheckKind {
    Review,
    Test,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StartBranch {
    /// `root` for the workspace itself, else a repository's folder.
    pub repo: String,
    pub branch: String,
}

/// One provider a message can go to, as the model picker lists it.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelProvider {
    /// What a message names (`claude`, `codex`, `endpoint/<id>`, an ACP agent's id).
    pub id: String,
    /// What to call it: "Claude Code", "Codex", an endpoint's own label.
    pub label: String,
    /// Something here can run it now: connected, and the reader's to spend.
    pub runnable: bool,
    /// Which model a fresh conversation starts on.
    pub default_model: Option<String>,
    /// The newest of each line first, the strongest leading, then the older releases ([`ModelChoice::older`]) line by
    /// line; an endpoint no vendor owns in its own order. Empty when it publishes no catalog (an ACP agent).
    pub models: Vec<ModelChoice>,
    /// The connected accounts that pay for it, where the reader may see them.
    pub accounts: Vec<AccountChoice>,
    // Redesign area 4b (composer): what its model press wears, and the effort ladder its rungs draw.
    /// What the composer's model press wears, as the web's `ProviderLogo`: a native sign-in's brand (`claude`), the
    /// brand a vendor's API key sits beside, else the glyph standing in for one (`cpu` for a model the sandbox runs,
    /// `server` for another endpoint, `sparkles` for an installed agent).
    pub mark: Option<String>,
    /// The effort tiers, weakest first, its models climb where their own row names none (`effortScale.ts`): Claude's
    /// sign-in to Max, every other native one to Extra high, a vendor's key as the sign-in it sits beside. Absent for an
    /// installed agent or an endpoint no vendor owns, which take no effort from the composer.
    pub ladder: Option<Vec<String>>,
    /// The native sign-in this endpoint is the vendor's API key for (`claude` for an Anthropic key): the same models paid
    /// another way, so a picker lists it as one more account of that sign-in.
    pub beside: Option<String>,
    /// The loops that can run it, its own first; more than one is a choice.
    pub loops: Vec<LoopChoice>,
}

/// One loop a provider's models can be run on.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LoopChoice {
    /// What a message names ([`SendOptions::harness`]): `native` for the provider's own, which is listed first.
    pub id: String,
    pub label: String,
    /// It can ask for fast speed, on a model marked [`ModelChoice::fast`].
    pub fast: bool,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ModelChoice {
    pub id: String,
    pub label: String,
    /// The line it is a release of (`claude-opus`): what a remembered pick holds to as newer ones come out.
    pub family: String,
    /// Its release (`5.6`), empty where its id carries none: with `family`, the same model in another provider's list.
    pub version: String,
    /// A newer release of its line is listed.
    pub older: bool,
    /// What it is good for, in the provider's words.
    pub description: Option<String>,
    /// The provider marks it as a reasoning model.
    pub reasoning: bool,
    /// The provider marks it as fast.
    pub fast: bool,
    /// The effort levels it takes; empty means the usual low, medium and high.
    pub efforts: Vec<String>,
    /// It can be told to answer without thinking first.
    pub thinking: bool,
}

/// A connected account and how full its plan is.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountChoice {
    pub id: String,
    pub label: String,
    pub email: Option<String>,
    /// How full its fullest plan limit was at the last reading, 0 to 1; absent until one exists.
    pub used: Option<f64>,
    /// When that limit opens again, epoch milliseconds.
    pub resets_at: Option<f64>,
    /// Somebody has to sign in to it again before a turn can run on it.
    pub needs_sign_in: bool,
}

/// The runner a new conversation had better start on.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartPlace {
    pub runner: String,
    /// The computer it is on.
    pub name: String,
    /// The sandbox starts one there without being asked.
    pub by_itself: bool,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunnerChoice {
    pub id: String,
    pub label: String,
    /// Connected now; an offline runner is listed but cannot be picked.
    pub online: bool,
    /// What it is, in a few words (its cores and load, or why it is offline).
    pub detail: Option<String>,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleChoice {
    /// What `SendOptions.acts_as` names.
    pub id: String,
    pub label: String,
    /// The accounts it carries, by name.
    pub accounts: Vec<String>,
    pub read_only: bool,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BranchChoice {
    /// `root` for the workspace itself, else a repository's folder.
    pub repo: String,
    pub branch: String,
    /// When its tip was committed, epoch milliseconds.
    pub at: Option<f64>,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CommandChoice {
    /// Without its slash.
    pub name: String,
    pub description: Option<String>,
    /// What it takes after its name (`[model]`).
    pub hint: Option<String>,
}

/// An answer to a card, by the card's request id.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", content = "content")]
pub enum CardAnswer {
    #[serde(rename_all = "camelCase")]
    Plan {
        request_id: String,
        approve: bool,
        feedback: Option<String>,
    },
    /// The chosen labels or the person's own words, by each question's text; `cancelled` waves it away.
    #[serde(rename_all = "camelCase")]
    Question {
        request_id: String,
        answers: std::collections::HashMap<String, Vec<String>>,
        cancelled: bool,
        secrets: Option<GivenSecrets>,
    },
    #[serde(rename_all = "camelCase")]
    Permission {
        request_id: String,
        decision: PermissionDecision,
        /// Words for the agent with a refusal: a Skip's "keep going without this call".
        #[serde(default)]
        feedback: Option<String>,
        /// With `Always`: the card's keep-label answer rather than its always-label one.
        #[serde(default)]
        keep: bool,
    },
    /// A hand-over in the browser (`terminal` false) or the terminal, done or declined.
    #[serde(rename_all = "camelCase")]
    Help {
        request_id: String,
        terminal: bool,
        helped: bool,
    },
    #[serde(rename_all = "camelCase")]
    Offer {
        request_id: String,
        offer: OfferKind,
        accept: bool,
    },
    /// What a page sent back, as JSON text.
    #[serde(rename_all = "camelCase")]
    Page {
        request_id: String,
        value: Option<String>,
        cancelled: bool,
    },
}

/// What a card row offers to answer with, read by `Core.card(agent, index)` for a row of kind card: the text is in
/// `Core.row`, this is what its buttons need.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardRow {
    pub kind: CardRowKind,
    pub request_id: String,
    /// Still holding its turn open on a person; an answered card draws no buttons.
    pub pending: bool,
    /// A question card's questions.
    pub questions: Vec<CardQuestion>,
    /// What a permission's "always" allows, in the card's own words.
    pub always_label: Option<String>,
    /// A page-ask card's page, which the app opens at the web's `/agents/<id>/pages/<page_id>` to be answered there.
    pub page_id: Option<String>,
    /// The web's page where a connection said yes to is set up, while the agent waits for that.
    #[serde(default)]
    pub setup: Option<String>,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum CardRowKind {
    Plan,
    Question,
    Permission,
    BrowserHelp,
    TerminalHelp,
    CapabilityOffer,
    PaymentOffer,
    CardOffer,
    CredentialOffer,
    PageAsk,
    /// A kind this build does not know: its words, and the way to the conversation on the web.
    Other,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardQuestion {
    pub question: String,
    pub header: Option<String>,
    pub multi_select: bool,
    pub options: Vec<CardOption>,
    /// It asks for a password, a key or a code: its own-words field opens as a secret's.
    #[serde(default)]
    pub secret: bool,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CardOption {
    /// As the card offered it: what an answer names.
    pub label: String,
    pub description: Option<String>,
    // Redesign area 2 (core): the web writes its pick into the label as "(Recommended)"; these take it out. Optional
    // only so a card row an older core wrote still reads.
    /// The label to draw: `label` without its "(Recommended)" mark.
    #[serde(default)]
    pub shown: Option<String>,
    /// The card recommends this one.
    #[serde(default)]
    pub recommended: Option<bool>,
    /// What choosing it gives, as the card shows it before it is chosen: a layout, a setting, a piece of code.
    #[serde(default)]
    pub preview: Option<String>,
}

/// Values given as secrets to a question card: each is kept in the sandbox's store first, and answered as its reference.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GivenSecrets {
    /// The conversation that asked.
    pub agent: String,
    /// By each question's text.
    pub values: std::collections::HashMap<String, String>,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PermissionDecision {
    /// This call.
    Once,
    /// What the card's always-label names, for the conversation.
    Always,
    /// This call and every later one an allow-once could settle.
    Everything,
    Deny,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum OfferKind {
    Capability,
    Payment,
    /// A card made for one purchase: only its no is answered here.
    Card,
    Credential,
}

/// What the core tells the app, on a core thread: the app moves it to the main thread itself. Each state event
/// carries the whole of its state, not a change to it, so the app never has to merge.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", content = "content")]
pub enum Event {
    /// The answer to call `id`.
    Reply { id: i32, outcome: Outcome },
    /// Who is signed in: sent as the core starts, from what it kept, and on every change.
    Session { state: SessionState },
    /// The sandboxes this account can open, and which one is open.
    Sandboxes {
        sandboxes: Vec<SandboxRow>,
        open: Option<String>,
        /// The platform could not be read, and none were kept: whether this account has any is not known.
        #[serde(default)]
        unread: bool,
    },
    /// The open sandbox's agents, newest activity first. Sent from the store before the network answers.
    Board {
        sandbox: String,
        cards: Vec<BoardCard>,
    },
    /// How the connection to the open sandbox stands.
    Link { sandbox: String, state: LinkState },
    /// A sandbox needs a fresh Google ID token to sign this account in, and the one held has run out (they live an
    /// hour). The app asks Credential Manager for one without showing anything and answers with
    /// [`Request::GoogleToken`], absent when it could not. Said once however many sandboxes wait on it.
    GoogleTokenWanted,
    /// `agent`'s rows changed: there are `count` now, and `change` says which, in a list adapter's terms.
    Rows {
        agent: String,
        count: u32,
        change: RowChange,
        /// A run is streaming in.
        live: bool,
        /// Older rows can be read with [`Request::OlderRows`].
        more: bool,
        /// Where the first of them stands in the whole conversation: a row's place there stays the same as older rows
        /// come in above it, and from one start of the app to the next.
        first: u32,
    },
    /// What `agent`'s run is at, for the line under its rows: said whenever that changes, and absent once none goes on or
    /// it waits on a person.
    Turn { agent: String, now: Option<TurnNow> },
    // Redesign area 2 (core).
    /// What the bottom bar's tiles count for the open sandbox: said once its board is shown, and again whenever one
    /// of the counts changes.
    Counts { sandbox: String, counts: BarCounts },
    /// `agent`'s unsent words in `sandbox` (a new conversation's when absent) are now these: another device changed,
    /// sent or cleared them, they were kept beside what this one typed, or a message of theirs came back.
    Draft {
        sandbox: String,
        agent: Option<String>,
        words: DraftWords,
        /// Why the sandbox would not take the message that came back, until the words change.
        refused: Option<String>,
    },
    /// What waits in each sandbox other than the open one, while [`Request::WatchSandboxes`] is on and the app in
    /// sight: every sandbox read so far, said again after each round of reads that changed one.
    Waiting { sandboxes: Vec<SandboxWaiting> },
    /// What the open sandbox's accounts have left, by provider in the pickers' order: from the store as it opens, then
    /// whenever its daemon says one moved. A provider with no account connected is not listed.
    Usage {
        sandbox: String,
        providers: Vec<ProviderUsage>,
    },
    /// Every draft of `sandbox` that is on its own: `fresh`, the ones that will open a conversation, newest first, the
    /// New agent box's aside; and `agents`, the conversations on the board whose composer holds words unsent.
    Drafts {
        sandbox: String,
        fresh: Vec<DraftCard>,
        agents: Vec<DraftCard>,
    },
}

/// What one provider's accounts have left to spend.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProviderUsage {
    /// What a message names (`claude`, `codex`…).
    pub id: String,
    /// "Claude Code", "Codex".
    pub label: String,
    /// The account a message naming none runs on now, where there is more than one.
    pub next: Option<String>,
    /// In the provider's own order, at least one.
    pub accounts: Vec<AccountUsage>,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountUsage {
    /// What a message's `account` names.
    pub id: String,
    pub label: Option<String>,
    pub state: AccountStanding,
    /// When a spent or waiting account serves again, epoch milliseconds, where its provider says.
    pub until: Option<f64>,
    /// Why it cannot serve, in the provider's words.
    pub reason: Option<String>,
    /// When its limits were last read, epoch milliseconds.
    pub measured_at: Option<f64>,
    /// The limits a turn spends, group by group and the longest first. One inside a spent one is left out, and so is an
    /// untouched slice beside the plan's whole allowance: neither says more than the one it sits in. Empty where the
    /// provider publishes none, or none was read yet.
    pub limits: Vec<PlanLimit>,
}

/// Whether an account can run a turn now, and who has to act where it cannot.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AccountStanding {
    Ready,
    /// Out of allowance until `until`.
    Spent,
    /// Held back by its provider; it lifts by itself.
    Waiting,
    /// Somebody has to sign in to it again.
    SignIn,
    /// Its owner has to confirm it on the provider's page.
    Verify,
    /// Its organisation took its seat away.
    Admin,
    /// Its plan runs nothing that was asked of it.
    Plan,
    /// Nothing says it cannot, and nothing was measured.
    Unknown,
}

/// One limit of an account's plan: a five-hour session, a week.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanLimit {
    /// The same on every reading of the account (`plan:7d`, `plan:5h`).
    pub id: String,
    /// The models it meters, by the provider's name for them, where it is not everything the plan runs.
    pub scope: Option<String>,
    /// How long it runs, in seconds, where the provider says.
    pub seconds: Option<u32>,
    /// How much of it is used, 0 to 100.
    pub used: f64,
    /// Empty: turns that spend it are refused until it resets. One its provider rounds is at 100 before it is.
    pub spent: bool,
    /// Epoch milliseconds.
    pub resets_at: Option<f64>,
    /// When it runs dry at the pace it is being spent, epoch milliseconds, where that is before it resets.
    pub runs_out_at: Option<f64>,
    /// The words that name the models spending it, found whole in a model's id or label; empty is every model.
    pub models: Vec<String>,
}

/// A new conversation's unsent words, kept apart from the ones in the New agent box.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DraftCard {
    /// The conversation they will open.
    pub agent: String,
    pub words: DraftWords,
    /// When they were first held, epoch milliseconds.
    pub since: f64,
}

/// What a composer holds unsent: the words, and the files staged with them, as workspace paths.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct DraftWords {
    pub text: String,
    pub attachments: Vec<String>,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", content = "content")]
pub enum RowChange {
    Reset,
    Inserted { at: u32, count: u32 },
    Changed { at: u32, count: u32 },
    Removed { at: u32, count: u32 },
}

/// How a call ended.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", content = "content")]
pub enum Outcome {
    Done,
    /// The JSON for `GetPublicKeyCredentialOption`, or `CreatePublicKeyCredentialRequest` when it registers.
    PasskeyOptions {
        json: String,
    },
    /// For `CookieManager.setCookie(api_url, "<cookie>; Secure; HttpOnly; SameSite=Lax; Path=/")` and the page's
    /// `adoptSession(sandbox, daemon)`.
    #[serde(rename_all = "camelCase")]
    WebSession {
        api_url: String,
        /// `name=value`, as the platform set it.
        cookie: String,
        daemon: Option<WebDaemonSession>,
    },
    /// A notification's words, fetched from its sandbox over the person's own session. `title` absent: the daemon
    /// no longer has them (or never sent them to this person), and the app says something generic.
    #[serde(rename_all = "camelCase")]
    Notification {
        title: Option<String>,
        body: Option<String>,
        /// The in-app path it opens: `/s/<sandbox>?conversation=<id>`, `/s/<sandbox>/workspace`, `/s/<sandbox>/ext/automations`.
        url: Option<String>,
        require_interaction: bool,
        silent: bool,
        /// Shown without a sound, to be found rather than called for.
        quiet: bool,
    },
    /// A message went out, or is kept to go out (`queued` false means the daemon took it).
    Sent {
        agent: String,
        queued: bool,
    },
    Pong {
        echo: String,
    },
    // Area 4 (conversation chrome).
    SessionFacts {
        facts: Option<Box<SessionFacts>>,
    },
    #[serde(rename_all = "camelCase")]
    SessionDefaults {
        /// Whether finished work lands by itself; absent when the sandbox would not say, which is no answer to show.
        lands_by_default: Option<bool>,
        /// Reads false when the sandbox would not say (a reader below maintainer).
        proceeds_by_default: bool,
    },
    Waiting {
        waiting: Vec<WaitingWords>,
    },
    /// Work under way first, then work waiting on a press, then the rest, each newest first.
    WaitTargets {
        targets: Vec<WaitTarget>,
    },
    /// `next` is absent where there is no choice. `again_at` is when its cache goes cold, epoch milliseconds, which changes
    /// the answer with nothing said.
    #[serde(rename_all = "camelCase")]
    NextMessage {
        next: Option<NextMessage>,
        again_at: Option<f64>,
    },
    /// `unopened`: the message was all its conversation had, and that is gone with it. Words sent there open it again.
    TakenBack {
        unopened: bool,
    },
    Asks {
        asks: Vec<AskCard>,
        /// Whether this reader's answers there may carry secrets, as in `SessionFacts`.
        secrets: bool,
    },
    MessageActions {
        actions: Option<MessageActions>,
    },
    // Area 3, the composer's reads.
    Models {
        providers: Vec<ModelProvider>,
    },
    /// Absent where the provider has no account to choose, or its requests are balanced over all of them.
    PlacedOn {
        account: Option<String>,
    },
    Runners {
        runners: Vec<RunnerChoice>,
    },
    /// Absent while this computer has room, or no other does.
    StartElsewhere {
        place: Option<StartPlace>,
    },
    Roles {
        roles: Vec<RoleChoice>,
    },
    #[serde(rename_all = "camelCase")]
    Branches {
        branches: Vec<BranchChoice>,
        /// The workspace's own main line by name ("main"), what a new conversation starts from by default.
        main_line: Option<String>,
    },
    Files {
        paths: Vec<String>,
    },
    Commands {
        commands: Vec<CommandChoice>,
    },
    /// A file is in the workspace at `path`, ready to attach.
    Uploaded {
        path: String,
    },
    Draft {
        words: DraftWords,
        /// As [`Event::Draft`]'s.
        refused: Option<String>,
    },
    /// `offered`: the house rule lets a new conversation be private, so the composer offers Shared or Private before
    /// its first message; `starts_private`: which one it starts on.
    #[serde(rename_all = "camelCase")]
    Seal {
        offered: bool,
        starts_private: bool,
    },
    // Area 1 (board & navigation).
    /// What a Stop all stopped: its own turn, and how many agents below it and workflow runs.
    FamilyStopped {
        turn: bool,
        agents: u32,
        runs: u32,
    },
    /// What a search found; `indexing` while the daemon is still reading, so the list may grow.
    AgentHits {
        hits: Vec<AgentHit>,
        indexing: bool,
    },
    /// Cards outside the board's own roster (the archive), drawn as the board draws its own.
    Cards {
        cards: Vec<BoardCard>,
    },
    /// One conversation's card, for a notification about it; absent when its daemon has no such agent or it is archived.
    #[serde(rename_all = "camelCase")]
    Card {
        card: Option<Box<BoardCard>>,
        /// That sandbox runs hands-off, open here or not: which words the notification says its work in.
        hands_off: bool,
    },
    // Redesign area 3 (shell).
    /// How many deleted sandboxes can still come back.
    Deleted {
        count: u32,
    },
    /// The daemon applied nothing of a conversation's work, said as the web says it (`landPress.ts`, `refusalWords`): the
    /// first `files` that stopped it and how many `more` did, `yours` where the reader's own uncommitted edits hold them,
    /// which are named before any other. No file where the land could not reach the workspace's copy of `repos`.
    LandRefused {
        yours: bool,
        files: Vec<String>,
        more: u32,
        repos: Vec<String>,
    },
    /// `code` is the server's own name for what went wrong when it gave one (Better Auth's `INVALID_OTP`,
    /// `OTP_EXPIRED`, `TOO_MANY_ATTEMPTS`; oRPC's `NOT_FOUND`, `FORBIDDEN`), for the app to say in its own words.
    Failed {
        message: String,
        code: Option<String>,
    },
}

/// A daemon session as the web client keeps one (`{token, expiresAt, email}`), for the sandbox it opens.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDaemonSession {
    pub sandbox: String,
    pub token: String,
    /// Epoch milliseconds.
    pub expires_at: f64,
    pub email: String,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", content = "content")]
pub enum SessionState {
    SignedOut,
    SignedIn {
        email: String,
        /// The account's picture (the platform's `user.image`): its bytes in base64, for the platform's own image
        /// decoder. Absent while the account has none, and until one is first read (`client/picture.rs`).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        picture: Option<String>,
    },
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxRow {
    /// The platform's id, what [`Request::OpenSandbox`] names.
    pub id: String,
    pub name: String,
    /// The account's tier there (`MemberTierSchema`): guest, viewer, collaborator, writer, maintainer or owner.
    pub role: String,
    /// A hosted sandbox that is asleep, which opening wakes.
    pub asleep: bool,
    // Area 1 (board & navigation): what the switcher says of each.
    /// Where it runs (`placement.ts`): Intentic's cloud, a named device, the owner's own machine, or someone else's.
    pub placement: Placement,
    /// The hosted machine's region, or the daemon's host for one of the owner's own.
    pub placement_detail: Option<String>,
    /// The daemon's host, which tells the sandbox this phone is paired with from the others. Absent until it has one.
    pub host: Option<String>,
    /// Someone else's sandbox shared with this account: the web's "Shared" pill.
    pub shared: bool,
    /// A hosted machine's state word (awake, asleep, starting, down), absent off the platform's machines.
    pub hosted_state: Option<String>,
    /// The reader's own, never checked in: its setup was left unfinished, which the web's Home finishes.
    pub unfinished: bool,
    /// The logo its owner gave it, drawn where the name's letter would be. Absent for none, and for what is no picture,
    /// which keeps the letter.
    pub logo: Option<SandboxLogo>,
    /// What this person may do there as the sandbox itself last said it, which picks the app's shell. Absent until it
    /// has: only a guest's is worth waiting for, since nobody above one has their assistant and nothing else.
    pub access: Option<SandboxAccess>,
}

/// How much of a sandbox this person has.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", content = "content")]
pub enum SandboxAccess {
    /// What their role holds: the board and what stands beside it.
    Full,
    /// Assistant only: the one conversation with their assistant, and nothing else of the sandbox.
    Assistant {
        /// That conversation's id, whether or not it has been opened.
        conversation: String,
        /// Something has been said in it. The first message opens it, under this id.
        opened: bool,
        /// The work it accepts lands by itself, as its person may land here; otherwise it waits on a maintainer. Absent
        /// until the sandbox has said which since this app reads it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        lands: Option<bool>,
    },
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Placement {
    Cloud,
    Own,
    Shared,
}

/// A sandbox's logo as the web's `SandboxLogo.vue` draws it, read from the data URL the platform keeps (`client/logo.rs`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", content = "content")]
pub enum SandboxLogo {
    /// An uploaded picture: the file's bytes in base64, for the platform's own image decoder. WebP since the web's
    /// cropper (2026-12-03), PNG, JPEG or GIF before it.
    Picture { data: String },
    /// A logo made with the editor's Stylize logo: one of its glyphs (`LOGO_ICONS` in ui `logoGlyphs.ts`, or one it offered
    /// before), by its name there, drawn in `color` (`#rrggbb`).
    Glyph { icon: String, color: String },
    /// An SVG file its owner uploaded, its source: the web keeps one as it is rather than cropping it into a picture.
    Drawing { svg: String },
}

/// One agent on the board, as its card draws it.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardCard {
    pub id: String,
    /// Absent until a turn has named it.
    pub title: Option<String>,
    pub lane: BoardLane,
    /// The daemon's own status word (working, awaiting, idle, failed, ...).
    pub status: String,
    /// A turn is running and doing something.
    pub working: bool,
    /// It did something since it was last opened.
    pub unread: bool,
    pub model: Option<String>,
    /// What a running turn is on: the last tool and its target, or the checklist item.
    pub activity: Option<String>,
    /// The sentence the last turn failed on.
    pub failure: Option<String>,
    /// When it last did something, epoch milliseconds.
    pub updated_at: f64,
    /// The agent that started it, for a subagent: the board nests it there.
    pub parent: Option<String>,
    pub checklist_done: Option<u32>,
    pub checklist_total: Option<u32>,
    // Area 1 (board & navigation): what the web's phone card draws, and what its long press may offer.
    /// The word its corner says (the web's standing chip, `agentStatus-chips.ts`); absent when its resting glyph,
    /// read off `status`, speaks instead.
    pub standing: Option<Standing>,
    /// The standing is its family's: children calling the reader through this card (`calls` on each), this many.
    /// Above one the corner counts them; at one it is that child's own word.
    pub family_calls: u32,
    /// What kind of failure its last turn ended on, when the sandbox coded it: the app says the kind's line, unless
    /// `failure_own`.
    pub failure_kind: Option<FailureKind>,
    /// `failure` is the sandbox's own sentence, to show as it is.
    pub failure_own: bool,
    /// A land that broke: which kind of failure it was, never git's words for it.
    pub land_failure: Option<LandFailed>,
    /// The sandbox's own sentence for it, where `land_failure` is `Said`.
    pub land_said: Option<String>,
    /// What its last reply asks of the person first, where that is what its corner calls them for (`Standing.LeftOpen`).
    pub asked: Option<String>,
    /// The progress ring around its tile.
    pub ring: Ring,
    /// When its running turn started, epoch milliseconds: the live elapsed clock counts from it.
    pub started_at: Option<f64>,
    /// When its model last answered, epoch milliseconds: what a resting card's age counts from.
    pub answered_at: f64,
    /// Its worktree branch (`agent/<id>`), whose bare name is the session's name.
    pub branch: Option<String>,
    /// The provider session behind its last turn, which the filter finds it by.
    pub session_id: Option<String>,
    /// Who answers for it (an email); absent until somebody claims it.
    pub owner: Option<String>,
    pub auto_approve: Option<AutoApproveMark>,
    /// The card this one rides under in its tray, for a child the board folds; absent for a card of its own. A host
    /// card's `lane` is already the one its family asks for.
    pub host: Option<String>,
    /// A child in a tray that calls the reader through its host.
    pub calls: bool,
    /// Filed away: drawn only in the archive, its age counted from `archived_at` (epoch milliseconds).
    pub archived: bool,
    pub archived_at: Option<f64>,
    /// What its long press and swipe may offer, by the web's rules (`cardMenu.ts`, `cardSwipe.ts`).
    pub can_archive: bool,
    /// The Finished lane's Clear takes it.
    pub clearable: bool,
    /// A workflow run or a subagent below it is at work: Stop all is offered.
    pub family_going: bool,
    /// Waiting on outside conditions it watches: Stop watching is offered.
    pub watching: bool,
    /// Marks people left on it, in the order they were first used.
    pub reactions: Vec<CardReaction>,
    // Redesign area 2 (core). Every field here is optional, so a card the app builds itself (a preview, a test) need
    // not name them.
    /// What it waits on the reader for, compact enough to answer on the card: the ask its corner names (a plan, a
    /// question, a permission). Absent while nothing of those waits, and from the moment it is answered here.
    pub ask: Option<BoardAsk>,
    /// Everything it has written, measured from where it started: files, lines added, lines removed.
    pub diff_files: Option<u32>,
    pub diff_insertions: Option<u32>,
    pub diff_deletions: Option<u32>,
    /// A conversation this phone just started that the roster does not hold yet: when it was sent, epoch milliseconds.
    /// The card stands in, titled from its first words, until the roster's own replaces it.
    pub started_here: Option<f64>,
    // Redesign area 4b (composer): the effort the composer's rungs light before the reader picks one.
    /// The effort its last turn ran at, as the sandbox says it (`high`); absent when it named none.
    pub effort: Option<String>,
    /// The provider its last turn ran on, whose `model` and `account` these are.
    pub provider: Option<String>,
    /// The connected account its last turn ran on; absent where the sandbox balances the provider's own, and before one ran.
    pub account: Option<String>,
    /// What a person picked for its next turn, on any device, until that turn begins: over what its last one ran on.
    pub picked: Option<CardPick>,
    /// Its last turn stopped short and [`Request::Continue`] picks it up: the card offers it. Absent where nothing is left to
    /// continue, where the same turn keeps failing the same way, and on a spent allowance, which only its reset ends.
    pub continues: Option<bool>,
    /// What is booked in it for later, which carries it on by itself: the card says when, and offers to send it now
    /// ([`Request::SendBooked`]) in place of Continue. Absent while a turn runs.
    pub booked: Option<Booked>,
    /// Its finished work stays in its own copy because a person said so, in a hands-off sandbox: the card says that, and its
    /// menu alone offers to take the work. Absent otherwise.
    pub kept_separate: Option<bool>,
    /// The group under its lane's own order it is drawn in; absent for the lane's own.
    pub group: Option<CardGroup>,
    /// Its title as a list draws it; absent for one a person wrote, which is drawn whole.
    pub short: Option<CardTitle>,
    /// The workspace no longer holds all it landed, and it can be landed again.
    pub relands: Option<bool>,
    /// How many messages booked in it for later filing it away would cancel; absent for none.
    pub cancels: Option<u32>,
    /// What it asks waits on somebody else in this sandbox, so the reader's own count leaves it out.
    pub others: Option<bool>,
}

/// A title in two pieces: what it is about, drawn strong, and what about it, drawn quiet.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CardTitle {
    pub subject: String,
    pub detail: Option<String>,
    pub mark: Option<TitleMark>,
}

/// What a title's detail is to the work.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TitleMark {
    /// What a fix found broken.
    Broken,
    /// What a removal takes out.
    Gone,
}

/// What a lane sets apart from its own order, under a heading that folds it (the web's `laneGroups.ts`).
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum CardGroup {
    /// In Active: nothing runs, and it goes by itself later.
    Next,
    /// In Finished: the last run of an automation or of an extension's job, which asks nothing of anyone.
    Routines,
}

/// What was picked for a conversation's next turn. What it leaves out stays the conversation's own on the provider it
/// already runs on.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CardPick {
    pub provider: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub account: Option<String>,
}

/// A waiting card's ask as the board card answers it where it is drawn (redesign area 2). The answer sheet reads the
/// whole of it with [`Request::PendingAsks`].
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardAsk {
    /// `Plan`, `Question` or `Permission`.
    pub kind: CardRowKind,
    /// What an answer names ([`CardAnswer`]).
    pub request_id: String,
    /// What it asks, in a line: the question, the plan's title, what the permission would do.
    pub title: String,
    /// A single-select question's choices, the first three.
    pub options: Vec<CardOption>,
    /// The card can answer it in place: one single-select question of at most three short choices, for no secret.
    pub inline: bool,
    /// A plan's first three steps, as plain lines, each `code` run kept in its backticks.
    pub steps: Vec<String>,
    /// A permission's command, whole.
    pub program: Option<String>,
    /// What a permission's "always" allows, in the card's words; absent until its whole card has been read.
    pub always_label: Option<String>,
}

/// The bottom bar's counts for the open sandbox (redesign area 2), as the web's rail tiles count them.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BarCounts {
    /// Agents: what needs the reader, the board's Attention cards and the automation wakes held for a yes.
    pub agents: u32,
    /// Workspace: files changed and not committed yet; absent until the sandbox has said.
    pub workspace: Option<u32>,
    /// Messages: unread threads and what else waits there; absent where this reader is shown no threads.
    pub messages: Option<u32>,
    /// Run: something this sandbox started runs now.
    pub running: bool,
    /// More: what "Needs you" holds beside these, the rows somebody owes something.
    pub more: u32,
    // Redesign area 3 (shell): More's "Needs you" rows.
    /// What the sandbox needs from this reader, worst first, as its daemon judged it (`GET /system/needs-you`): the ones
    /// [`BarCounts::more`] counts, the messages waiting (which the Contacts tile counts) and what is only worth knowing
    /// ([`NeedsRow::owed`]). Empty for a guest.
    #[serde(default)]
    pub needs: Vec<NeedsRow>,
    // Redesign area 3b (shell): More's Devices row and the board's moon.
    /// How many of the owner's computers answer (`machinePresence` online), for More's Devices row; absent until read,
    /// and below a maintainer, who is shown no Devices.
    #[serde(default)]
    pub live: Option<u32>,
    /// What the open sandbox's agents do while the owner is away, for the board's moon; absent until read, from a sandbox
    /// that keeps no such setting, and below a maintainer, who may not change it (the web's `settings.set`).
    #[serde(default)]
    pub when_away: Option<WhenAway>,
    /// The open sandbox runs hands-off, whose words are the web's plain ones for everyone on it (`vocabulary.ts`'s maker
    /// column); git's own until it has said so.
    #[serde(default)]
    pub hands_off: bool,
    /// What agents raised for a person to answer in time (`GET /alerts`), the soonest to run out first, then what did not
    /// go out and what was missed. Empty below a maintainer.
    #[serde(default)]
    pub alerts: Vec<AlertRow>,
}

/// An alert an agent raised, as the app's banner says it; the web's own card answers it.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlertRow {
    pub id: String,
    pub stands: AlertStands,
    /// Who wrote the words it is about, else its title.
    pub title: String,
    /// Those words; for one that did not go out, what came of it.
    pub says: Option<String>,
    /// The conversation that raised it.
    pub agent: Option<String>,
    /// When it was raised and when its time runs out, epoch milliseconds on the phone's clock.
    pub raised_at: f64,
    pub expires_at: f64,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AlertStands {
    /// Waits for an answer.
    Open,
    /// Answered, and the answer did not go out.
    Failed,
    /// Its time ran out and this reader has not been shown that yet.
    Missed,
}

/// What a sandbox's agents do while the owner is away (redesign area 3b; `WhenAwaySchema`), as the web's board reads it
/// for its moon.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhenAway {
    /// Agents carry on by themselves once nobody has been at the editor for `after_minutes`.
    pub carry_on: bool,
    pub after_minutes: u32,
    /// A question asked then is saved for the owner (`defer`) rather than decided for them.
    pub defer: bool,
    /// When the owner said they were leaving, epoch milliseconds.
    pub left_at: Option<f64>,
}

/// One row of the "Needs you" list (redesign area 3), for the app to word in the web's own sentences.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NeedsRow {
    pub kind: NeedsKind,
    /// Whether somebody owes it; a row that is only worth knowing is listed apart, as the web's Menu lists it.
    pub owed: bool,
    /// How many the sentence counts: unread threads, contact requests, extensions waiting, people asking, ports taken;
    /// for [`NeedsKind::Disk`], the percent of the disk still free.
    pub count: u32,
    /// What the sentence names: a computer, the computers whose sync stopped (joined), a repository not backed up.
    pub subject: Option<String>,
    /// Since when a computer is gone, its CI disk not kept or a backup of it is not right, epoch milliseconds.
    pub since: Option<f64>,
    /// The free bytes of the disk the row is about.
    pub bytes: Option<f64>,
    /// The words the row carries from its source: what a computer said as it went, the drive its CI disk is on, why an
    /// extension is offered from its own repository, what git does not have (`root` for the workspace itself).
    pub detail: Option<String>,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum NeedsKind {
    /// The history volume is under 10% free.
    Disk,
    /// GPU work paused after a GPU reset.
    Gpu,
    /// One of the owner's computers is away.
    Away,
    /// One of the owner's computers had the agent uninstalled.
    Uninstalled,
    /// One of the owner's computers disconnected from this sandbox.
    Unlinked,
    /// Nothing keeps a computer's CI disk.
    CiDiskUnkept,
    /// A computer's CI disk upkeep stopped reporting.
    CiDiskStopped,
    /// A computer's CI disk upkeep fails.
    CiDiskFailing,
    /// A computer's CI disk stays short of space.
    CiDiskShort,
    /// A computer's CI runners are held down for its full disk.
    CiDiskHeld,
    /// A part of this sandbox's backups on a computer did not read back.
    BackupDamaged,
    /// The copy of this sandbox outside its computer did not read back.
    BackupDamagedOutside,
    /// A sample of the newest backup did not restore when tried.
    BackupUntrusted,
    /// The newest backup has no workspace in it.
    BackupNoWorkspace,
    /// The newest backup is missing files it could not read.
    BackupPartial,
    /// The newest backup is far smaller than the one before it.
    BackupSmaller,
    /// The newest backup is over a week old.
    BackupOld,
    /// The newest copy outside the computer is over a week old, or none ever arrived.
    BackupOutsideOld,
    /// Nobody has said where a copy outside the computer goes.
    BackupOutsideNone,
    /// A repository's work did not reach its remote.
    Backup,
    /// Nothing here can run a turn: no AI account is connected.
    NoAccount,
    /// An approved environment waits for a rebuild.
    Rebuild,
    /// An approved environment can go into the running sandbox.
    Apply,
    /// The environment is being built or applied.
    Building,
    /// An agent proposed a change to the environment.
    Proposal,
    /// An extension this sandbox used moved to its own repository.
    MovedExtension,
    /// Workspace extensions wait for a maintainer's approval.
    Extensions,
    /// Desktop sync stopped on a computer.
    Sync,
    /// Work was made here and no repository of it has a remote.
    NoRemote,
    /// Another sandbox on the same computer took ports of this one.
    Ports,
    /// A newer version of the sandbox is offered.
    Update,
    /// The newer version is downloaded and a restart away.
    UpdateReady,
    /// People ask the owner for access.
    Access,
    /// Message threads with something unread.
    Unread,
    /// Sandboxes asking to be a contact.
    Contacts,
}

/// What waits in a sandbox other than the open one (redesign area 2), as the web's Home reads it.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxWaiting {
    pub sandbox: String,
    /// What needs this reader there, counted over their own conversations; kept from the last read that answered,
    /// absent until one has.
    pub needs_you: Option<u32>,
    /// How many of its agents work, as the last read said; absent once a read failed.
    pub working: Option<u32>,
    /// Its machine sleeps, or did not answer the last read: the count is the one from before.
    pub asleep: bool,
}

/// The word a card's corner says, in the web's precedence: why it needs the reader, else that it goes by itself
/// later, else that it has news. The app says each in the reader's language.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Standing {
    /// A spent usage limit (muted: nothing is wrong).
    Limit,
    /// Held for memory.
    Held,
    ApprovalNeeded,
    SetupNeeded,
    NeedsYou,
    ReleaseNeeded,
    Question,
    Permission,
    LandConflict,
    /// A land only the reader's own uncommitted edits block.
    Edits,
    /// Its last turn said it left work undone: nothing waits for an answer.
    LeftOpen,
    CouldntLand,
    /// A command it left waits at a prompt.
    NeedsInput,
    /// A coded failure: the corner names its kind (`failure_kind`).
    Failure,
    Error,
    Interrupted,
    Stopping,
    Stopped,
    /// Parked on a hand-off no flag names (a browser or terminal one).
    WaitingOn,
    /// Messages booked for later (muted).
    Scheduled,
    /// Never opened, with activity.
    New,
    /// Opened, then worked on since.
    Updated,
}

/// Why a land broke (`AgentSummary.landFailure`), each said in the reader's language.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum LandFailed {
    /// Its copy of the workspace lost its link to the workspace's history.
    LostLink,
    /// The sandbox's git process stopped: landing again goes through.
    ProcessStopped,
    TooManyPaths,
    OutputLimit,
    /// The repository's own git storage is damaged; the sandbox repairs it by itself.
    RepoCorrupt,
    /// Git refused it for any other reason.
    GitRefused,
    /// A sentence of the sandbox's own (`land_said`).
    Said,
}

/// What kind of failure a turn ended on (sandbox-contract `policy/failure-codes.ts`).
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum FailureKind {
    Access,
    SignedOut,
    Key,
    Outage,
    Model,
    Settings,
    ContextFull,
    Update,
    Flagged,
    Limit,
    Privacy,
    Held,
    CutShort,
    Command,
    Advisory,
    /// The provider did not answer because the sandbox had lost its own internet connection.
    Offline,
}

/// The ring around a card's tile (`agentStatus-lanes.ts` `tileRim`): one segment per checklist item (one for a
/// session that kept none), `filled` done, `active` in hand, in the info ink while it `asking`; `seal` the bead at
/// 12 o'clock, closed once the card is finished.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct Ring {
    pub segments: u32,
    pub filled: u32,
    pub active: u32,
    pub asking: bool,
    pub seal: RingSeal,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum RingSeal {
    #[default]
    Open,
    Active,
    Closed,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AutoApproveMark {
    /// Marked itself.
    Own,
    /// Follows the conversation that started it.
    Inherited,
}

/// One emoji people left on a card.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CardReaction {
    pub emoji: String,
    pub count: u32,
    /// The signed-in person is among them.
    pub mine: bool,
}

/// A match the daemon's search found (`Request::SearchAgents`): the card's id, and the line that matched with who
/// said it, absent when the title was the match.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentHit {
    pub id: String,
    pub snippet: Option<String>,
    /// The person said the snippet (else the agent did).
    pub by_user: bool,
    /// How many more messages of the conversation hold the words; absent where nothing counted them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub more: Option<u32>,
}

/// The board's three lanes, as the web board draws them (`agent-lanes.ts`).
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum BoardLane {
    Attention,
    Active,
    Finished,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", content = "content")]
pub enum LinkState {
    Connecting,
    Live,
    /// Lost; trying again in `retry_in_ms`.
    #[serde(rename_all = "camelCase")]
    Reconnecting {
        retry_in_ms: u32,
    },
    /// Asleep, and the platform took the ask to wake it: due back within moments, and dialled every second until it is.
    Waking,
    /// The sandbox would not open for this account: `reason` says why, in a sentence.
    Refused {
        reason: String,
    },
    /// The platform session ended: sign in again.
    SignInRequired,
    /// The sandbox asks for a passkey: `enrolled` says whether this person has one to sign in with, or must add one.
    /// The app asks for [`Request::PasskeyOptions`], runs Credential Manager, and answers with
    /// [`Request::PasskeyResponse`].
    PasskeyRequired {
        enrolled: bool,
    },
}

// Area 4 (conversation chrome): the session sheet, the strips and the dock over the composer, message actions.

/// A fork's link to the conversation it was cut from.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForkOf {
    pub conversation_id: String,
    /// How many of that conversation's recorded messages it copies in before its first turn.
    pub keep: u32,
    pub files: ForkFiles,
}

/// `Then`: the files as they were at the cut, in a copy of its own. `Now`: the workspace as it stands.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ForkFiles {
    Then,
    Now,
}

/// Why a message is reported ([`Request::ReportMessage`]).
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ReportReason {
    Offensive,
    Sexual,
    Dangerous,
    Other,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum NotifyLevel {
    /// Every finished turn and every card it waits on.
    All,
    /// Only the cards that wait on this person.
    Asks,
    Nothing,
}

/// One agent's session as the header, the session sheet and the strips over the composer draw it.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionFacts {
    pub title: Option<String>,
    /// The daemon's own status word (running, ready, landed, error…).
    pub status: String,
    /// Its turn is writing now (running, resuming, landing): a land then asks first, and Discard waits.
    pub writing: bool,
    /// Its branch, the session's pasteable name; absent for one working in the shared tree.
    pub branch: Option<String>,
    /// The conversation it was cut from, or was opened to judge.
    pub came_from: Option<CameFrom>,
    pub archived: bool,
    pub reactions: Vec<CardReaction>,
    /// Its own answer to landing by itself; absent follows the sandbox (`SessionDefaults`).
    pub auto_land: Option<bool>,
    /// Its finished work stays in its own copy because a person said so, in a hands-off sandbox: said as it is, asking for nothing.
    pub kept_separate: bool,
    /// All that keeps its work out is the workspace's own uncommitted edits, which no rebase of it reaches.
    pub edits_in_way: bool,
    /// Its own answer to going ahead without asking; absent follows the sandbox.
    pub proceed: Option<bool>,
    pub auto_approve: Option<AutoApproveMark>,
    /// How much of it reaches this reader now, their own answer or the default; absent when the reader is not known.
    pub notify: Option<NotifyLevel>,
    /// What clearing their answer goes back to: `All` for a conversation they took part in.
    pub notify_default: NotifyLevel,
    /// Whether this reader asked to be told when it is next done; absent where there is no ending to come or the sandbox
    /// cannot say.
    pub tell_when_done: Option<bool>,
    /// Everything it has written, measured from where it started.
    pub diff_files: Option<u32>,
    pub diff_insertions: Option<u32>,
    pub diff_deletions: Option<u32>,
    /// Commands it left running past their own call.
    pub jobs: Vec<SessionJob>,
    /// What Continue does now, when it does anything. Absent where something is booked, which carries it on.
    pub press: Option<SessionPress>,
    /// A failure the same turn keeps hitting, where Continue would only fail again.
    pub way_out: Option<WayOut>,
    /// What its last reply left for the person, answered with [`Request::AnswerLeft`]; absent while a turn writes, whose own
    /// reply says it anew.
    pub left: Option<LeftOver>,
    /// What else waits on the person, each answered where it stands: no turn here waits for one.
    pub elsewhere: Vec<AskElsewhere>,
    /// Whether this reader's answers may carry secrets: the sandbox keeps them, and their tier may give one.
    pub secrets: bool,
    /// Outside conditions and times it set itself, each of which wakes it; one that stands behind a job is said on that
    /// job.
    #[serde(default)]
    pub watches: Vec<SessionWatch>,
    /// The conversation it is a subagent of, which directs it.
    pub parent: Option<SessionParent>,
    /// This reader may not read it: the web's page says whose it is and asks to.
    #[serde(default)]
    pub sealed: bool,
    /// Who asked to read it, for a reader who can let them.
    #[serde(default)]
    pub asks_to_read: Vec<String>,
    /// Somebody who may not land it asked for it to be.
    #[serde(default)]
    pub land_requested: bool,
    /// How many files it landed that no commit holds yet, where this reader commits them.
    pub uncommitted: Option<u32>,
    /// It is kept for good and this reader's to start a new topic in ([`Request::NewTopic`]).
    #[serde(default)]
    pub topics: bool,
    /// The loop its next turn runs on ([`LoopChoice::id`]).
    pub harness: String,
    /// Whether it thinks before it answers and is served faster, as its last turn asked; absent where it said neither, or
    /// another model was picked since.
    pub thinking: Option<bool>,
    pub fast: Option<bool>,
}

/// One outside condition it waits on, or a time it set itself.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionWatch {
    pub id: String,
    pub note: String,
    /// A time rather than something checked.
    pub once: bool,
    pub interval_seconds: u32,
    /// When it gives up, or that time, in epoch milliseconds.
    pub deadline_at: f64,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionParent {
    pub id: String,
    pub title: Option<String>,
}

/// What a run is at while it goes on (the web's `ChatTurnStatus`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnNow {
    pub phase: TurnPhase,
    /// When it started, in epoch milliseconds.
    pub started_at: Option<f64>,
    /// The subagents it waits on.
    pub children: u32,
    /// The HTTP status its provider refused it with, and the try under way or next, which is due at `retry_at`.
    pub refused: Option<u32>,
    pub attempt: u32,
    pub retry_at: Option<f64>,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TurnPhase {
    /// Nothing of it has left for its provider yet.
    Preparing,
    Thinking,
    /// Its last row says the step it is on.
    Working,
    /// It waits on its subagents.
    Children,
    /// Its provider refused it, and it is tried again.
    Retrying,
    /// A person ended it.
    Stopping,
}

/// A conversation cut from another.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MadeFork {
    pub agent: String,
    /// Its title, where it has one.
    pub title: Option<String>,
}

/// The conversation another one started from.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CameFrom {
    pub agent: String,
    pub kind: CameFromKind,
    /// Its title, where it has one.
    pub title: Option<String>,
    /// It is no longer here to open.
    pub gone: bool,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum CameFromKind {
    /// Cut from its messages.
    Fork,
    /// Opened on its work, without its messages: to review it, to test it, or for the person's own ask.
    Review,
    Test,
    Ask,
}

/// An ask whose card is not in this conversation's rows: a need raised without waiting for it, or a card in another
/// conversation (a child's, or one the last reply pointed at).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AskElsewhere {
    /// The conversation it stands in.
    pub agent: String,
    /// The need, which the web answers at `/needs/<id>`; absent where the conversation itself is opened.
    pub need: Option<String>,
    /// What the need asks, or that conversation's title, where it has one.
    pub title: Option<String>,
    /// A card of this conversation's own, asked further up than the rows held here go: its conversation on the web draws it.
    #[serde(default)]
    pub above: bool,
}

/// What a reply asked of the person and offered to do besides (the web's `ChatLeftOpen`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LeftOver {
    /// The run whose reply said it: answers begun belong to that one.
    pub run: String,
    /// What waits on the person first, then what the agent offers. A message on its way names none of them.
    pub items: Vec<LeftItem>,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LeftItem {
    pub id: String,
    pub text: String,
    pub kind: LeftKind,
    /// Its own-words field opens as a secret's, for a reader who may give one.
    pub secret: bool,
    /// Done, or No to a question, ends it: the agent has nothing to do about it, so by itself it sends no message.
    pub ends: bool,
}

/// What an item wants of the person, which says the answers one press gives.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum LeftKind {
    /// Yes, No or You decide.
    YesNo,
    /// The person's own words, or You decide.
    Open,
    /// A step only the person can take: Done, or You do it.
    Errand,
    /// A password, a key or a code from the person: its field, or Skip.
    Secret,
    /// Work it offers: Do it, or Skip. Nobody has to answer it.
    Offer,
}

/// The answer to one item: a press, the person's own words or a secret, or a press with either.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LeftAnswer {
    pub id: String,
    pub pick: Option<LeftPick>,
    #[serde(default)]
    pub words: String,
    /// A value given as a secret: kept in the sandbox's store first, and answered as its reference.
    pub secret: Option<String>,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum LeftPick {
    Yes,
    No,
    /// "You decide".
    Decide,
    Done,
    /// "You do it".
    DoIt,
    /// An offer taken up.
    Do,
    /// Not needed: said of anything.
    Skip,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionJob {
    pub id: String,
    pub label: String,
    /// Epoch milliseconds.
    pub started_at: f64,
    /// Waiting for input nobody in the sandbox will give, since then (epoch milliseconds).
    pub waiting_since: Option<f64>,
    pub program: Option<String>,
    /// Left running for the person: it wakes nothing.
    #[serde(default)]
    pub handed: bool,
    #[serde(default)]
    pub ports: Vec<u32>,
    /// The web page that shows what it serves.
    pub preview: Option<String>,
    /// A stop was asked for, and it has not ended yet.
    #[serde(default)]
    pub stopping: bool,
    /// Its end wakes the conversation, which waits no longer than this (epoch milliseconds).
    pub wakes_until: Option<f64>,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum EndingKind {
    /// A Stop, or the daemon died under it.
    Stopped,
    /// A spent usage allowance.
    Limit,
    /// The provider refused it.
    Outage,
    /// The sandbox lost its internet connection under it.
    Offline,
    /// The provider's safety classifier stopped it partway.
    Flagged,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionPress {
    pub reason: EndingKind,
    /// The sandbox holds the refused turn whole, and whether it ran at all before it was refused.
    pub held: bool,
    pub ran: bool,
    /// When a spent allowance reopens, epoch milliseconds.
    pub resets_at: Option<f64>,
    /// What carries it on with nobody pressing, where something does.
    pub goes: Option<PressGoes>,
    /// When that is, epoch milliseconds, for one that goes at a time.
    pub goes_at: Option<f64>,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PressGoes {
    Time,
    /// Once the sandbox's internet connection is back.
    Online,
    /// Once the sandbox's memory has stayed free a while.
    Room,
    /// At once, on another account.
    Account,
}

/// Messages, or a Continue, booked for later: the soonest of them, which is what a conversation at rest waits for.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Booked {
    /// When it goes, epoch milliseconds; absent for one that waits on another agent.
    pub at: Option<f64>,
    /// That agent's title, where it is known.
    pub after: Option<String>,
    /// It waits for that agent's turn to end, not for its work to land.
    pub turn: bool,
}

/// A moment to book something for: `at`, or the end of another agent's work.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Booking {
    /// Epoch milliseconds.
    pub at: Option<f64>,
    /// `at` is when the spent allowance it would go on is back, not a time of the person's own.
    pub reopen: bool,
    pub after: Option<String>,
    /// With `after`: once its turn ends, not once its work lands.
    pub turn: bool,
}

/// Why messages wait: what the line under them says, and which presses it has.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum WaitingWhy {
    /// The sandbox has not taken them: this phone sends them once it answers.
    Unsent,
    /// They go by themselves as soon as the agent can take them.
    Free,
    /// Once the turn that runs ends.
    Turn,
    /// Once the card over the box is answered.
    Answer,
    /// With the turn a spent allowance holds, `at` its reopening.
    Held,
    /// Booked for later.
    Booked,
    /// Held until a person sends them: the turn was stopped.
    Stopped,
    /// Held: the turn they started was refused before it ran.
    Refused,
    /// The same, for want of memory, or of disk.
    Memory,
    Disk,
    /// The same, for the free trial, which has ended.
    Trial,
}

/// Messages that wait for one thing together, at the foot of their conversation.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaitingWords {
    pub why: WaitingWhy,
    pub messages: Vec<WaitingMessage>,
    /// When they go, epoch milliseconds, where that is known.
    pub at: Option<f64>,
    /// The agent they wait for, by id, and its title; none where that agent is gone.
    pub after: Option<String>,
    pub after_title: Option<String>,
    /// They wait for its turn to end, not for its work to land.
    pub turn: bool,
    /// The spent allowance `at` waits out, where that is what they were booked for: its provider, and the account named.
    pub reopen_provider: Option<String>,
    pub reopen_account: Option<String>,
    /// A Continue booked as the moment the turn a spent allowance holds goes again: said where that turn is (the strip over
    /// the box) and not at the foot.
    pub appointed: bool,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WaitingMessage {
    pub id: String,
    pub text: String,
    /// Workspace paths.
    pub files: Vec<String>,
    pub from: WaitingFrom,
    /// It carries the agent on from where its last turn stopped, rather than saying anything.
    pub continues: bool,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum WaitingFrom {
    Person,
    Sandbox,
    Agent,
}

/// An agent a message can wait for, and how its work reaches the workspace.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WaitTarget {
    pub agent: String,
    pub lands: WaitLands,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum WaitLands {
    Itself,
    /// Once somebody lands it.
    You,
    /// As the sandbox lands finished work (`SessionDefaults`).
    AsSet,
    /// It works in the workspace itself.
    Workspace,
}

/// What a conversation's next message starts from, and the ways it can.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NextMessage {
    /// What happens unless the message asks otherwise.
    pub suggested: NextWay,
    pub ways: Vec<NextStart>,
    /// It reads its whole context again, or a trimmed copy: said before a word is typed. Otherwise only over words.
    pub cold: bool,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum NextWay {
    /// The session as it is.
    Carry,
    /// A copy of it with older tool output cleared.
    Trim,
    /// A new session, opened on a summary or the latest messages.
    Fresh,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NextStart {
    pub way: NextWay,
    /// The context it starts from; absent where nobody measured it.
    pub tokens: Option<f64>,
    /// How many older tool outputs trimming clears.
    pub cleared: Option<u32>,
    /// A fresh start opens on a summary, not on the latest messages alone.
    pub summarized: bool,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WayOut {
    /// The conversation's own copy of the workspace will not come up: another model would fail the same way.
    pub workspace: bool,
    pub repeats: u32,
    /// The runner it is on, which cannot take its turns: moved here with its work, it goes on.
    pub runner: Option<String>,
}

/// A card waiting on a person, as the dock over the composer draws it whole.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AskCard {
    /// The row it was asked in, which "Show in chat" scrolls to.
    pub index: u32,
    pub card: CardRow,
    /// What it asks, in a line: a question's text, a plan's or a permission's title.
    pub label: String,
    /// Its words under the title, as plain text: a plan's steps, why a permission is asked, an offer's reason.
    pub body: Option<String>,
    /// A permission's command, whole.
    pub program: Option<String>,
    /// A permission's lasting yes past this conversation (a host kept on a secret's guard).
    pub keep_label: Option<String>,
    /// A permission no standing yes answers (a hard rule): no "allow everything".
    pub always_asks: bool,
    // Optional or empty in an ask an older core kept.
    /// Why it is asked, where that is a reason to be careful.
    #[serde(default)]
    pub caution: Option<String>,
    /// What a yes covers: where the money goes, who may release a secret, where a command runs, what a subagent runs on.
    #[serde(default)]
    pub facts: Vec<AskFact>,
    /// The change a held edit would make, a line of it to a line: `+ `, `- ` and two spaces before each.
    #[serde(default)]
    pub change: Option<String>,
    /// The write-up a plan or a question refers to.
    #[serde(default)]
    pub document: Option<AskDocument>,
    /// What its yes and its no are called, where they name what is said yes to.
    #[serde(default)]
    pub accept: Option<String>,
    #[serde(default)]
    pub refuse: Option<String>,
    /// The web's page its bright press opens: where a connection is set up, the browser the agent waits at.
    #[serde(default)]
    pub opens: Option<String>,
    /// What it would run on is a proposal, which the web's card can change before the yes.
    #[serde(default)]
    pub repoints: bool,
}

/// A line of what a card says of itself: a value under what it is, or by itself.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AskFact {
    pub label: Option<String>,
    pub value: String,
    /// An address, a path or a command: in the code face, and never cut, for one that is could be another's.
    pub code: bool,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AskDocument {
    pub title: String,
    /// Its words, as plain text.
    pub text: String,
}

/// What a long press on a row offers: the cut it acts at (above a person's message, or below the turn pressed) and what
/// the message there allows.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageActions {
    /// The person's message below the cut, which Edit and Rewind name; absent at the end of the conversation.
    pub message_id: Option<String>,
    /// Its words, for Edit and for a fork's composer.
    pub message_text: Option<String>,
    /// The message has a saved state to go back to.
    pub anchored: bool,
    /// The message is a person's own words (not one the sandbox composed): Edit is offered.
    pub editable: bool,
    /// The cut is below everything: only "Fork the whole conversation".
    pub whole: bool,
    /// The cut is above the first message: a fork there would keep nothing.
    pub head: bool,
    /// How many recorded messages a fork at the cut copies in.
    pub keep: u32,
    /// How many messages a rewind to the cut drops.
    pub drops: u32,
    /// The conversations cut here already.
    pub forks: Vec<MadeFork>,
    /// The pressed row's words as plain text, for Read aloud and Report; absent for a row that is not an agent's words.
    pub speech: Option<String>,
    /// The pressed message as it was written, an agent's in its markdown, for Copy and Share; absent for a row that is no message.
    pub words: Option<String>,
    /// When the pressed row was sent or opened, in epoch milliseconds: the row itself shows a clock at most.
    pub at: Option<f64>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requests_and_events_cross_as_tagged_json() {
        let request: Request =
            serde_json::from_str(r#"{"type":"Ping","content":{"echo":"hi"}}"#).unwrap();
        assert_eq!(request, Request::Ping { echo: "hi".into() });
        let event = Event::Reply {
            id: 7,
            outcome: Outcome::Pong { echo: "hi".into() },
        };
        assert_eq!(
            serde_json::to_string(&event).unwrap(),
            r#"{"type":"Reply","content":{"id":7,"outcome":{"type":"Pong","content":{"echo":"hi"}}}}"#
        );
    }

    // The JSON the app's own test pins (ComposerTest.aSendCarriesItsChoicesAsTheCoreReadsThem): Kotlin leaves every
    // unset choice out, and an app from before the options sends none at all.
    #[test]
    fn a_send_carries_the_composers_choices_as_the_app_writes_them() {
        let request: Request = serde_json::from_str(concat!(
            r#"{"type":"Send","content":{"text":"hi","attachments":[".intentic/records/artifacts/attachments/u/a.png"],"#,
            r#""options":{"mentions":["src/a.rs"],"provider":"codex","model":"gpt-5","auto":false,"isolated":true,"#,
            r#""sendAt":1.8E12,"sendAfterTurn":false}}}"#
        ))
        .unwrap();
        let Request::Send { agent, options, .. } = request else {
            panic!("not a send: {request:?}");
        };
        assert_eq!(agent, None);
        assert_eq!(
            options,
            SendOptions {
                mentions: vec!["src/a.rs".into()],
                provider: Some("codex".into()),
                model: Some("gpt-5".into()),
                isolated: Some(true),
                send_at: Some(1.8e12),
                ..SendOptions::default()
            }
        );
        let older: Request = serde_json::from_str(
            r#"{"type":"Send","content":{"agent":"a1","text":"hi","attachments":[]}}"#,
        )
        .unwrap();
        assert!(
            matches!(older, Request::Send { options, .. } if options == SendOptions::default())
        );
    }
}
