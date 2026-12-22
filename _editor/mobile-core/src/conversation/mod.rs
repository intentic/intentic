//! One open conversation: its rows as the record pages them back and as the newest run streams them in, each row
//! rendered once per change for the list that draws it. A run's patches count rows from its head's first, which sits
//! at `run_start` here; a page of older rows goes in front and moves every index, so it is said as an insertion at 0.

mod cards;
mod checklist;
pub mod fixture;
pub mod layout;
mod notices;
pub mod row;
mod steps;

use crate::render::Rendered;
use crate::wire::attach::{AgentTranscript, TranscriptPatch};
use crate::wire::sandbox_words;
use crate::wire::transcript::{Tool, TranscriptRow};
use std::sync::Arc;

/// A row as drawn, and the row's version: renewed by every change to it, so a row rendered outside the lock is kept
/// only if it is still the version it was read at.
#[derive(Default)]
struct Slot {
    stamp: u64,
    drawn: Option<Arc<(i32, Rendered)>>,
    /// The parts of the row a press opened or folded (`row::PART_*`): kept across the row's changes, as the web keeps
    /// a card opened while its run streams on.
    open: u128,
    /// The calls a press opened or folded, by `steps::key`.
    keys: Vec<u64>,
}

/// Row `index` drawn, rendered outside `rows`'s lock so the list's layout threads render rows side by side and a
/// streamed patch is never held up behind a render. Rendered once per change; `None` for a row that is not there.
pub fn read(rows: &std::sync::Mutex<Conversation>, index: usize) -> Option<Arc<(i32, Rendered)>> {
    let (stamp, row, context) = {
        let held = rows.lock().ok()?;
        let slot = held.rendered.get(index)?;
        if let Some(drawn) = &slot.drawn {
            return Some(drawn.clone());
        }
        (
            slot.stamp,
            held.rows.get(index)?.clone(),
            held.context(index),
        )
    };
    let drawn = Arc::new(row::render(&row, &context));
    if let Ok(mut held) = rows.lock() {
        held.keep(index, stamp, drawn.clone());
    }
    Some(drawn)
}

/// How many rows stay drawn: a few screens around wherever the list was read last. A 2,000-row conversation flung
/// end to end would otherwise keep every row's text twice, here and in the app's layouts.
const KEPT: usize = 160;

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
    /// Message ids of rows this phone sent and shows ahead of the daemon's copy, which replaces each as it arrives.
    pending: Vec<String>,
}

impl Conversation {
    fn slot(&mut self) -> Slot {
        self.next_stamp += 1;
        Slot {
            stamp: self.next_stamp,
            drawn: None,
            open: 0,
            keys: Vec::new(),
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
        layout::context(&self.rows, index, open, keys, live_from)
    }

    /// Opens or folds part `part` of row `index` (a press on it): one of its `row::PART_*`, or past `PART_TOOLS` one of
    /// its calls, by the place `steps` numbered it in.
    pub fn fold(&mut self, index: usize, part: u32) -> Option<Change> {
        if part >= row::PART_TOOLS {
            let tools = self.rows.get(index)?.tools.as_deref().unwrap_or_default();
            let key = steps::key_at(tools, part - row::PART_TOOLS)?;
            let change = self.changed(index);
            let keys = &mut self.rendered[index].keys;
            match keys.iter().position(|held| *held == key) {
                Some(at) => {
                    keys.swap_remove(at);
                }
                None => keys.push(key),
            }
            return change;
        }
        if part >= 128 {
            return None;
        }
        let open = self.rendered.get(index)?.open ^ (1u128 << part);
        let change = self.changed(index);
        self.rendered[index].open = open;
        change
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
    fn keep(&mut self, index: usize, stamp: u64, drawn: Arc<(i32, Rendered)>) {
        let Some(slot) = self.rendered.get_mut(index) else {
            return;
        };
        if slot.stamp != stamp {
            return;
        }
        slot.drawn = Some(drawn);
        self.kept.push_back(stamp);
        while self.kept.len() > KEPT {
            let Some(oldest) = self.kept.pop_front() else {
                break;
            };
            // Gone already when its row changed or went: then its stamp matches nothing.
            if let Some(slot) = self.rendered.iter_mut().find(|slot| slot.stamp == oldest) {
                slot.drawn = None;
            }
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

    /// The newest page, in place of everything held.
    pub fn reset(&mut self, page: AgentTranscript) -> Change {
        self.rendered = self.slots(page.messages.len());
        self.rows = read_rows(page.messages);
        self.from = page.from;
        self.more = page.more;
        self.run = None;
        self.run_rows = 0;
        self.live = false;
        self.pending.clear();
        Change::Reset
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
        if let Some(id) = &row.message_id {
            self.pending.push(id.clone());
        }
        self.rows.push(row);
        let slot = self.slot();
        self.rendered.push(slot);
        Change::Inserted {
            at: self.rows.len() - 1,
            count: 1,
        }
    }

    /// Takes away the sent rows whose daemon copies are among `incoming`.
    fn settle(&mut self, incoming: &[TranscriptRow]) -> Vec<Change> {
        let arrived: Vec<&str> = incoming
            .iter()
            .filter_map(|row| row.message_id.as_deref())
            .filter(|id| self.pending.iter().any(|pending| pending == id))
            .collect();
        if arrived.is_empty() {
            return Vec::new();
        }
        let mut changes = Vec::new();
        for index in (0..self.rows.len()).rev() {
            let row = &self.rows[index];
            if row.run.is_none()
                && row
                    .message_id
                    .as_deref()
                    .is_some_and(|id| arrived.contains(&id))
            {
                self.rows.remove(index);
                self.rendered.remove(index);
                // The run's rows keep counting from its first.
                if let Some((_, start)) = &mut self.run {
                    if index < *start {
                        *start -= 1;
                    } else if index < *start + self.run_rows {
                        self.run_rows -= 1;
                    }
                }
                changes.push(Change::Removed {
                    at: index,
                    count: 1,
                });
            }
        }
        let arrived: Vec<String> = arrived.into_iter().map(str::to_owned).collect();
        self.pending.retain(|id| !arrived.contains(id));
        changes
    }

    /// The page above the first row held, in front of it.
    pub fn older(&mut self, page: AgentTranscript) -> Change {
        let count = page.messages.len();
        self.rows.splice(0..0, read_rows(page.messages));
        let slots = self.slots(count);
        self.rendered.splice(0..0, slots);
        self.from = page.from;
        self.more = page.more;
        if let Some((_, start)) = &mut self.run {
            *start += count;
        }
        Change::Inserted { at: 0, count }
    }

    /// A run's head: its rows so far take the place of whatever of that run the page already held (the run's rows
    /// are the newest, so they are the tail), or follow it.
    pub fn attached(&mut self, run: String, rows: Vec<TranscriptRow>) -> Vec<Change> {
        let mut changes = self.settle(&rows);
        let start = self
            .rows
            .iter()
            .position(|row| row.run.as_deref() == Some(run.as_str()))
            .unwrap_or(self.rows.len());
        let before = self.rows.len() - start;
        let after = rows.len();
        self.rows.truncate(start);
        self.rows.extend(read_rows(rows));
        // What a press opened in the run's rows stays open as the head replaces them.
        let opened: Vec<(u128, Vec<u64>)> = self.rendered[start..]
            .iter_mut()
            .map(|slot| (slot.open, std::mem::take(&mut slot.keys)))
            .collect();
        self.rendered.truncate(start);
        let mut slots = self.slots(self.rows.len() - start);
        for (slot, (open, keys)) in slots.iter_mut().zip(opened) {
            slot.open = open;
            slot.keys = keys;
        }
        self.rendered.extend(slots);
        self.run = Some((run, start));
        self.run_rows = after;
        self.live = true;
        if before.min(after) > 0 {
            changes.push(Change::Changed {
                at: start,
                count: before.min(after),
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
        changes
    }

    /// The run ended: every frame has been delivered. Its rows are drawn again as settled (a call left running reads
    /// interrupted, the checklist's present tense goes).
    pub fn ended(&mut self) -> Change {
        self.live = false;
        let start = self
            .run
            .as_ref()
            .map_or(self.rows.len(), |(_, start)| *start)
            .min(self.rows.len());
        for index in start..self.rows.len() {
            self.changed(index);
        }
        Change::Changed {
            at: start,
            count: self.rows.len() - start,
        }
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
        );
        let mut changes = if let TranscriptPatch::Append { row } = &patch {
            self.settle(std::slice::from_ref(row))
        } else {
            Vec::new()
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
                changes.extend(self.neighbours(at));
            }
        }
        changes
    }

    fn patch(&mut self, patch: TranscriptPatch) -> Option<Change> {
        let start = self.run.as_ref()?.1;
        let at = |index: u64| start + index as usize;
        match patch {
            TranscriptPatch::Append { row } => {
                // After the run's own rows, ahead of any this phone sent that wait for the daemon's copy.
                let at = (start + self.run_rows).min(self.rows.len());
                self.rows.insert(at, sandbox_words::read(*row));
                let slot = self.slot();
                self.rendered.insert(at, slot);
                self.run_rows += 1;
                Some(Change::Inserted { at, count: 1 })
            }
            TranscriptPatch::Replace { index, row } => {
                let index = at(index);
                *self.rows.get_mut(index)? = sandbox_words::read(*row);
                self.changed(index)
            }
            TranscriptPatch::Drop { index } => {
                let index = at(index);
                if index >= self.rows.len() {
                    return None;
                }
                self.rows.remove(index);
                self.rendered.remove(index);
                if index < start + self.run_rows {
                    self.run_rows -= 1;
                }
                Some(Change::Removed {
                    at: index,
                    count: 1,
                })
            }
            TranscriptPatch::Text { index, text } => {
                let index = at(index);
                self.rows.get_mut(index)?.text.push_str(&text);
                self.changed(index)
            }
            TranscriptPatch::Thinking { index, text } => {
                let index = at(index);
                self.rows
                    .get_mut(index)?
                    .thinking
                    .get_or_insert_default()
                    .push_str(&text);
                self.changed(index)
            }
            TranscriptPatch::ToolThinking { index, id, text } => {
                let index = at(index);
                let tools = self.rows.get_mut(index)?.tools.as_mut()?;
                find_tool(tools, &id)?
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
                let index = at(index);
                let tools = self.rows.get_mut(index)?.tools.get_or_insert_default();
                upsert_tool(tools, *tool, parent.as_deref());
                self.changed(index)
            }
            TranscriptPatch::Other(_) => None,
        }
    }

    fn changed(&mut self, index: usize) -> Option<Change> {
        let mut slot = self.slot();
        let held = self.rendered.get_mut(index)?;
        slot.open = held.open;
        slot.keys = std::mem::take(&mut held.keys);
        *held = slot;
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

    // Redesign area 4 (conversation): the prompt a conversation pins over the turn being read.
    /// The person's message that starts the turn holding row `index`; `None` when the turn has none here (the page
    /// opens partway into it, or another sandbox's words opened it: the pin is the owner's bubble) or the row is not
    /// there. Read apart from a row's drawing, as the list scrolls.
    pub fn turn_start(&self, index: usize) -> Option<usize> {
        if index >= self.rows.len() {
            return None;
        }
        let (start, _) = layout::turn_of(&self.rows, index);
        let opening = &self.rows[start];
        (layout::starts_turn(opening) && !layout::from_sandbox(opening)).then_some(start)
    }

    /// Row `index` drawn: its view kind (`row::KIND_*`) and its text and spans, rendered once per change.
    pub fn rendered(&mut self, index: usize) -> Option<Arc<(i32, Rendered)>> {
        if let Some(drawn) = self.rendered.get(index).and_then(|slot| slot.drawn.clone()) {
            return Some(drawn);
        }
        let context = self.context(index);
        let drawn = Arc::new(row::render(self.rows.get(index)?, &context));
        let stamp = self.rendered[index].stamp;
        self.keep(index, stamp, drawn.clone());
        Some(drawn)
    }
}

/// Rows as the daemon sent them, read as the list draws them.
fn read_rows(rows: Vec<TranscriptRow>) -> Vec<TranscriptRow> {
    rows.into_iter().map(sandbox_words::read).collect()
}

/// The call `id` among `tools` or anywhere under them.
fn find_tool<'a>(tools: &'a mut [Tool], id: &str) -> Option<&'a mut Tool> {
    for tool in tools.iter_mut() {
        if tool.id == id {
            return Some(tool);
        }
        if let Some(found) = tool
            .children
            .as_deref_mut()
            .and_then(|children| find_tool(children, id))
        {
            return Some(found);
        }
    }
    None
}

fn holds_tool(tools: &[Tool], id: &str) -> bool {
    tools.iter().any(|tool| {
        tool.id == id
            || tool
                .children
                .as_deref()
                .is_some_and(|children| holds_tool(children, id))
    })
}

/// A card's latest fields: in place where it already is (keeping its children and reasoning, which a patch never
/// carries), under `parent` when a delegation made it, or at the end.
fn upsert_tool(tools: &mut Vec<Tool>, mut tool: Tool, parent: Option<&str>) {
    if holds_tool(tools, &tool.id) {
        if let Some(existing) = find_tool(tools, &tool.id) {
            tool.children = existing.children.take();
            tool.thinking = tool.thinking.or_else(|| existing.thinking.take());
            *existing = tool;
        }
        return;
    }
    if let Some(parent) = parent.filter(|parent| holds_tool(tools, parent))
        && let Some(parent) = find_tool(tools, parent)
    {
        parent.children.get_or_insert_default().push(tool);
        return;
    }
    tools.push(tool);
}

#[cfg(test)]
mod tests;
