//! Finding workspace files by name, for `@` (`GET /workspace/search` in its `files` mode).

use super::endpoint::{Endpoint, query};
use serde::{Deserialize, Serialize};

/// [`FileSearch`] as its query string, [`SearchResult`] out.
pub const SEARCH: Endpoint = Endpoint::get("/workspace/search");

/// The fewest characters a query may have: the route refuses a shorter one.
pub const QUERY_MIN: usize = 2;
/// The most it may have.
pub const QUERY_MAX: usize = 512;

/// A search over file names (`WorkspaceSearchQuerySchema`, of which this is the part a phone sends).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileSearch {
    /// Letters of the name, or a glob.
    pub query: String,
    /// `files`.
    pub mode: String,
    pub limit: u32,
}

impl FileSearch {
    pub fn new(name: &str, limit: u32) -> FileSearch {
        FileSearch {
            query: name.to_owned(),
            mode: "files".to_owned(),
            limit,
        }
    }

    /// `?query=…&mode=files&limit=…`.
    pub fn query(&self) -> String {
        query(&[
            ("query", Some(self.query.clone())),
            ("mode", Some(self.mode.clone())),
            ("limit", Some(self.limit.to_string())),
        ])
    }
}

/// `WorkspaceSearchResultSchema`, of which the app reads the files found.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SearchResult {
    pub mode: String,
    pub total: f64,
    pub files: f64,
    pub shown: f64,
    /// Best first.
    pub groups: Vec<SearchGroup>,
    pub freshness: serde_json::Value,
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SearchGroup {
    /// The file, from the workspace root.
    pub path: String,
    pub score: f64,
    /// Matching lines, which a name search leaves empty.
    pub hits: Vec<serde_json::Value>,
}
