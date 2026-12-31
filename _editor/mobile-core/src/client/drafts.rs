//! A person's unsent words, one set per conversation and sandbox. The sandbox holds them (`schemas/composer-drafts.ts`),
//! so every device of theirs shows the same ones; the copy here is what the composer reads and writes at once, and what
//! keeps words typed with no connection until there is one.
//!
//! The one rule above the rest, as in the web's `heldDraft.ts`: no words go unseen. An edit made from older words than
//! the ones held now keeps both. Only words already sent, or cleared by the person, go.

use super::act::conversation_id;
use super::{Client, EMAIL, board_key, link::now};
use crate::bridge::{DraftCard, DraftWords, Event, Outcome};
use crate::session::SessionError;
use crate::wire::Millis;
use crate::wire::act::ARCHIVED;
use crate::wire::agents::{AgentSummary, AgentsList};
use crate::wire::drafts::{
    CLEAR_DRAFT, ComposerDraft, ComposerDrafts, DRAFTS, DraftClear, DraftWrite, DraftWritten,
    WRITE_DRAFT, Words,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

/// How many unanswered writes of one draft are remembered.
const TRIED_KEPT: usize = 20;

fn drafts_key(sandbox: &str) -> String {
    format!("drafts:{sandbox}")
}

/// A sandbox's drafts as the store keeps them.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
struct Kept {
    /// By conversation, which need not exist yet.
    drafts: BTreeMap<String, Held>,
    /// The conversation the New agent box's words will open. Its draft is always among `drafts`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    new: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
struct Held {
    #[serde(flatten)]
    words: Words,
    /// When a composer first held them unsent.
    since: Millis,
    /// The sandbox's copy this one last agreed with; absent until the sandbox has held these words.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    synced: Option<Synced>,
    /// Changed here since, waiting to be written. Pending with no words is a clear on its way.
    #[serde(default)]
    pending: bool,
    /// The words of writes that got no answer, any of which the sandbox may have taken: met there, they are this phone's
    /// own and not another device's.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    tried: Vec<String>,
    /// Whether the conversation they are for was ever started: one that was and is off the board is archived, and its
    /// words wait there with it. Absent until the board or the archive said.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    started: Option<bool>,
    /// Why the sandbox would not take a message that came back into them, until they are changed here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    refused: Option<String>,
}

/// What each composer shows: its words, and why they came back.
type Boxes = BTreeMap<Option<String>, (DraftWords, Option<String>)>;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Synced {
    revision: u64,
    text: String,
    #[serde(default)]
    attachments: Vec<String>,
}

impl From<&ComposerDraft> for Synced {
    fn from(theirs: &ComposerDraft) -> Synced {
        Synced {
            revision: theirs.revision,
            text: theirs.words.text.clone(),
            attachments: theirs.words.attachments.clone(),
        }
    }
}

impl From<&Words> for DraftWords {
    fn from(words: &Words) -> DraftWords {
        DraftWords {
            text: words.text.clone(),
            attachments: words.attachments.clone(),
        }
    }
}

/// Something to send: words beyond whitespace, or a file.
fn holds(words: &Words) -> bool {
    !words.text.trim().is_empty() || !words.attachments.is_empty()
}

/// The same words and files, whoever they are for.
fn same(left: &Words, right: &Words) -> bool {
    left.text == right.text && left.attachments == right.attachments
}

/// Two texts for one message, kept both, `theirs` ahead of `mine`. One already holding the other is just the longer.
fn joined_text(theirs: &str, mine: &str) -> String {
    if theirs.contains(mine) {
        theirs.to_owned()
    } else if mine.contains(theirs) {
        mine.to_owned()
    } else {
        format!("{}\n\n{}", theirs.trim_end(), mine.trim_start())
    }
}

/// What a composer's edit leaves of the words `held`: it turned `was`, what it last read or kept, into `now`. Mostly
/// those are the words held; when they moved since, the edit keeps them beside its own.
fn edited(held: &DraftWords, was: &DraftWords, now: DraftWords) -> DraftWords {
    // Words this composer's were joined under before it was told: only its own part changes.
    let ahead = held
        .text
        .strip_suffix(&was.text)
        .filter(|ahead| !was.text.is_empty() && ahead.ends_with("\n\n"));
    let text = match ahead {
        _ if held.text == was.text => now.text,
        Some(ahead) if now.text.trim().is_empty() => ahead.trim_end().to_owned(),
        Some(ahead) => format!("{ahead}{}", now.text),
        None => joined_text(&held.text, &now.text),
    };
    let attachments = if held.attachments == was.attachments {
        now.attachments
    } else {
        let stays =
            |file: &&String| now.attachments.contains(file) || !was.attachments.contains(file);
        let added =
            |file: &&String| !held.attachments.contains(file) && !was.attachments.contains(file);
        held.attachments
            .iter()
            .filter(stays)
            .chain(now.attachments.iter().filter(added))
            .cloned()
            .collect()
    };
    DraftWords { text, attachments }
}

impl Held {
    fn from_sandbox(theirs: &ComposerDraft) -> Held {
        Held {
            words: theirs.words.clone(),
            since: theirs.since,
            synced: Some(theirs.into()),
            pending: false,
            tried: Vec::new(),
            started: None,
            refused: None,
        }
    }

    /// The sandbox's copy in this one's place.
    fn replaced(self, theirs: &ComposerDraft) -> Held {
        Held {
            started: self.started,
            ..Held::from_sandbox(theirs)
        }
    }

    /// Nothing typed here since this copy last agreed with the sandbox.
    fn unchanged(&self) -> bool {
        self.synced.as_ref().is_some_and(|synced| {
            synced.text == self.words.text && synced.attachments == self.words.attachments
        })
    }

    /// This copy once the sandbox is known to hold `theirs`, which it was not edited from.
    fn met(self, theirs: &ComposerDraft) -> Held {
        if self.tried.contains(&theirs.words.text) && !same(&self.words, &theirs.words) {
            // A write of this phone's own whose answer never came: this copy went on from it.
            return Held {
                synced: Some(theirs.into()),
                pending: true,
                tried: Vec::new(),
                ..self
            };
        }
        if same(&self.words, &theirs.words) || self.unchanged() || !holds(&self.words) {
            // Nothing of its own to keep: no edit here since, or a clear that newer words outlive.
            return self.replaced(theirs);
        }
        let mut words = theirs.words.clone();
        words.text = joined_text(&words.text, &self.words.text);
        for file in self.words.attachments {
            if !words.attachments.contains(&file) {
                words.attachments.push(file);
            }
        }
        words.serves = self.words.serves.or(words.serves);
        words.fork_of = self.words.fork_of.or(words.fork_of);
        words.fresh_of = self.words.fresh_of.or(words.fresh_of);
        Held {
            words,
            synced: Some(theirs.into()),
            pending: true,
            tried: Vec::new(),
            ..self
        }
    }
}

impl Kept {
    /// The draft of `agent`'s composer, or of the New agent box without one.
    fn of(&self, agent: Option<&str>) -> Option<&Held> {
        self.drafts.get(agent.or(self.new.as_deref())?)
    }

    /// What every composer shows, the New agent box under no conversation.
    fn boxes(&self) -> Boxes {
        self.drafts
            .iter()
            .map(|(id, held)| {
                let agent = (self.new.as_ref() != Some(id)).then(|| id.clone());
                (agent, (DraftWords::from(&held.words), held.refused.clone()))
            })
            .collect()
    }

    /// Keeps `held` as `id`'s draft while it says anything the sandbox may not know.
    fn put(&mut self, id: &str, held: Held) {
        if holds(&held.words) || held.synced.is_some() || !held.tried.is_empty() {
            self.drafts.insert(id.to_owned(), held);
        } else {
            self.drop(id);
        }
    }

    fn drop(&mut self, id: &str) {
        self.drafts.remove(id);
        self.new.take_if(|new| new == id);
    }

    /// `agent`'s composer turned `was` into `now`. Answers what is held after it.
    fn edit(
        &mut self,
        agent: Option<String>,
        was: &DraftWords,
        now: DraftWords,
        at: Millis,
    ) -> DraftWords {
        let blank = now.text.trim().is_empty() && now.attachments.is_empty();
        let id = match agent.or_else(|| self.new.clone()) {
            Some(id) => id,
            None if blank => return now,
            None => match conversation_id() {
                Ok(id) => self.new.insert(id).clone(),
                // No id to keep them under: they stay in the box.
                Err(_) => return now,
            },
        };
        let mut held = self.drafts.get(&id).cloned().unwrap_or_default();
        if self.new.as_ref() == Some(&id) {
            held.started = Some(false);
        }
        let before = DraftWords::from(&held.words);
        let after = edited(&before, was, now);
        if after != before {
            let since = if holds(&held.words) { held.since } else { at };
            let words = Words {
                text: after.text.clone(),
                attachments: after.attachments.clone(),
                ..held.words
            };
            let next = Held {
                words,
                since,
                pending: true,
                // An edit made before the box was told of the words that came back is no answer to why they did.
                refused: held.refused.filter(|_| was != &before),
                ..held
            };
            self.put(&id, next);
        }
        after
    }

    /// `back`, a message of `id`'s that did not go, comes back ahead of what its composer holds. `refused`: why the
    /// sandbox would not take it. `fresh`: it was to open the conversation.
    fn come_back(
        &mut self,
        id: &str,
        back: DraftWords,
        refused: Option<String>,
        fresh: bool,
        at: Millis,
    ) {
        let mut held = self.drafts.get(id).cloned().unwrap_or_default();
        if !holds(&held.words) {
            held.since = at;
        }
        held.words.text = joined_text(&back.text, &held.words.text);
        let mut files = back.attachments;
        for file in std::mem::take(&mut held.words.attachments) {
            if !files.contains(&file) {
                files.push(file);
            }
        }
        held.words.attachments = files;
        held.pending = true;
        held.refused = refused.or(held.refused);
        if fresh {
            held.started = Some(false);
        }
        self.put(id, held);
    }

    /// The sandbox's own list of the drafts.
    fn read(&mut self, list: &ComposerDrafts) {
        for theirs in &list.drafts {
            let next = match self.drafts.remove(&theirs.conversation_id) {
                None => Held::from_sandbox(theirs),
                Some(mine) => {
                    let agreed = mine.synced.as_ref().map_or(0, |synced| synced.revision);
                    if agreed >= theirs.revision {
                        mine
                    } else if mine.pending {
                        mine.met(theirs)
                    } else {
                        mine.replaced(theirs)
                    }
                }
            };
            self.drafts.insert(theirs.conversation_id.clone(), next);
        }
        let unlisted: Vec<(String, Option<u64>)> = self
            .drafts
            .iter()
            .filter(|(id, _)| {
                list.drafts
                    .iter()
                    .all(|theirs| &theirs.conversation_id != *id)
            })
            .map(|(id, held)| {
                (
                    id.clone(),
                    held.synced.as_ref().map(|synced| synced.revision),
                )
            })
            .collect();
        for (id, agreed) in unlisted {
            // One agreed after the read, or never held there, says nothing by its absence.
            if agreed.is_some_and(|agreed| list.revision.is_some_and(|read| agreed <= read)) {
                self.gone(&id);
            }
        }
    }

    /// The sandbox let `id`'s draft go: sent, or cleared, on another device. Words typed here since are a draft of their
    /// own. The New agent box's go on under another conversation, since the one they were for may have started.
    fn gone(&mut self, id: &str) {
        let fresh = self.new.as_deref() == Some(id);
        let mine = self.drafts.get(id).cloned();
        self.drop(id);
        let Some(mine) = mine.filter(|mine| mine.pending && !mine.unchanged()) else {
            return;
        };
        let id = match fresh.then(conversation_id) {
            Some(Ok(other)) => self.new.insert(other).clone(),
            _ => id.to_owned(),
        };
        let left = Held {
            synced: None,
            tried: Vec::new(),
            ..mine
        };
        self.put(&id, left);
    }

    /// The sandbox's answer to a write or a clear of `sent`, this copy as it was when the call left.
    fn answered(&mut self, id: &str, sent: &Held, answer: &DraftWritten) {
        let Some(mine) = self.drafts.get(id).cloned() else {
            return;
        };
        let pending = !same(&mine.words, &sent.words);
        let next = match (&answer.draft, answer.conflict) {
            (None, Some(_)) => return self.gone(id),
            (Some(theirs), Some(_)) => mine.met(theirs),
            (theirs, None) => Held {
                since: theirs.as_ref().map_or(mine.since, |theirs| theirs.since),
                synced: theirs.as_ref().map(Synced::from),
                pending,
                tried: Vec::new(),
                ..mine
            },
        };
        self.put(id, next);
    }

    /// The New agent box, holding `was`, came to hold `now`, and lets it go as a draft of its own.
    fn park(&mut self, was: &DraftWords, now: DraftWords, at: Millis) {
        self.edit(None, was, now, at);
        self.new = None;
    }

    /// The New agent box holds `id`'s draft from now on; what it held stays under the conversation it was for.
    fn take(&mut self, id: &str) {
        if self.drafts.contains_key(id) {
            self.new = Some(id.to_owned());
        }
    }

    /// The drafts no composer on screen by itself shows: those that will open a conversation, the New agent box's aside,
    /// newest first; and those of the conversations `board` holds.
    fn cards(&self, board: &HashSet<&str>) -> (Vec<DraftCard>, Vec<DraftCard>) {
        let card = |(id, held): (&String, &Held)| DraftCard {
            agent: id.clone(),
            words: DraftWords::from(&held.words),
            since: held.since.0 as f64,
        };
        let (agents, others): (Vec<_>, Vec<_>) = self
            .drafts
            .iter()
            .filter(|(id, held)| holds(&held.words) && self.new.as_ref() != Some(id))
            .partition(|(id, _)| board.contains(id.as_str()));
        let mut fresh: Vec<DraftCard> = others
            .into_iter()
            .filter(|(_, held)| held.started == Some(false))
            .map(card)
            .collect();
        fresh.sort_by(|left, right| right.since.total_cmp(&left.since));
        (fresh, agents.into_iter().map(card).collect())
    }

    /// Which conversations the drafts are for were ever started, from the ones `board` holds: whether any it does not
    /// hold is still to be looked for in the archive.
    fn seen(&mut self, board: &HashSet<&str>) -> bool {
        for (id, held) in &mut self.drafts {
            if board.contains(id.as_str()) {
                held.started = Some(true);
            }
        }
        self.drafts.values().any(|held| held.started.is_none())
    }

    /// The archive holds `archived`: any other conversation never seen on the board was never started.
    fn looked(&mut self, archived: &HashSet<&str>) {
        for (id, held) in &mut self.drafts {
            held.started
                .get_or_insert_with(|| archived.contains(id.as_str()));
        }
    }

    /// The New agent box's words went as the first message of the conversation this names, if they were a draft.
    fn sent_new(&mut self, at: Millis) -> Option<String> {
        let id = self.new.clone()?;
        let (was, _) = self.boxes().remove(&None)?;
        self.edit(None, &was, DraftWords::default(), at);
        self.new = None;
        Some(id)
    }
}

/// What this run knows of the drafts beside what is kept.
#[derive(Default)]
pub(super) struct Drafts {
    /// Whose words are being written, by sandbox and conversation: one call per draft at a time.
    writing: HashSet<(String, String)>,
    /// The open sandbox, and how often its link has said hello.
    sandbox: String,
    hello: u64,
    /// How many of the drafts' moves in that sandbox's run are held here (`generation`), once a list said.
    known: Option<u64>,
    /// The latest move a push named while words were being written, decided once they are: mostly it was that write.
    owed: Option<u64>,
    /// The drafts as last said ([`Event::Drafts`]).
    said: Option<Event>,
}

impl Drafts {
    /// The sandbox said hello (`named` is none) or named its latest move: whether its list is to be read. Not when every
    /// move it names was made here, which is most of them: each pause in typing makes one.
    fn behind(&mut self, sandbox: &str, named: Option<u64>) -> bool {
        let Some(named) = named else {
            // A restarted daemon counts from zero.
            self.sandbox = sandbox.to_owned();
            self.hello += 1;
            self.known = None;
            self.owed = None;
            return true;
        };
        if self.known.is_some_and(|known| named <= known) {
            return false;
        }
        if self.writing.iter().any(|(at, _)| at == sandbox) {
            self.owed = self.owed.max(Some(named));
            return false;
        }
        true
    }

    /// The count a call to `sandbox` is made under; an answer from before the next hello may carry an older run's.
    fn count(&self, sandbox: &str) -> Option<u64> {
        (self.sandbox == sandbox).then_some(self.hello)
    }

    /// The move a write made here. It is held once every move before it is.
    fn made(&mut self, count: Option<u64>, generation: Option<u64>) {
        if count == Some(self.hello) && generation == self.known.map(|known| known + 1) {
            self.known = generation;
        }
    }

    /// The latest move to look at now that no words of `sandbox` are being written, if a push named one meanwhile.
    fn settled(&mut self, sandbox: &str) -> Option<u64> {
        let writing = self.writing.iter().any(|(at, _)| at == sandbox);
        if self.sandbox == sandbox && !writing {
            self.owed.take()
        } else {
            None
        }
    }

    /// A list read at `generation`: false when a later one was taken already.
    fn listed(&mut self, count: Option<u64>, generation: Option<u64>) -> bool {
        if count != Some(self.hello) {
            return true;
        }
        if generation < self.known {
            return false;
        }
        self.known = generation;
        true
    }
}

impl Client {
    /// Changes `sandbox`'s kept drafts, one change at a time.
    fn change_drafts<T>(
        &self,
        sandbox: &str,
        change: impl FnOnce(&mut Drafts, &mut Kept) -> T,
    ) -> Option<T> {
        let mut drafts = self.drafts.lock().ok()?;
        let mut kept: Kept = self
            .stored(|store| store.get_json(&drafts_key(sandbox)))
            .unwrap_or_default();
        let before = kept.clone();
        let answer = change(&mut drafts, &mut kept);
        drop(drafts);
        if kept != before {
            self.stored(|store| store.put_json(&drafts_key(sandbox), &kept));
            self.say_drafts(sandbox);
        }
        Some(answer)
    }

    /// Says the drafts `sandbox`'s board shows, where they moved.
    pub(super) fn say_drafts(&self, sandbox: &str) {
        let Ok(mut drafts) = self.drafts.lock() else {
            return;
        };
        let kept: Kept = self
            .stored(|store| store.get_json(&drafts_key(sandbox)))
            .unwrap_or_default();
        let roster = self.roster(sandbox);
        let (fresh, agents) = kept.cards(&roster.iter().map(|agent| agent.id.as_str()).collect());
        let said = Event::Drafts {
            sandbox: sandbox.to_owned(),
            fresh,
            agents,
        };
        if drafts.said.as_ref() != Some(&said) {
            drafts.said = Some(said.clone());
            self.emit(said);
        }
    }

    pub(super) fn forget_drafts(&self) {
        if let Ok(mut drafts) = self.drafts.lock() {
            drafts.said = None;
        }
    }

    /// A change the sandbox made: each composer whose words it moved is told.
    fn hear_drafts(&self, sandbox: &str, change: impl FnOnce(&mut Drafts, &mut Kept)) {
        let (before, mut after) = self
            .change_drafts(sandbox, |drafts, kept| {
                let before = kept.boxes();
                change(drafts, kept);
                (before, kept.boxes())
            })
            .unwrap_or_default();
        for agent in before.keys() {
            after.entry(agent.clone()).or_default();
        }
        for (agent, shown) in after {
            if before.get(&agent) != Some(&shown) {
                let (words, refused) = shown;
                self.emit(Event::Draft {
                    sandbox: sandbox.to_owned(),
                    agent,
                    words,
                    refused,
                });
            }
        }
    }

    /// Words of `agent`'s that did not go are its composer's again ([`Kept::come_back`]).
    pub(super) fn words_back(
        &'static self,
        sandbox: &str,
        agent: &str,
        back: DraftWords,
        refused: Option<String>,
        fresh: bool,
    ) {
        self.hear_drafts(sandbox, |_, kept| {
            kept.come_back(agent, back, refused, fresh, now());
        });
        self.write_drafts(sandbox, false);
    }

    pub(super) async fn keep_draft(
        &'static self,
        agent: Option<String>,
        was: DraftWords,
        words: DraftWords,
    ) {
        let Some(sandbox) = self.state().await.open.clone() else {
            return;
        };
        let held = self.change_drafts(&sandbox, |_, kept| {
            let held = kept.edit(agent.clone(), &was, words.clone(), now());
            let refused = kept.of(agent.as_deref());
            (held, refused.and_then(|draft| draft.refused.clone()))
        });
        if let Some((words, refused)) = held.filter(|(held, _)| held != &words) {
            self.emit(Event::Draft {
                sandbox: sandbox.clone(),
                agent,
                words,
                refused,
            });
        }
        self.write_drafts(&sandbox, false);
    }

    pub(super) async fn park_draft(&'static self, was: DraftWords, words: DraftWords) {
        let Some(sandbox) = self.state().await.open.clone() else {
            return;
        };
        self.change_drafts(&sandbox, |_, kept| kept.park(&was, words, now()));
        self.write_drafts(&sandbox, false);
    }

    pub(super) async fn take_draft(&self, agent: &str) -> Outcome {
        let sandbox = self.state().await.open.clone();
        if let Some(sandbox) = sandbox {
            self.hear_drafts(&sandbox, |_, kept| kept.take(agent));
        }
        self.draft(None).await
    }

    pub(super) async fn draft(&self, agent: Option<&str>) -> Outcome {
        let sandbox = self.state().await.open.clone();
        let words = sandbox
            .and_then(|sandbox| {
                self.change_drafts(&sandbox, |_, kept| {
                    let held = kept.of(agent)?;
                    Some((DraftWords::from(&held.words), held.refused.clone()))
                })
            })
            .flatten();
        let (words, refused) = words.unwrap_or_default();
        Outcome::Draft { words, refused }
    }

    /// The conversation a first message opens: the one its words were a draft for, so the draft another device shows
    /// becomes it. One that device has started meanwhile is left to it.
    pub(super) fn new_conversation(&'static self, sandbox: &str) -> Result<String, SessionError> {
        let drafted = self
            .change_drafts(sandbox, |_, kept| kept.sent_new(now()))
            .flatten();
        self.write_drafts(sandbox, false);
        let board: Vec<AgentSummary> = self
            .stored(|store| store.get_json(&board_key(sandbox)))
            .unwrap_or_default();
        drafted
            .filter(|id| board.iter().all(|card| &card.id != id))
            .map_or_else(conversation_id, Ok)
    }

    /// The open sandbox's drafts moved, up to `named`; without it, its link said hello.
    pub(super) fn drafts_moved(&'static self, sandbox: &str, named: Option<u64>) {
        let behind = self
            .drafts
            .lock()
            .is_ok_and(|mut drafts| drafts.behind(sandbox, named));
        if behind {
            let sandbox = sandbox.to_owned();
            self.spawn(async move {
                self.read_drafts(&sandbox).await;
            });
        }
    }

    /// Reads the sandbox's drafts into the copy here, then writes what it holds that the sandbox does not.
    async fn read_drafts(&'static self, sandbox: &str) -> bool {
        let count = self.drafts.lock().ok().and_then(|it| it.count(sandbox));
        let list: ComposerDrafts = match self.read(sandbox, DRAFTS.path).await {
            Ok(list) => list,
            Err(error) => {
                log::info!("drafts: {error}");
                return false;
            }
        };
        if self.stored(|store| store.get(EMAIL)).is_none() {
            // Signed out while it was read.
            return false;
        }
        self.hear_drafts(sandbox, |drafts, kept| {
            if drafts.listed(count, list.generation) {
                kept.read(&list);
            }
        });
        self.place_drafts(sandbox).await;
        self.write_drafts(sandbox, true);
        true
    }

    /// Finds out which of the drafts are for a conversation that was archived, asking the archive only for one neither the
    /// board nor an earlier look has placed.
    async fn place_drafts(&self, sandbox: &str) {
        let roster = self.roster(sandbox);
        let board = roster.iter().map(|agent| agent.id.as_str()).collect();
        if self.change_drafts(sandbox, |_, kept| kept.seen(&board)) != Some(true) {
            return;
        }
        match self.read::<AgentsList>(sandbox, ARCHIVED.path).await {
            Ok(list) => {
                let archived = list.agents.iter().map(|agent| agent.id.as_str()).collect();
                self.change_drafts(sandbox, |_, kept| kept.looked(&archived));
            }
            Err(error) => log::info!("the archive, for the drafts: {error}"),
        }
    }

    /// Writes each draft that waits, unless it is being written, which picks the edit up. `read`: the list was just read.
    fn write_drafts(&'static self, sandbox: &str, read: bool) {
        let due = self.change_drafts(sandbox, |drafts, kept| {
            kept.drafts
                .iter()
                .filter(|(_, held)| held.pending)
                .map(|(id, _)| id.clone())
                .filter(|id| drafts.writing.insert((sandbox.to_owned(), id.clone())))
                .collect::<Vec<_>>()
        });
        for id in due.unwrap_or_default() {
            self.spawn(self.write_draft(sandbox.to_owned(), id, read));
        }
    }

    /// Writes `id`'s draft until the sandbox holds what this copy does. A call with no answer leaves it waiting, for the
    /// next edit or the next hello.
    async fn write_draft(&'static self, sandbox: String, id: String, mut read: bool) {
        let mut went = true;
        while let Some(sent) = self.due_draft(&sandbox, &id, read) {
            // A write naming no revision goes over whatever the sandbox holds, so what it holds is read first.
            went = if sent.synced.is_none() && !read {
                read = self.read_drafts(&sandbox).await;
                read
            } else {
                read = false;
                self.send_draft(&sandbox, &id, &sent).await
            };
            if !went {
                if let Ok(mut drafts) = self.drafts.lock() {
                    drafts.writing.remove(&(sandbox.clone(), id));
                }
                break;
            }
        }
        let owed = self
            .drafts
            .lock()
            .ok()
            .and_then(|mut drafts| drafts.settled(&sandbox));
        if owed.is_some() {
            self.drafts_moved(&sandbox, owed);
        }
        if went {
            // Words the answer moved to a conversation of their own, and any an earlier call left waiting.
            self.write_drafts(&sandbox, false);
        }
    }

    /// `id`'s draft while it waits to be written; once it does not, nobody is writing it any more.
    fn due_draft(&self, sandbox: &str, id: &str, read: bool) -> Option<Held> {
        self.change_drafts(sandbox, |drafts, kept| {
            let held = kept.drafts.get(id).filter(|held| held.pending).cloned();
            // Words let go before the sandbox ever held them: nothing there to clear.
            let unknown = held.as_ref().is_some_and(|held| {
                !holds(&held.words) && held.synced.is_none() && (read || held.tried.is_empty())
            });
            if unknown {
                kept.drop(id);
            }
            if held.is_none() || unknown {
                drafts.writing.remove(&(sandbox.to_owned(), id.to_owned()));
                return None;
            }
            held
        })
        .flatten()
    }

    /// One write of `sent`, or its clear when it holds nothing: whether the sandbox answered.
    async fn send_draft(&self, sandbox: &str, id: &str, sent: &Held) -> bool {
        let revision = sent.synced.as_ref().map(|synced| synced.revision);
        let count = self.drafts.lock().ok().and_then(|it| it.count(sandbox));
        let answer: Result<DraftWritten, SessionError> = if holds(&sent.words) {
            self.change_drafts(sandbox, |_, kept| {
                if let Some(held) = kept.drafts.get_mut(id) {
                    held.tried.push(sent.words.text.clone());
                    let over = held.tried.len().saturating_sub(TRIED_KEPT);
                    held.tried.drain(..over);
                }
            });
            let write = DraftWrite {
                id: id.to_owned(),
                words: sent.words.clone(),
                since: Some(sent.since),
                base: revision,
            };
            self.post_input(sandbox, WRITE_DRAFT, &write).await
        } else {
            let clear = DraftClear {
                id: id.to_owned(),
                revision,
            };
            self.post_input(sandbox, CLEAR_DRAFT, &clear).await
        };
        match answer {
            Ok(answer) => {
                self.hear_drafts(sandbox, |drafts, kept| {
                    drafts.made(count, answer.generation);
                    kept.answered(id, sent, &answer);
                });
                true
            }
            Err(error) => {
                log::info!("the draft of {id} waits: {error}");
                false
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(text: &str) -> DraftWords {
        DraftWords {
            text: text.into(),
            attachments: Vec::new(),
        }
    }

    fn theirs(id: &str, text: &str, revision: u64) -> ComposerDraft {
        ComposerDraft {
            conversation_id: id.into(),
            words: Words {
                text: text.into(),
                ..Words::default()
            },
            since: Millis(1),
            revision,
        }
    }

    fn list(drafts: &[ComposerDraft], revision: u64) -> ComposerDrafts {
        ComposerDrafts {
            drafts: drafts.to_vec(),
            revision: Some(revision),
            generation: Some(1),
            reactions: serde_json::json!({}),
        }
    }

    /// `kept` after the composer of `agent`, holding `was`, came to hold `now`.
    fn typed(kept: &mut Kept, agent: &str, was: &str, now: &str) -> String {
        kept.edit(Some(agent.into()), &said(was), said(now), Millis(5))
            .text
    }

    fn text(kept: &Kept, agent: Option<&str>) -> Option<String> {
        kept.of(agent).map(|held| held.words.text.clone())
    }

    /// A conversation whose words the sandbox and this copy agree on.
    fn agreed(id: &str, words: &str, revision: u64) -> Kept {
        let mut kept = Kept::default();
        kept.read(&list(&[theirs(id, words, revision)], revision));
        kept
    }

    #[test]
    fn an_edit_made_from_older_words_keeps_the_newer_ones_beside_it() {
        let mut kept = agreed("c", "from the desktop", 3);
        // The composer had not heard of them, and goes on typing before it does.
        assert_eq!(
            typed(&mut kept, "c", "", "mine"),
            "from the desktop\n\nmine"
        );
        assert_eq!(
            typed(&mut kept, "c", "mine", "mine too"),
            "from the desktop\n\nmine too"
        );
        // Its own part sent, the rest is still unsent.
        assert_eq!(typed(&mut kept, "c", "mine too", ""), "from the desktop");
        // A box emptied from older words does not empty the newer ones.
        assert_eq!(typed(&mut kept, "c", "from the", ""), "from the desktop");
        assert_eq!(typed(&mut kept, "c", "from the desktop", ""), "");
    }

    #[test]
    fn files_change_only_as_the_composer_changed_them() {
        let files = |names: &[&str]| DraftWords {
            text: String::new(),
            attachments: names.iter().map(|name| name.to_string()).collect(),
        };
        let after = edited(
            &files(&["a", "theirs"]),
            &files(&["a", "b"]),
            files(&["b", "c"]),
        );
        assert_eq!(after, files(&["theirs", "c"]));
    }

    #[test]
    fn words_typed_before_the_sandbox_was_read_are_kept_beside_its_own() {
        let mut kept = Kept::default();
        typed(&mut kept, "c", "", "typed on the train");
        kept.read(&list(&[theirs("c", "typed at the desk", 4)], 4));
        let held = kept.of(Some("c")).unwrap();
        assert_eq!(held.words.text, "typed at the desk\n\ntyped on the train");
        assert!(held.pending);
        assert_eq!(held.synced.as_ref().unwrap().revision, 4);
        // A copy with no edit of its own is the sandbox's.
        let mut kept = agreed("c", "old", 4);
        kept.read(&list(&[theirs("c", "new", 5)], 5));
        assert_eq!(text(&kept, Some("c")).as_deref(), Some("new"));
        assert!(!kept.of(Some("c")).unwrap().pending);
    }

    #[test]
    fn a_conflict_keeps_both_and_goes_again_from_the_newer() {
        let mut kept = agreed("c", "fix", 4);
        typed(&mut kept, "c", "fix", "fix the login");
        let sent = kept.of(Some("c")).cloned().unwrap();
        let conflict = |draft| DraftWritten {
            draft,
            conflict: Some(crate::wire::True),
            generation: None,
        };
        kept.answered("c", &sent, &conflict(Some(theirs("c", "leave it", 6))));
        let held = kept.of(Some("c")).unwrap();
        assert_eq!(held.words.text, "leave it\n\nfix the login");
        assert_eq!(
            (held.pending, held.synced.as_ref().unwrap().revision),
            (true, 6)
        );
        // Sent from the desktop meanwhile: only words typed since are still a draft.
        kept.answered("c", &sent, &conflict(None));
        assert!(kept.of(Some("c")).unwrap().synced.is_none());
        let mut kept = agreed("c", "fix", 4);
        kept.answered("c", &sent, &conflict(None));
        assert_eq!(kept, Kept::default());
    }

    #[test]
    fn a_write_whose_answer_was_lost_is_not_another_devices() {
        let mut kept = agreed("c", "fix", 4);
        typed(&mut kept, "c", "fix", "fix the login");
        kept.drafts.get_mut("c").unwrap().tried = vec!["fix the login".into()];
        typed(&mut kept, "c", "fix the login", "fix a login");
        kept.read(&list(&[theirs("c", "fix the login", 5)], 5));
        let held = kept.of(Some("c")).unwrap();
        assert_eq!(held.words.text, "fix a login");
        assert_eq!(
            (held.pending, held.synced.as_ref().unwrap().revision),
            (true, 5)
        );
    }

    #[test]
    fn an_edit_made_while_a_write_was_out_waits_for_the_next() {
        let mut kept = Kept::default();
        typed(&mut kept, "c", "", "one");
        let sent = kept.of(Some("c")).cloned().unwrap();
        let written = |text: &str, revision| DraftWritten {
            draft: Some(theirs("c", text, revision)),
            conflict: None,
            generation: None,
        };
        typed(&mut kept, "c", "one", "one two");
        kept.answered("c", &sent, &written("one", 1));
        assert!(kept.of(Some("c")).unwrap().pending);
        let sent = kept.of(Some("c")).cloned().unwrap();
        kept.answered("c", &sent, &written("one two", 2));
        assert!(!kept.of(Some("c")).unwrap().pending);
        // Emptied: kept as a clear until the sandbox has let it go.
        typed(&mut kept, "c", "one two", "");
        let sent = kept.of(Some("c")).cloned().unwrap();
        assert!(sent.pending);
        kept.answered("c", &sent, &serde_json::from_str("{}").unwrap());
        assert_eq!(kept, Kept::default());
    }

    #[test]
    fn a_draft_sent_elsewhere_goes_and_a_new_chats_leaves_its_conversation() {
        let mut kept = Kept::default();
        kept.edit(None, &said(""), said("plan the trip"), Millis(5));
        let id = kept.new.clone().unwrap();
        kept.read(&list(&[theirs(&id, "plan the trip", 2)], 2));
        assert_eq!(text(&kept, None).as_deref(), Some("plan the trip"));
        // Read before the draft was written: its absence says nothing.
        kept.read(&list(&[], 1));
        assert!(kept.of(None).is_some());
        // Sent from the desktop while more was typed here: that opens another conversation.
        kept.edit(
            None,
            &said("plan the trip"),
            said("plan the trip by train"),
            Millis(6),
        );
        kept.read(&list(&[], 2));
        assert_eq!(text(&kept, None).as_deref(), Some("plan the trip by train"));
        assert_ne!(kept.new, Some(id));
        // The first message takes the draft's conversation with it.
        let id = kept.new.clone();
        assert_eq!(kept.sent_new(Millis(7)), id);
        assert_eq!(kept, Kept::default());
        assert_eq!(kept.sent_new(Millis(7)), None);
    }

    #[test]
    fn a_draft_set_aside_leaves_the_box_empty_and_comes_back_to_it() {
        let ids = |cards: &[DraftCard]| -> Vec<String> {
            cards.iter().map(|card| card.agent.clone()).collect()
        };
        let nobody = HashSet::new();
        let mut kept = Kept::default();
        kept.edit(None, &said(""), said("plan the"), Millis(5));
        assert_eq!(kept.cards(&nobody).0, []);
        // Set aside with what was typed since the last save.
        kept.park(&said("plan the"), said("plan the trip"), Millis(6));
        assert_eq!(text(&kept, None), None);
        let (fresh, _) = kept.cards(&nobody);
        assert_eq!(fresh[0].words.text, "plan the trip");
        let trip = fresh[0].agent.clone();
        // The next one typed is another conversation's, and the newest is first.
        kept.edit(None, &said(""), said("fix the login"), Millis(7));
        let login = kept.new.clone().unwrap();
        assert_eq!(ids(&kept.cards(&nobody).0), [trip.clone()]);
        kept.take(&trip);
        assert_eq!(text(&kept, None).as_deref(), Some("plan the trip"));
        assert_eq!(ids(&kept.cards(&nobody).0), [login.clone()]);
        kept.park(&said("plan the trip"), said("plan the trip"), Millis(8));
        assert_eq!(ids(&kept.cards(&nobody).0), [login, trip.clone()]);
        // One discarded meanwhile is not taken, and an empty box has nothing to set aside.
        kept.take("gone");
        assert_eq!(kept.new, None);
        kept.park(&said(""), said(" "), Millis(9));
        assert_eq!(kept.drafts.len(), 2);
        // Sent from the box it was taken back to, it opens the conversation it was for.
        kept.take(&trip);
        assert_eq!(kept.sent_new(Millis(9)), Some(trip));
    }

    #[test]
    fn an_archived_conversations_words_are_not_a_new_ones() {
        let mut kept = Kept::default();
        let drafts = ["live", "archived", "fresh"].map(|id| theirs(id, id, 1));
        kept.read(&list(&drafts, 1));
        let board = HashSet::from(["live"]);
        let ids = |kept: &Kept| {
            let (fresh, agents) = kept.cards(&board);
            [fresh, agents].map(|cards| {
                cards
                    .into_iter()
                    .map(|card| card.agent)
                    .collect::<Vec<_>>()
                    .join(" ")
            })
        };
        // Until the archive was read, neither is said to be new.
        assert!(kept.seen(&board));
        assert_eq!(ids(&kept), ["", "live"]);
        kept.looked(&HashSet::from(["archived"]));
        assert_eq!(ids(&kept), ["fresh", "live"]);
        assert!(!kept.seen(&board));
        // Written again on another device, it is still placed; and one archived later leaves the board with its words.
        kept.read(&list(
            &["live", "archived", "fresh"].map(|id| theirs(id, id, 2)),
            2,
        ));
        assert_eq!(ids(&kept), ["fresh", "live"]);
        let (fresh, agents) = kept.cards(&HashSet::new());
        assert_eq!((fresh.len(), agents.len()), (1, 0));
    }

    #[test]
    fn a_push_that_names_moves_made_here_reads_nothing() {
        let mut drafts = Drafts::default();
        assert!(drafts.behind("s", None));
        let count = drafts.count("s");
        assert!(drafts.listed(count, Some(4)));
        assert!(!drafts.behind("s", Some(4)));
        assert!(drafts.behind("s", Some(5)));
        // Heard while a write is out: decided by its answer.
        drafts.writing.insert(("s".into(), "c".into()));
        assert!(!drafts.behind("s", Some(5)));
        drafts.made(count, Some(5));
        drafts.writing.clear();
        assert_eq!(drafts.settled("s"), Some(5));
        assert!(!drafts.behind("s", Some(5)));
        // A list read before one taken already is let go, and a hello starts the count again.
        assert!(!drafts.listed(count, Some(3)));
        assert!(drafts.behind("s", None));
        drafts.made(count, Some(6));
        assert_eq!(drafts.known, None);
    }
}
