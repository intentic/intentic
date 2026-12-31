//! One open conversation: its rows as the record pages them back and as the newest run streams them in, each row
//! rendered once per change for the list that draws it. A run's patches count rows from its head's first, which sits
//! at `run_start` here; a page of older rows goes in front and moves every index, so it is said as an insertion at 0.

pub mod asked;
mod cards;
mod checklist;
mod failures;
mod files;
pub mod fixture;
mod jobs;
pub mod layout;
mod notices;
pub mod row;
mod steps;
mod stretch;
mod tool_words;
mod topics;
mod turn;

pub(crate) use tool_words::plain_words;

use crate::render::{Rendered, settled::Settled};
use crate::wire::agents::{AgentJob, AgentSummary, AgentWatch};
use crate::wire::attach::{AgentTranscript, TranscriptPatch};
use crate::wire::transcript::{Role, Tool, TranscriptRow};
use crate::wire::{job_news, sandbox_words};
use std::collections::HashSet;
use std::sync::Arc;

/// What a failure said, without what its process printed folded in behind it ("Internal error. stderr: …", the sandbox's
/// `withStderrTail`): diagnostics, which the web keeps behind a press (`failureView.ts`) and no line here has room for.
pub(crate) fn without_stderr(text: &str) -> &str {
    text.split_once(". stderr: ").map_or(text, |(said, _)| said)
}

/// A row as drawn, and the row's version: renewed by every change to it, so a row rendered outside the lock is kept
/// only if it is still the version it was read at.
#[derive(Default)]
struct Slot {
    stamp: u64,
    drawn: Option<Arc<(i32, Rendered)>>,
    /// The parts of the row a press opened or folded (`row::PART_*`): kept across the row's changes, as the web keeps
    /// a card opened while its run streams on.
    open: u128,
    /// The calls a press opened or folded, by `steps::key`, and the parts past `open`'s bits, by their number.
    keys: Vec<u64>,
    /// What the row's words have settled while its run streams them in.
    settled: Option<Arc<Settled>>,
}

/// Row `index` drawn, rendered outside `rows`'s lock so the list's layout threads render rows side by side and a
/// streamed patch is never held up behind a render. Rendered once per change; `None` for a row that is not there.
pub fn read(rows: &std::sync::Mutex<Conversation>, index: usize) -> Option<Arc<(i32, Rendered)>> {
    let (stamp, row, mut context, settled) = {
        let held = rows.lock().ok()?;
        let slot = held.rendered.get(index)?;
        if let Some(drawn) = &slot.drawn {
            return Some(drawn.clone());
        }
        (
            slot.stamp,
            held.rows.get(index)?.clone(),
            held.context(index),
            slot.settled.clone(),
        )
    };
    context.settle(&row, settled.as_ref());
    let drawn = Arc::new(row::render(&row, &context));
    if let Ok(mut held) = rows.lock() {
        held.keep(index, stamp, drawn.clone(), context.go_on());
    }
    Some(drawn)
}

/// How many rows stay drawn: a few screens around wherever the list was read last. A 2,000-row conversation flung
/// end to end would otherwise keep every row's text twice, here and in the app's layouts.
const KEPT: usize = 160;

/// How deep one call nests under another before its place is found no further: a row is walked by recursion.
const NEST_LIMIT: usize = 64;

/// A message this phone sent, whose row waits for the daemon's copy.
struct Waits {
    id: String,
    /// When it goes: 0 as soon as it can, else the moment it is booked for (`Outgoing::goes`).
    goes: u64,
    /// The daemon has it in its queue.
    queued: bool,
    /// A run took it out of the queue.
    left: bool,
    /// This phone has it still: the daemon has not taken it.
    unsent: bool,
    /// Its row while it is queued or unsent. Among the rows it would read as delivered, so it is drawn under them with
    /// what else waits, saying why (`client/foot.rs`), and comes back here as it goes.
    aside: Option<TranscriptRow>,
}

/// What one step did to the rows, in the terms a list adapter is told.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Change {
    Reset,
    Inserted { at: usize, count: usize },
    Changed { at: usize, count: usize },
    Removed { at: usize, count: usize },
}

#[derive(Default)]
pub struct Conversation {
    rows: Vec<TranscriptRow>,
    rendered: Vec<Slot>,
    next_stamp: u64,
    /// The stamps of the rows kept drawn, oldest first: the first to go past [`KEPT`].
    kept: std::collections::VecDeque<u64>,
    /// Where `rows[0]` sits in the whole record: the `before` that asks for the page above.
    from: u64,
    more: bool,
    /// The run streaming in, and the index of its head's first row.
    run: Option<(String, usize)>,
    /// How many rows the run holds from its first. A row this phone sent during the run waits after them for the
    /// daemon's copy, and the run's next rows go in ahead of it: the run's patches count from its first row, so they
    /// reach its own rows, not the sent one, and no row of the run stays empty.
    run_rows: usize,
    live: bool,
    /// The rows this phone sent and shows ahead of the daemon's copy, which replaces each as it arrives.
    pending: Vec<Waits>,
    /// The agent's background jobs, as its card has them.
    jobs: Vec<AgentJob>,
    /// The watches it has armed, by their ids.
    watches: Vec<String>,
    /// More than one person wrote in it, so each prompt says whose it is.
    several: bool,
    /// The row the topic it is on begins at (`topics::topic_now`).
    topic: usize,
    /// Where the sandbox keeps its notes, once it was asked.
    note_folders: Option<Vec<String>>,
    turn: turn::Turn,
    /// The app let the conversation go: nothing is said of it any more.
    pub closed: bool,
}

impl Conversation {
    fn slot(&mut self) -> Slot {
        self.next_stamp += 1;
        Slot {
            stamp: self.next_stamp,
            drawn: None,
            open: 0,
            keys: Vec::new(),
            settled: None,
        }
    }

    /// Row `index`'s context, read off the rows around it.
    fn context(&self, index: usize) -> layout::Context {
        let slot = self.rendered.get(index);
        let open = slot.map_or(0, |slot| slot.open);
        let keys = slot.map_or(&[][..], |slot| slot.keys.as_slice());
        let live_from = self
            .run
            .as_ref()
            .filter(|_| self.live)
            .map(|(_, start)| *start);
        let mut context = layout::context(&self.rows, index, open, keys, live_from, &self.jobs);
        context.offer = notices::offered(&self.rows, index, self.live, &self.watches);
        context.named = self.several;
        context.past = index < self.topic;
        context.notes = files::notes_among(
            &context.files.markdown,
            self.note_folders.as_deref().unwrap_or_default(),
        );
        context
    }

    /// Opens or folds part `part` of row `index` (a press on it): one of its `row::PART_*`, or past `PART_TOOLS` one of
    /// its calls, by the place `steps` numbered it in. A block of reports or news has no calls: there every part from
    /// `PART_MEMBERS` on is one of its members.
    pub fn fold(&mut self, index: usize, part: u32) -> Option<Change> {
        let pressed = self.rows.get(index)?;
        let key = if part >= row::PART_TOOLS && !layout::in_blocks(pressed) {
            stretch::key_in(&self.rows, index, part - row::PART_TOOLS)?
        } else if part < u128::BITS {
            self.rendered.get_mut(index)?.open ^= 1u128 << part;
            return self.changed(index);
        } else {
            u64::from(part)
        };
        let keys = &mut self.rendered.get_mut(index)?.keys;
        match keys.iter().position(|held| *held == key) {
            Some(at) => {
                keys.swap_remove(at);
            }
            None => keys.push(key),
        }
        self.changed(index)
    }

    /// Every row drawn again (the language or a setting every row reads changed), each keeping what was opened in it.
    pub fn redraw(&mut self) -> Option<Change> {
        for index in 0..self.rendered.len() {
            self.changed(index);
        }
        (!self.rows.is_empty()).then_some(Change::Changed {
            at: 0,
            count: self.rows.len(),
        })
    }

    /// What else a change to row `index` moved: the rows of its turn that read it (`layout::dependents`).
    fn neighbours(&mut self, index: usize) -> Vec<Change> {
        let mut changes = Vec::new();
        for at in layout::dependents(&self.rows, index) {
            changes.extend(self.changed(at));
        }
        changes
    }

    /// Keeps row `index` drawn if it is still the version `stamp`, letting the longest-kept row go past [`KEPT`].
    fn keep(
        &mut self,
        index: usize,
        stamp: u64,
        drawn: Arc<(i32, Rendered)>,
        settled: Option<Arc<Settled>>,
    ) {
        let Some(slot) = self.rendered.get_mut(index) else {
            return;
        };
        if slot.stamp != stamp || slot.drawn.is_some() {
            return;
        }
        slot.drawn = Some(drawn);
        slot.settled = settled;
        self.kept.push_back(stamp);
        while self.kept.len() > KEPT {
            let Some(oldest) = self.kept.pop_front() else {
                break;
            };
            if let Some(slot) = self.rendered.iter_mut().find(|slot| slot.stamp == oldest) {
                slot.drawn = None;
            }
        }
    }

    /// Lets go of what is drawn of row `index`, which changed or goes: a row that streams in would otherwise fill the
    /// places with what it was, and push every other row out.
    fn forget(&mut self, index: usize) {
        if let Some(slot) = self.rendered.get_mut(index)
            && slot.drawn.take().is_some()
        {
            let stamp = slot.stamp;
            self.kept.retain(|kept| *kept != stamp);
        }
    }

    fn slots(&mut self, count: usize) -> Vec<Slot> {
        (0..count).map(|_| self.slot()).collect()
    }

    pub fn len(&self) -> usize {
        self.rows.len()
    }

    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }

    /// Older rows precede the first one held.
    pub fn more(&self) -> bool {
        self.more
    }

    pub fn from(&self) -> u64 {
        self.from
    }

    /// A run is streaming in.
    pub fn live(&self) -> bool {
        self.live
    }

    pub fn run(&self) -> Option<&str> {
        self.run.as_ref().map(|(run, _)| run.as_str())
    }

    /// The newest page, in place of everything held but what this phone sent and the page does not hold yet: words a
    /// person typed stay on screen until the daemon's copy of them comes.
    pub fn reset(&mut self, page: AgentTranscript) -> Change {
        self.restart(read_rows(page.messages), page.from, page.more)
    }

    fn restart(&mut self, rows: Vec<TranscriptRow>, from: u64, more: bool) -> Change {
        self.settle(&self.come_with(&rows));
        let waiting = self.rows.split_off(self.rows.len() - self.waiting());
        self.rows = rows;
        self.rows.extend(waiting);
        self.kept.clear();
        self.rendered = self.slots(self.rows.len());
        self.from = from;
        self.more = more;
        self.run = None;
        self.run_rows = 0;
        self.live = false;
        self.several = row::several_wrote(&self.rows);
        self.topic = topics::topic_now(&self.rows);
        Change::Reset
    }

    /// The newest page read again. Where it goes on from what is held, only what differs changes, and the older rows
    /// above it stay, with a reader's place in them. Else it takes the place of everything, as [`Conversation::reset`].
    pub fn renewed(&mut self, page: AgentTranscript) -> Vec<Change> {
        let held = self.rows.len() - self.waiting();
        let rows = read_rows(page.messages);
        let start = page
            .from
            .checked_sub(self.from)
            .and_then(|start| usize::try_from(start).ok())
            .filter(|&start| start < held);
        // The record was cut or written anew where it does not read the same at the place they meet.
        let met = start.zip(rows.first()).filter(|(start, first)| {
            let here = &self.rows[*start];
            here.role == first.role && here.message_id == first.message_id
        });
        let Some((start, _)) = met else {
            return vec![self.restart(rows, page.from, page.more)];
        };
        let mut changes = self.settle(&self.come_with(&rows));
        let end = self.rows.len() - self.waiting();
        let live_from = self
            .run
            .take()
            .filter(|_| self.live)
            .map_or(usize::MAX, |(_, start)| start);
        self.run_rows = 0;
        self.live = false;
        let (before, after) = (end - start, rows.len());
        let both = before.min(after);
        let mut moved = Vec::new();
        let mut rows = rows.into_iter();
        for (index, row) in (start..).zip(rows.by_ref().take(both)) {
            let same = self.rows[index] == row;
            // A row of a run cut short is drawn again as settled.
            if same && index < live_from {
                continue;
            }
            self.rows[index] = row;
            changes.extend(self.changed(index));
            moved.push(index);
        }
        if before != after {
            moved.push(start + both);
        }
        if before > both {
            for _ in both..before {
                self.take(start + both);
            }
            changes.push(Change::Removed {
                at: start + both,
                count: before - both,
            });
        }
        if after > both {
            for (index, row) in (start + both..).zip(rows) {
                self.put(index, row);
            }
            changes.push(Change::Inserted {
                at: start + both,
                count: after - both,
            });
        }
        // A changed row's steps can also change the band that draws them.
        let mut seen: HashSet<_> = moved.iter().copied().collect();
        for at in moved {
            for other in stretch::beside(&self.rows, at) {
                if other < start + both && seen.insert(other) {
                    changes.extend(self.changed(other));
                }
            }
        }
        // The last row kept may have counted the steps of those that went.
        let last = start + both - 1;
        if before > both && stretch::holds_steps(&self.rows[last]) && seen.insert(last) {
            changes.extend(self.changed(last));
        }
        changes.extend(self.names());
        changes.extend(self.topics());
        changes
    }

    /// Whether a turn here wrote markdown and nobody has asked yet which of it are notes.
    pub fn asks_notes(&self) -> bool {
        self.note_folders.is_none() && files::wrote_markdown(&self.rows)
    }

    /// Where the sandbox keeps its notes: the rows whose turns wrote one are drawn again.
    pub fn notes_in(&mut self, folders: Vec<String>) -> Vec<Change> {
        self.note_folders = Some(folders);
        (0..self.rows.len())
            .filter_map(|at| (!self.context(at).notes.is_empty()).then(|| self.changed(at))?)
            .collect()
    }

    /// The prompts, drawn again where another person wrote among them for the first time, or no longer did.
    fn names(&mut self) -> Vec<Change> {
        let several = row::several_wrote(&self.rows);
        if several == std::mem::replace(&mut self.several, several) {
            return Vec::new();
        }
        (0..self.rows.len())
            .filter_map(|at| {
                row::author(&self.rows[at])
                    .is_some()
                    .then(|| self.changed(at))?
            })
            .collect()
    }

    /// Every row, where the topic the conversation is on now begins at another: those above it are past, and its line says
    /// so.
    fn topics(&mut self) -> Option<Change> {
        let now = topics::topic_now(&self.rows);
        if now == std::mem::replace(&mut self.topic, now) {
            return None;
        }
        self.redraw()
    }

    /// How many rows at the end this phone sent and still waits for the daemon's copy of.
    fn waiting(&self) -> usize {
        self.rows
            .iter()
            .rev()
            .take_while(|row| {
                row.run.is_none() && row.message_id.as_deref().is_some_and(|id| self.awaits(id))
            })
            .count()
    }

    /// Whether the row this phone shows for message `id` waits for the daemon's copy.
    pub fn awaits(&self, id: &str) -> bool {
        self.pending.iter().any(|waits| waits.id == id)
    }

    /// The messages in the daemon's queue for this conversation as the board now has them, and whether a run goes
    /// (`running`): one that left the queue is in it, and with none it was taken back.
    pub fn queue_holds(&mut self, ids: &[&str], running: bool) -> Vec<Change> {
        let mut changes = Vec::new();
        let mut back = Vec::new();
        for at in 0..self.pending.len() {
            let waits = &mut self.pending[at];
            let held = ids.contains(&waits.id.as_str());
            if held == waits.queued {
                continue;
            }
            waits.queued = held;
            waits.left = !held;
            if held {
                changes.extend(self.set_aside(at));
            } else if running {
                changes.extend(self.set_back(at));
            } else {
                back.push(waits.id.clone());
            }
        }
        changes.extend(self.settle(&back));
        changes
    }

    /// What the agent's card says that its rows draw, as the board now has it.
    pub fn card_is(&mut self, card: &AgentSummary) -> Vec<Change> {
        let mut changes = self.jobs_are(card.jobs.as_deref().unwrap_or_default());
        changes.extend(self.watches_are(card.watches.as_deref().unwrap_or_default()));
        self.turn_of_card(card);
        changes
    }

    /// The agent's background jobs, as the board now has them: the rows that draw one that moved are drawn again.
    pub fn jobs_are(&mut self, now: &[AgentJob]) -> Vec<Change> {
        if self.jobs == now {
            return Vec::new();
        }
        let before = std::mem::replace(&mut self.jobs, now.to_vec());
        let of = |jobs: &[AgentJob], id: &str| jobs.iter().find(|job| job.id == id).cloned();
        let mut moved = Vec::new();
        for (index, row) in self.rows.iter().enumerate() {
            let id = (row.background_job.as_ref().map(|job| &job.id))
                .or(row.job_news.as_ref().map(|news| &news.job));
            if id.is_none_or(|id| of(&before, id) == of(now, id)) {
                continue;
            }
            let at = jobs::drawn_at(&self.rows, index).unwrap_or(index);
            let at = stretch::drawn_in(&self.rows, at);
            if !moved.contains(&at) {
                moved.push(at);
            }
        }
        moved
            .into_iter()
            .filter_map(|at| self.changed(at))
            .collect()
    }

    /// The watches the agent has armed, as the board now has them: a notice offers to stop the one it names while it is.
    pub fn watches_are(&mut self, armed: &[AgentWatch]) -> Vec<Change> {
        let now: Vec<String> = armed.iter().map(|watch| watch.id.clone()).collect();
        if self.watches == now {
            return Vec::new();
        }
        let before = std::mem::replace(&mut self.watches, now);
        let moved: Vec<usize> = (0..self.rows.len())
            .filter(|&at| {
                self.rows[at]
                    .notice_wait_id
                    .as_ref()
                    .is_some_and(|id| before.contains(id) != self.watches.contains(id))
            })
            .collect();
        moved
            .into_iter()
            .filter_map(|at| self.changed(at))
            .collect()
    }

    /// The daemon could not take message `id` yet.
    pub fn waits(&mut self, id: &str) -> Option<Change> {
        let at = self.pending.iter().position(|waits| waits.id == id)?;
        self.pending[at].unsent = true;
        self.set_aside(at)
    }

    /// The daemon took message `id`, which waited here.
    pub fn went(&mut self, id: &str) -> Option<Change> {
        let at = self.pending.iter().position(|waits| waits.id == id)?;
        self.pending[at].unsent = false;
        if self.pending[at].queued {
            return None;
        }
        self.set_back(at)
    }

    /// Message `id` was refused, or taken back: its row goes.
    pub fn unsent(&mut self, id: &str) -> Option<Change> {
        self.settle(&[id.to_owned()]).pop()
    }

    /// Takes the row of pending message `at` out from among the rows, into its [`Waits`].
    fn set_aside(&mut self, at: usize) -> Option<Change> {
        let id = self.pending[at].id.clone();
        let index = self.row_sent(&id)?;
        self.pending[at].aside = Some(self.rows[index].clone());
        Some(self.take_sent(index))
    }

    /// Puts it back.
    fn set_back(&mut self, at: usize) -> Option<Change> {
        let goes = self.pending[at].goes;
        let row = self.pending[at].aside.take()?;
        Some(self.stand(row, goes))
    }

    /// Where the row this phone shows for its message `id` is.
    fn row_sent(&self, id: &str) -> Option<usize> {
        self.rows
            .iter()
            .position(|row| row.run.is_none() && row.message_id.as_deref() == Some(id))
    }

    /// Row `index`, one this phone sent, goes.
    fn take_sent(&mut self, index: usize) -> Change {
        self.take(index);
        // The run's rows keep counting from its first.
        if let Some((_, start)) = &mut self.run {
            if index < *start {
                *start -= 1;
            } else if index < *start + self.run_rows {
                self.run_rows -= 1;
            }
        }
        Change::Removed {
            at: index,
            count: 1,
        }
    }

    /// Which of the messages waited for have come, as `rows` of the daemon's come in. Messages that wait in its queue
    /// together go into one turn, whose first row has the first one's id and all their words, in the order they were
    /// sent, which is `pending`'s and not always the rows': the others come under no id of their own.
    fn come_with(&self, rows: &[TranscriptRow]) -> Vec<String> {
        if self.pending.is_empty() {
            return Vec::new();
        }
        let mut come: Vec<String> = self
            .pending
            .iter()
            .filter(|waits| waits.left)
            .map(|waits| waits.id.clone())
            .collect();
        let held: HashSet<&str> = self
            .rows
            .iter()
            .filter(|row| row.run.is_some())
            .filter_map(|row| row.message_id.as_deref())
            .collect();
        for row in rows {
            let Some(id) = row.message_id.as_deref().filter(|id| !held.contains(id)) else {
                continue;
            };
            come.push(id.to_owned());
            if row.role != Role::User {
                continue;
            }
            let mut read = 0;
            for waits in self.pending.iter().filter(|waits| waits.id != id) {
                let shown = self.row_sent(&waits.id).map(|at| &self.rows[at]);
                let Some(mine) = shown.or(waits.aside.as_ref()) else {
                    continue;
                };
                if mine.text.is_empty() {
                    if carries(row, mine) {
                        come.push(waits.id.clone());
                    }
                } else if let Some(end) = after_paragraph(&row.text, &mine.text, read) {
                    read = end;
                    come.push(waits.id.clone());
                }
            }
        }
        come
    }

    /// Puts a row at `index`.
    fn put(&mut self, index: usize, row: TranscriptRow) {
        let slot = self.slot();
        self.rows.insert(index, row);
        self.rendered.insert(index, slot);
    }

    /// Row `index` goes, and what was drawn of it.
    fn take(&mut self, index: usize) {
        self.forget(index);
        self.rows.remove(index);
        self.rendered.remove(index);
    }

    /// Rows that come from no record (the fixture): held as a finished page with nothing above it.
    pub fn local(&mut self, rows: Vec<TranscriptRow>) -> Change {
        self.reset(AgentTranscript {
            messages: rows,
            from: 0,
            more: false,
            session_id: None,
            provider: None,
            account: None,
            ending: None,
        })
    }

    /// A message this phone just sent, shown at once; the daemon's own row for it takes its place when it comes.
    pub fn sent(&mut self, row: TranscriptRow) -> Change {
        self.sent_to_go(row, 0)
    }

    /// The same of a message that goes at `goes` (as [`Waits`] has it). Those that wait stand in the order they go, as at
    /// the foot of the web's chat (chatFoot.ts): below one booked for later, a message sent now jumped above it as its
    /// turn began.
    pub fn sent_to_go(&mut self, row: TranscriptRow, goes: u64) -> Change {
        if let Some(id) = &row.message_id {
            self.pending.push(Waits {
                id: id.clone(),
                goes,
                queued: false,
                left: false,
                unsent: false,
                aside: None,
            });
        }
        self.stand(row, goes)
    }

    /// The same of one the daemon could not take, known from the outbox: it waits out of sight ([`Waits::aside`]).
    pub fn waits_to_go(&mut self, row: TranscriptRow, goes: u64) {
        if let Some(id) = &row.message_id {
            self.pending.push(Waits {
                id: id.clone(),
                goes,
                queued: false,
                left: false,
                unsent: true,
                aside: Some(row),
            });
        }
    }

    /// Puts a sent row where those that wait stand in the order they go.
    fn stand(&mut self, row: TranscriptRow, goes: u64) -> Change {
        let later = self
            .rows
            .iter()
            .rev()
            .take(self.waiting())
            .take_while(|row| self.goes(row) > goes)
            .count();
        let at = self.rows.len() - later;
        self.put(at, row);
        Change::Inserted { at, count: 1 }
    }

    /// When the message of `row`, one of those waiting, goes.
    fn goes(&self, row: &TranscriptRow) -> u64 {
        self.pending
            .iter()
            .find(|waits| Some(waits.id.as_str()) == row.message_id.as_deref())
            .map_or(0, |waits| waits.goes)
    }

    /// Takes away the sent rows of the messages `ids`.
    fn settle(&mut self, ids: &[String]) -> Vec<Change> {
        let arrived: HashSet<&str> = ids
            .iter()
            .map(String::as_str)
            .filter(|id| self.awaits(id))
            .collect();
        let mut changes = Vec::new();
        if arrived.is_empty() {
            return changes;
        }
        for index in (0..self.rows.len()).rev() {
            let row = &self.rows[index];
            let here = row.run.is_none()
                && row
                    .message_id
                    .as_deref()
                    .is_some_and(|id| arrived.contains(id));
            if !here {
                continue;
            }
            changes.push(self.take_sent(index));
        }
        self.pending
            .retain(|waits| !arrived.contains(waits.id.as_str()));
        changes
    }

    /// The page above the first row held, in front of it. That row is drawn anew: it may no longer open its day.
    pub fn older(&mut self, page: AgentTranscript) -> Vec<Change> {
        let count = page.messages.len();
        self.rows.splice(0..0, read_rows(page.messages));
        let slots = self.slots(count);
        self.rendered.splice(0..0, slots);
        self.from = page.from;
        self.more = page.more;
        if self.topic > 0 {
            self.topic += count;
        }
        if let Some((_, start)) = &mut self.run {
            *start += count;
        }
        let mut changes = vec![Change::Inserted { at: 0, count }];
        changes.extend(self.names());
        changes.extend(self.topics());
        if count == 0 || count == self.rows.len() {
            return changes;
        }
        changes.extend(self.changed(count));
        // News may now stand on the row above that started its job.
        let (_, end) = layout::turn_of(&self.rows, count);
        for at in count + 1..end {
            if self.rows[at].job_news.is_some() {
                changes.extend(self.changed(at));
            }
        }
        // A stretch continuing from the page above stays open on its new first row.
        let mut joined = stretch::beside(&self.rows, count);
        joined.push(count);
        for at in joined {
            let head = stretch::drawn_in(&self.rows, at);
            if at < count || head >= count {
                continue;
            }
            // The steps alone: a card in the row stays as open as it was.
            let open = self.rendered[at].open & (1 << row::PART_STEPS);
            self.rendered[at].open ^= open;
            self.rendered[head].open |= open;
            let keys = std::mem::take(&mut self.rendered[at].keys);
            self.rendered[head].keys.extend(keys);
            if at > count {
                changes.extend(self.changed(at));
            }
        }
        changes
    }

    /// A run's head: its rows so far take the place of whatever of that run the page already held, or follow it. They
    /// go in ahead of what this phone sent and the daemon has not taken into a run: a message sent as another turn runs
    /// waits in its queue, and no head holds it.
    pub fn attached(&mut self, run: String, rows: Vec<TranscriptRow>) -> Vec<Change> {
        let mut changes = self.settle(&self.come_with(&rows));
        let end = self.rows.len() - self.waiting();
        let start = self.rows[..end]
            .iter()
            .position(|row| row.run.as_deref() == Some(run.as_str()))
            .unwrap_or(end);
        let before = end - start;
        let after = rows.len();
        self.rows.splice(start..end, read_rows(rows));
        // What a press opened in the run's rows stays open as the head replaces them.
        for index in start..end {
            self.forget(index);
        }
        let mut slots = self.slots(after);
        for (slot, held) in slots.iter_mut().zip(&mut self.rendered[start..end]) {
            slot.open = held.open;
            slot.keys = std::mem::take(&mut held.keys);
        }
        self.rendered.splice(start..end, slots);
        self.run = Some((run, start));
        self.run_rows = after;
        self.live = true;
        let both = before.min(after);
        if both > 0 {
            changes.push(Change::Changed {
                at: start,
                count: both,
            });
        }
        if after > before {
            changes.push(Change::Inserted {
                at: start + before,
                count: after - before,
            });
        } else if before > after {
            changes.push(Change::Removed {
                at: start + after,
                count: before - after,
            });
        }
        changes.extend(self.above(start));
        // The run goes on from what the last turn ended on: what that offered is done, or past.
        if let Some(at) = self.rows[..start]
            .iter()
            .rposition(|row| row.notice_action.is_some())
        {
            changes.extend(self.changed(at));
        }
        changes.extend(self.names());
        changes.extend(self.topics());
        changes
    }

    /// A row above the run can draw its first steps.
    fn above(&mut self, start: usize) -> Option<Change> {
        self.rows.get(start)?;
        let head = stretch::drawn_in(&self.rows, start);
        if head < start {
            self.changed(head)
        } else {
            None
        }
    }

    /// The run ended: every frame has been delivered. Its rows are drawn again as settled (a call left running reads
    /// interrupted, the checklist's present tense goes).
    pub fn ended(&mut self) -> Vec<Change> {
        self.live = false;
        let start = self
            .run
            .as_ref()
            .map_or(self.rows.len(), |(_, start)| *start)
            .min(self.rows.len());
        for index in start..self.rows.len() {
            self.changed(index);
        }
        let mut changes = vec![Change::Changed {
            at: start,
            count: self.rows.len() - start,
        }];
        changes.extend(self.above(start));
        changes
    }

    /// Applies one patch of the live run: what it changed, in order. Nothing when it changed nothing a list shows
    /// (no run, an index past the rows, a kind this build does not know).
    pub fn apply(&mut self, patch: TranscriptPatch) -> Vec<Change> {
        // A row coming, going or replaced moves what its turn's other rows say (a receipt's count, the checklist
        // before it); words streaming into one row move nothing else.
        let structural = matches!(
            patch,
            TranscriptPatch::Append { .. }
                | TranscriptPatch::Replace { .. }
                | TranscriptPatch::Drop { .. }
        ) || self.turns(&patch);
        let mut changes = match &patch {
            TranscriptPatch::Append { row } if row.message_id.is_some() => {
                self.settle(&self.come_with(std::slice::from_ref(row)))
            }
            _ => Vec::new(),
        };
        let Some(change) = self.patch(patch) else {
            return changes;
        };
        changes.push(change);
        if structural {
            let at = match change {
                Change::Inserted { at, .. } | Change::Changed { at, .. } => Some(at),
                Change::Removed { at, .. } => Some(at.saturating_sub(1)),
                Change::Reset => None,
            };
            if let Some(at) = at.filter(|_| !self.rows.is_empty()) {
                // The row above one that went may have counted its steps.
                if matches!(change, Change::Removed { .. }) && stretch::holds_steps(&self.rows[at])
                {
                    changes.extend(self.changed(at));
                }
                changes.extend(self.neighbours(at));
            }
            changes.extend(self.names());
            changes.extend(self.topics());
        } else if let Change::Changed { at, .. } = change {
            changes.extend(self.above(at));
        }
        changes
    }

    /// A row's first words or first step can split or join stretches.
    fn turns(&self, patch: &TranscriptPatch) -> bool {
        let index = match patch {
            TranscriptPatch::Text { index, .. }
            | TranscriptPatch::Thinking { index, .. }
            | TranscriptPatch::Tool { index, .. } => *index,
            _ => return false,
        };
        let Some(at) = self.at(index) else {
            return false;
        };
        if matches!(patch, TranscriptPatch::Text { .. }) {
            self.rows[at].text.trim().is_empty()
        } else {
            !stretch::holds_steps(&self.rows[at])
        }
    }

    /// A run's patches cannot change messages waiting after it.
    fn at(&self, index: u64) -> Option<usize> {
        let start = self.run.as_ref()?.1;
        let index = usize::try_from(index).ok()?;
        (index < self.run_rows && index < self.rows.len().saturating_sub(start))
            .then(|| start + index)
    }

    fn patch(&mut self, patch: TranscriptPatch) -> Option<Change> {
        let start = self.run.as_ref()?.1;
        let held = self.run_rows.min(self.rows.len().saturating_sub(start));
        match patch {
            TranscriptPatch::Append { row } => {
                // After the run's own rows, ahead of any this phone sent that wait for the daemon's copy.
                let at = start + held;
                self.put(at, as_read(*row));
                self.run_rows += 1;
                Some(Change::Inserted { at, count: 1 })
            }
            TranscriptPatch::Replace { index, row } => {
                let index = self.at(index)?;
                self.rows[index] = as_read(*row);
                self.changed(index)
            }
            TranscriptPatch::Drop { index } => {
                let index = self.at(index)?;
                self.take(index);
                self.run_rows -= 1;
                Some(Change::Removed {
                    at: index,
                    count: 1,
                })
            }
            TranscriptPatch::Text { index, text, at } => {
                let index = self.at(index)?;
                self.rows[index].text.push_str(&text);
                self.rows[index].said_at = at.or(self.rows[index].said_at);
                self.changed(index)
            }
            TranscriptPatch::Thinking { index, text } => {
                let index = self.at(index)?;
                self.rows[index]
                    .thinking
                    .get_or_insert_default()
                    .push_str(&text);
                self.changed(index)
            }
            TranscriptPatch::ToolThinking { index, id, text } => {
                let index = self.at(index)?;
                let tools = self.rows[index].tools.as_mut()?;
                let way = way_to(tools, &id, 0)?;
                tool_at(tools, &way)?
                    .thinking
                    .get_or_insert_default()
                    .push_str(&text);
                self.changed(index)
            }
            TranscriptPatch::Tool {
                index,
                tool,
                parent,
            } => {
                let index = self.at(index)?;
                let tools = self.rows[index].tools.get_or_insert_default();
                put_tool(tools, *tool, parent.as_deref());
                self.changed(index)
            }
            TranscriptPatch::Other(_) => None,
        }
    }

    fn changed(&mut self, index: usize) -> Option<Change> {
        self.forget(index);
        let stamp = self.slot().stamp;
        self.rendered.get_mut(index)?.stamp = stamp;
        Some(Change::Changed {
            at: index,
            count: 1,
        })
    }

    /// Row `index`'s page id, for a row showing a page.
    pub fn page_id(&self, index: usize) -> Option<String> {
        row::page_id(self.rows.get(index)?)
    }

    /// What row `index`'s card buttons need, for a row holding a card.
    pub fn card(&self, index: usize) -> Option<crate::bridge::CardRow> {
        row::card_row(self.rows.get(index)?)
    }

    /// Row `index` as the record holds it, for what a row's actions and the dock over the composer read.
    pub fn row(&self, index: usize) -> Option<&TranscriptRow> {
        self.rows.get(index)
    }

    /// The latest request at or above the row. A go-ahead keeps the preceding request pinned.
    pub fn turn_start(&self, index: usize) -> Option<usize> {
        self.rows
            .get(..=index)?
            .iter()
            .rposition(layout::is_request)
    }

    /// Row `index` drawn: its view kind (`row::KIND_*`) and its text and spans, rendered once per change.
    pub fn rendered(&mut self, index: usize) -> Option<Arc<(i32, Rendered)>> {
        if let Some(drawn) = self.rendered.get(index).and_then(|slot| slot.drawn.clone()) {
            return Some(drawn);
        }
        let row = self.rows.get(index)?;
        let mut context = self.context(index);
        context.settle(row, self.rendered[index].settled.as_ref());
        let drawn = Arc::new(row::render(row, &context));
        let stamp = self.rendered[index].stamp;
        self.keep(index, stamp, drawn.clone(), context.go_on());
        Some(drawn)
    }
}

/// Rows as the daemon sent them, read as the list draws them.
fn read_rows(rows: Vec<TranscriptRow>) -> Vec<TranscriptRow> {
    rows.into_iter().map(as_read).collect()
}

/// What another sandbox said, and what this one told of a job, as the arrivals they are rather than as prompts.
fn as_read(row: TranscriptRow) -> TranscriptRow {
    job_news::read(sandbox_words::read(row))
}

/// Whether `row` has every file of `mine`, which has at least one.
fn carries(row: &TranscriptRow, mine: &TranscriptRow) -> bool {
    let here = row.attachments.as_deref().unwrap_or_default();
    let files = mine.attachments.as_deref().unwrap_or_default();
    !files.is_empty() && files.iter().all(|file| here.contains(file))
}

/// Where `part` ends in `text`, as whole paragraphs of it below the first, from byte `from` on.
fn after_paragraph(text: &str, part: &str, from: usize) -> Option<usize> {
    let wanted = format!("\n\n{part}");
    text.get(from..)?
        .match_indices(&wanted)
        .map(|(at, found)| from + at + found.len())
        .find(|&end| end == text.len() || text[end..].starts_with("\n\n"))
}

/// The places that lead to call `id`: its own among its parent's children last.
fn way_to(tools: &[Tool], id: &str, depth: usize) -> Option<Vec<usize>> {
    tools.iter().enumerate().find_map(|(at, tool)| {
        if tool.id == id {
            return Some(vec![at]);
        }
        let children = tool
            .children
            .as_deref()
            .filter(|_| depth + 1 < NEST_LIMIT)?;
        let mut way = way_to(children, id, depth + 1)?;
        way.insert(0, at);
        Some(way)
    })
}

/// The call at `way`.
fn tool_at<'a>(tools: &'a mut [Tool], way: &[usize]) -> Option<&'a mut Tool> {
    let (at, below) = way.split_first()?;
    let tool = tools.get_mut(*at)?;
    if below.is_empty() {
        Some(tool)
    } else {
        tool_at(tool.children.as_deref_mut()?, below)
    }
}

/// A card's latest fields: in place where it already is (keeping its children and reasoning, which a patch never
/// carries), under `parent` when a delegation made it, or at the end.
fn put_tool(tools: &mut Vec<Tool>, mut tool: Tool, parent: Option<&str>) {
    if let Some(way) = way_to(tools, &tool.id, 0) {
        if let Some(held) = tool_at(tools, &way) {
            tool.children = held.children.take();
            tool.thinking = tool.thinking.or_else(|| held.thinking.take());
            *held = tool;
        }
        return;
    }
    let under = parent
        .and_then(|parent| way_to(tools, parent, 0))
        .filter(|way| way.len() < NEST_LIMIT);
    match under.and_then(|way| tool_at(tools, &way)) {
        Some(parent) => parent.children.get_or_insert_default().push(tool),
        None => tools.push(tool),
    }
}

#[cfg(test)]
mod tests;
