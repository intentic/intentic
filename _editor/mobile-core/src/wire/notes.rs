//! Where a sandbox keeps the notes its agents look up (sandbox-contract `schemas/notes.ts`).

use super::endpoint::Endpoint;
use serde::{Deserialize, Serialize};

/// [`NotesList`]: the folders notes are in, of which the app reads where they are.
pub const NOTES: Endpoint = Endpoint::get("/notes");

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NotesList {
    pub folders: Vec<NotesFolder>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NotesFolder {
    /// A workspace path, with no slash after it.
    pub folder: String,
}
