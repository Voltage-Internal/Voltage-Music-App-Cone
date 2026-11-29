//! Types shared by the desktop app and the server.
//!
//! Keeping these in one crate means a room message can never mean one thing on the client
//! and another on the server: if the shape changes, both sides stop compiling.

use serde::{Deserialize, Serialize};

/// Identifies a recording well enough for a client to tell whether its own copy is the same.
///
/// Rooms sync playback, never audio, so each client resolves this against its own library.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TrackId {
    pub artist: String,
    pub title: String,
    /// Duration in milliseconds, for distinguishing different cuts of the same song.
    pub duration_ms: u64,
}

/// What a room is doing right now. The server owns this; clients mirror it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoomState {
    pub track: Option<TrackId>,
    /// Playback position in milliseconds at `updated_at_unix_ms`.
    pub position_ms: u64,
    pub playing: bool,
    /// Server clock when this state was produced, so late joiners can work out where to start.
    pub updated_at_unix_ms: u64,
}

/// Client to server.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientMessage {
    Join { room_code: String },
    Leave,
    /// Only honoured from the room host.
    SetState { track: Option<TrackId>, position_ms: u64, playing: bool },
    Reaction { emoji: String },
    /// Round-trip measurement, so clients can compensate for latency.
    Ping { client_unix_ms: u64 },
}

/// Server to client.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerMessage {
    Joined { room_code: String, host: bool, state: RoomState },
    State(RoomState),
    MemberJoined { username: String },
    MemberLeft { username: String },
    Reaction { username: String, emoji: String },
    Pong { client_unix_ms: u64, server_unix_ms: u64 },
    Error { message: String },
}
