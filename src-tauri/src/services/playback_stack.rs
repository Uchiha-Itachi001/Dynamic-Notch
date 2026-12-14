//! Decide which player to pause or restore using session identity, never track metadata.
use std::time::{Duration, Instant};

const QUIET_TIME: Duration = Duration::from_millis(500);
const ACK_TIMEOUT: Duration = Duration::from_secs(2);
const MISSING_GRACE: Duration = Duration::from_millis(350);
const RETRY_WINDOW: Duration = Duration::from_secs(3);
const MAX_ATTEMPTS: u8 = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum State {
    Playing,
    Paused,
    Stopped,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Action {
    Pause,
    Play,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum SendOutcome {
    Accepted,
    Rejected,
    AbortedByActive,
}

impl From<bool> for SendOutcome {
    fn from(accepted: bool) -> Self {
        if accepted { Self::Accepted } else { Self::Rejected }
    }
}

struct Interrupted<T> {
    player: T,
    pending_since: Option<Instant>,
    failed_plays: u8,
}

// A failed pause can be retried while the same two players overlap, but it
// must never give us permission to play a manually paused session later.
struct PauseAttempt<T> {
    player: T,
    first: Instant,
    attempts: u8,
    retry_at: Option<Instant>,
}

struct Resuming<T> {
    player: T,
    since: Instant,
    superseded: bool,
    failed_plays: u8,
}

pub(super) struct PlaybackStack<T> {
    // The first player keeps priority across reordered samples until another starts.
    playing: Vec<T>,
    recent_active: Vec<T>,
    pause_attempts: Vec<PauseAttempt<T>>,
    interrupted: Vec<Interrupted<T>>,
    quiet_since: Option<Instant>,
    resuming: Option<Resuming<T>>,
    missing_since: Option<Instant>,
}

impl<T: PartialEq + Clone> PlaybackStack<T> {
    pub(super) fn new() -> Self {
        Self {
            playing: Vec::new(),
            recent_active: Vec::new(),
            pause_attempts: Vec::new(),
            interrupted: Vec::new(),
            quiet_since: None,
            resuming: None,
            missing_since: None,
        }
    }

    #[cfg(test)]
    pub(super) fn awaiting_change(&self) -> bool {
        self.quiet_since.is_some() || self.resuming.is_some()
            || self.interrupted.iter().any(|entry| entry.pending_since.is_some())
    }

    pub(super) fn has_quiet_timer(&self) -> bool {
        self.quiet_since.is_some()
    }

    pub(super) fn next_wake_delay(&self, now: Instant) -> Option<Duration> {
        if let Some(since) = self.missing_since {
            return Some(MISSING_GRACE.saturating_sub(now.duration_since(since)));
        }
        let mut soonest: Option<Duration> = None;
        let mut consider = |remaining: Duration| {
            soonest = Some(match soonest {
                Some(current) => current.min(remaining),
                None => remaining,
            });
        };
        if let Some(quiet) = self.quiet_since {
            consider(QUIET_TIME.saturating_sub(now.duration_since(quiet)));
        }
        if let Some(resume) = &self.resuming {
            consider(ACK_TIMEOUT.saturating_sub(now.duration_since(resume.since)));
        }
        for entry in &self.interrupted {
            if let Some(pending) = entry.pending_since {
                consider(ACK_TIMEOUT.saturating_sub(now.duration_since(pending)));
            }
        }
        for attempt in &self.pause_attempts {
            if let Some(retry) = attempt.retry_at {
                consider(retry.saturating_duration_since(now));
            }
        }
        soonest
    }

    #[cfg(test)]
    pub(super) fn is_pending_pause(&self, player: &T) -> bool {
        self.interrupted.iter().any(|entry| &entry.player == player && entry.pending_since.is_some())
    }

    pub(super) fn pending_pause_players(&self) -> Vec<T> {
        self.interrupted.iter()
            .filter(|entry| entry.pending_since.is_some())
            .map(|entry| entry.player.clone())
            .collect()
    }

    #[cfg(test)]
    pub(super) fn observe(
        &mut self,
        now: Instant,
        sessions: &[(T, State)],
        mut send: impl FnMut(&T, Action) -> bool,
    ) {
        self.observe_with(now, sessions, None, |player, action| SendOutcome::from(send(player, action)));
    }

    pub(super) fn observe_with(
        &mut self,
        now: Instant,
        sessions: &[(T, State)],
        current: Option<&T>,
        mut send: impl FnMut(&T, Action) -> SendOutcome,
    ) {
        let mut playing: Vec<_> = sessions.iter()
            .filter(|(_, status)| *status == State::Playing)
            .map(|(id, _)| id.clone()).collect();

        // A browser closing can briefly leave the session list empty or incomplete.
        // Wait for the same paused session to reappear. Never match by app name.
        if playing.is_empty() && self.interrupted.iter().any(|entry| {
            !sessions.iter().any(|(id, _)| id == &entry.player)
        }) {
            self.quiet_since = None;
            if now.duration_since(*self.missing_since.get_or_insert(now)) < MISSING_GRACE {
                return;
            }
        }
        self.missing_since = None;
        let state = |player: &T| sessions.iter().find(|(id, _)| id == player)
            .map_or(State::Stopped, |(_, status)| *status);

        self.recent_active.retain(|id| state(id) != State::Stopped);

        // A command can be accepted while the player still reports its old state.
        // Keep only sessions we paused ourselves and relinquish them on manual play.
        self.interrupted.retain_mut(|entry| {
            match state(&entry.player) {
                State::Stopped => false,
                State::Paused => {
                    if entry.pending_since.is_some_and(|at| now.duration_since(at) > ACK_TIMEOUT + MISSING_GRACE) {
                        return false;
                    }
                    entry.pending_since = None;
                    true
                }
                _ if entry.pending_since.is_some_and(|at| now.duration_since(at) >= ACK_TIMEOUT) => false,
                State::Playing => entry.pending_since.is_some(),
                State::Unknown => true,
            }
        });

        let mut auto_resumed = None;
        if let Some(mut resume) = self.resuming.take() {
            let resume_state = state(&resume.player);
            let other_playing = playing.iter().any(|id| id != &resume.player);
            if resume_state == State::Playing {
                // A video can restart in the very same sample as our Play takes effect.
                auto_resumed = Some(resume.player);
            } else if resume_state == State::Stopped {
                // Never cascade into an older player if the last play request is uncertain.
                if !resume.superseded && !other_playing {
                    self.interrupted.clear();
                }
            } else if now.duration_since(resume.since) >= ACK_TIMEOUT {
                // Some players accept Play during a handoff but never start. Allow
                // one more attempt only if we still see the same confirmed pause.
                let superseded = resume.superseded || other_playing;
                if resume_state == State::Paused && (superseded || resume.failed_plays == 0) {
                    self.interrupted.push(Interrupted {
                        player: resume.player,
                        pending_since: None,
                        failed_plays: if superseded { 0 } else { resume.failed_plays + 1 },
                    });
                } else if !superseded {
                    self.interrupted.clear();
                }
            } else {
                if other_playing {
                    resume.superseded = true;
                }
                self.resuming = Some(resume);
            }
        }

        // A buffering player may briefly report Changing or fail a status read.
        if self.playing.iter().any(|id| state(id) == State::Unknown) {
            self.quiet_since = None;
            self.pause_attempts.retain(|attempt| state(&attempt.player) == State::Playing);
            for attempt in &mut self.pause_attempts {
                attempt.retry_at = None;
            }
            return;
        }
        self.resolve_overlap(now, &mut playing, current, auto_resumed.as_ref(), &mut send);
        if !playing.is_empty() {
            self.recent_active.clear();
        } else if !self.playing.is_empty() {
            self.recent_active = self.playing.clone();
        }
        self.playing = playing;

        let relevant_unknown = self.recent_active.iter().any(|id| state(id) == State::Unknown)
            || self.interrupted.iter().any(|entry| state(&entry.player) == State::Unknown);
        if !self.playing.is_empty() || self.resuming.is_some() || relevant_unknown {
            self.quiet_since = None;
            return;
        }
        let Some(latest) = self.interrupted.last_mut() else {
            self.quiet_since = None;
            return;
        };
        let quiet = self.quiet_since.get_or_insert(now);
        if now.duration_since(*quiet) < QUIET_TIME {
            return;
        }
        self.quiet_since = None;
        match send(&latest.player, Action::Play) {
            SendOutcome::Accepted => {
                self.resuming = Some(Resuming {
                    player: latest.player.clone(),
                    since: now,
                    superseded: false,
                    failed_plays: latest.failed_plays,
                });
                self.interrupted.pop();
            }
            SendOutcome::Rejected => {
                // Controls can be briefly unavailable as Windows hands the session back.
                // Retry only this confirmed pause, never skip down to an older player.
                latest.failed_plays += 1;
                if latest.failed_plays < MAX_ATTEMPTS {
                    self.quiet_since = Some(now);
                } else {
                    self.interrupted.clear();
                }
            }
            SendOutcome::AbortedByActive => {}
        }
    }

    fn resolve_overlap(
        &mut self,
        now: Instant,
        playing: &mut [T],
        current: Option<&T>,
        auto_resumed: Option<&T>,
        send: &mut impl FnMut(&T, Action) -> SendOutcome,
    ) {
        if playing.len() < 2 {
            self.pause_attempts.clear();
            return;
        }
        // A real start beats a stale Windows current-session hint. Only use the
        // hint to break a tie, e.g. when both apps were playing at startup.
        let (winner, _) = playing.iter().enumerate().max_by_key(|(_, id)| (
            Some(*id) != auto_resumed,
            !self.playing.contains(id),
            self.playing.first() == Some(*id),
            current == Some(*id),
        )).unwrap();
        playing.swap(0, winner);
        let others = &playing[1..];
        self.pause_attempts.retain(|attempt| others.contains(&attempt.player));
        for player in others {
            if self.interrupted.iter().any(|entry| &entry.player == player) {
                continue;
            }
            let attempt = match self.pause_attempts.iter_mut().find(|a| &a.player == player) {
                Some(attempt) => attempt,
                None => {
                    self.pause_attempts.push(PauseAttempt {
                        player: player.clone(), first: now, attempts: 0, retry_at: None,
                    });
                    self.pause_attempts.last_mut().unwrap()
                }
            };
            if attempt.retry_at.is_some_and(|at| now < at) {
                continue;
            }
            attempt.retry_at = None;
            if attempt.attempts >= MAX_ATTEMPTS || now.duration_since(attempt.first) >= RETRY_WINDOW {
                continue;
            }
            attempt.attempts += 1;
            if send(player, Action::Pause) == SendOutcome::Accepted {
                self.interrupted.push(Interrupted {
                    player: player.clone(), pending_since: Some(now), failed_plays: 0,
                });
            } else if attempt.attempts < MAX_ATTEMPTS {
                attempt.retry_at = Some(now + Duration::from_millis(180 * u64::from(attempt.attempts)));
            }
        }
    }
}

#[cfg(test)]
mod tests;
