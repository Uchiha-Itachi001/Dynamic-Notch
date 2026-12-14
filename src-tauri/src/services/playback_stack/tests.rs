use super::{Action, PlaybackStack, SendOutcome, State};
use Action::{Pause, Play};
use State::{Paused, Playing, Stopped, Unknown};
use std::time::{Duration, Instant};

type Player = &'static str;
type Request = (Player, Action);

struct Fixture {
    start: Instant,
    stack: PlaybackStack<Player>,
}

impl Fixture {
    fn new() -> Self {
        Self {
            start: Instant::now(),
            stack: PlaybackStack::new(),
        }
    }

    fn observe(&mut self, ms: u64, sessions: &[(Player, State)], accepted: bool) -> Vec<Request> {
        let mut requests = Vec::new();
        self.stack.observe(self.start + Duration::from_millis(ms), sessions, |player, action| {
            requests.push((*player, action));
            accepted
        });
        requests
    }

    fn expect(&mut self, ms: u64, sessions: &[(Player, State)], expected: &[Request]) {
        assert_eq!(self.observe(ms, sessions, true), expected, "at {ms} ms");
    }

    fn interrupted() -> Self {
        let mut f = Self::new();
        f.expect(0, &[("music", Playing)], &[]);
        f.expect(100, &[("music", Playing), ("video", Playing)], &[("music", Pause)]);
        f.expect(200, &[("music", Paused), ("video", Playing)], &[]);
        f
    }

    fn nested() -> Self {
        let mut f = Self::interrupted();
        f.expect(
            300,
            &[("music", Paused), ("video", Playing), ("third", Playing)],
            &[("video", Pause)],
        );
        f.expect(400, &[("music", Paused), ("video", Paused), ("third", Playing)], &[]);
        f
    }
}

#[test]
fn startup_overlap_is_resolved_once_even_when_the_list_is_reordered() {
    let mut f = Fixture::new();
    f.expect(0, &[("first", Playing), ("second", Playing)], &[("first", Pause)]);
    f.expect(100, &[("second", Playing), ("first", Playing)], &[]);
    f.expect(1000, &[("second", Playing), ("first", Playing)], &[]);
    f.expect(1100, &[("first", Paused), ("second", Playing)], &[]);
    f.expect(1200, &[("first", Paused)], &[]);
    f.expect(1700, &[("first", Paused)], &[("first", Play)]);
}

#[test]
fn windows_current_breaks_a_startup_tie_but_cannot_override_a_new_start() {
    let both = [("video", Playing), ("music", Playing)];
    for already_playing in [true, false] {
        let mut f = Fixture::new();
        let current = if already_playing {
            f.expect(0, &[("music", Playing)], &[]);
            "music"
        } else {
            "video"
        };
        let mut requests = Vec::new();
        f.stack.observe_with(f.start + Duration::from_millis(100), &both, Some(&current), |id, action| {
            requests.push((*id, action));
            SendOutcome::Accepted
        });
        assert_eq!(requests, [("music", Pause)]);
        assert_eq!(f.stack.pending_pause_players(), ["music"]);
        f.stack.observe_with(f.start + Duration::from_millis(200), &both, Some(&"music"), |_, _| {
            panic!("a changing system hint must not reverse the pause")
        });
    }
}

#[test]
fn transient_pause_failure_recovers_without_playing_the_video_again() {
    let mut f = Fixture::new();
    let both = [("music", Playing), ("video", Playing)];
    f.expect(0, &both[..1], &[]);
    assert_eq!(f.observe(100, &both, false), [("music", Pause)]);
    assert_eq!(f.stack.next_wake_delay(f.start + Duration::from_millis(100)), Some(Duration::from_millis(180)));
    f.expect(150, &both, &[]);
    f.expect(280, &[both[1], both[0]], &[("music", Pause)]);
    f.expect(320, &[("music", Paused), ("video", Playing)], &[]);
    f.expect(400, &[("music", Paused)], &[]);
    f.expect(900, &[("music", Paused)], &[("music", Play)]);
}

#[test]
fn retry_stops_when_the_video_closes_or_the_player_is_unsupported() {
    let both = [("music", Playing), ("video", Playing)];
    let mut f = Fixture::new();
    f.expect(0, &both[..1], &[]);
    assert_eq!(f.observe(100, &both, false), [("music", Pause)]);
    f.expect(270, &both[..1], &[]);
    f.expect(400, &both[..1], &[]);
    for ms in [500, 700, 1100, 1700] {
        assert_eq!(f.observe(ms, &both, false), [("music", Pause)]);
    }
    f.expect(2500, &both, &[]);
    f.expect(5000, &both, &[]);
    f.expect(5100, &[("music", Paused)], &[]);
    f.expect(6000, &[("music", Paused)], &[]);
}

#[test]
fn accepted_pause_is_retried_only_if_both_still_play_after_timeout() {
    let mut f = Fixture::new();
    let both = [("music", Playing), ("video", Playing)];
    f.expect(0, &both[..1], &[]);
    f.expect(100, &both, &[("music", Pause)]);
    f.expect(2099, &both, &[]);
    f.expect(2100, &both, &[("music", Pause)]);
    f.expect(2200, &[("music", Paused)], &[]);
    f.expect(2700, &[("music", Paused)], &[("music", Play)]);
}

#[test]
fn tab_close_with_incomplete_list_and_busy_controls_restores_only_the_same_music() {
    let mut f = Fixture::interrupted();
    let music = [("music", Paused)];
    f.expect(300, &[], &[]);
    f.expect(400, &[("some-other-tab", Paused)], &[]);
    f.expect(500, &music, &[]);
    assert!(f.stack.has_quiet_timer());
    assert_eq!(f.observe(1000, &music, false), [("music", Play)]);
    f.expect(1150, &music, &[]);
    f.expect(1500, &music, &[("music", Play)]);
    f.expect(1600, &[("music", Playing)], &[]);
    f.expect(1700, &music, &[]);
    f.expect(2300, &music, &[]);
}

#[test]
fn closing_both_sessions_does_not_resume_a_replacement() {
    let mut f = Fixture::interrupted();
    f.expect(300, &[], &[]);
    f.expect(700, &[], &[]);
    f.expect(800, &[("reopened", Paused)], &[]);
    f.expect(1600, &[("reopened", Paused)], &[]);
    assert!(!f.stack.awaiting_change());
}

#[test]
fn accepted_play_that_never_started_gets_one_retry_then_stops() {
    let mut f = Fixture::interrupted();
    let music = [("music", Paused)];
    f.expect(300, &music, &[]);
    f.expect(800, &music, &[("music", Play)]);
    f.expect(2799, &music, &[]);
    f.expect(2800, &music, &[]);
    f.expect(3300, &music, &[("music", Play)]);
    f.expect(5300, &music, &[]);
    f.expect(6300, &music, &[]);
    assert!(!f.stack.awaiting_change());
}

#[test]
fn a_manual_pause_after_a_successful_resume_is_final() {
    let mut f = Fixture::interrupted();
    let music = [("music", Paused)];
    f.expect(300, &music, &[]);
    f.expect(800, &music, &[("music", Play)]);
    f.expect(850, &[("music", Playing)], &[]);
    f.expect(950, &music, &[]);
    f.expect(2950, &music, &[]);
    f.expect(3950, &music, &[]);
}

#[test]
fn immediate_recheck_distinguishes_a_quick_manual_restart_from_a_slow_pause() {
    let mut f = Fixture::new();
    let both = [("music", Playing), ("video", Playing)];
    f.expect(0, &both[..1], &[]);
    f.expect(100, &both, &[("music", Pause)]);
    // The worker reads the result immediately, before sleeping for the next update.
    f.expect(100, &[("music", Paused), ("video", Playing)], &[]);
    f.expect(160, &both, &[("video", Pause)]);
    f.expect(160, &[("music", Playing), ("video", Paused)], &[]);
    f.expect(300, &[("music", Paused)], &[]);
    f.expect(1000, &[("music", Paused)], &[]);
}

#[test]
fn restarting_video_in_the_same_sample_as_auto_resume_does_not_pause_video() {
    let mut f = Fixture::interrupted();
    f.expect(300, &[("music", Paused), ("video", Paused)], &[]);
    f.expect(950, &[("music", Paused), ("video", Paused)], &[("music", Play)]);
    f.expect(1000, &[("video", Playing), ("music", Playing)], &[("music", Pause)]);
    f.expect(1100, &[("video", Playing), ("music", Paused)], &[]);
    f.expect(1300, &[("music", Paused)], &[]);
    f.expect(1800, &[("music", Paused)], &[("music", Play)]);
}

#[test]
fn video_must_start_playing_and_stay_paused_before_music_returns() {
    let mut f = Fixture::new();
    f.expect(0, &[("music", Playing)], &[]);
    f.expect(100, &[("video", Paused), ("music", Playing)], &[]);
    f.expect(200, &[("video", Playing), ("music", Playing)], &[("music", Pause)]);
    f.expect(250, &[("video", Playing), ("music", Playing)], &[]);
    f.expect(300, &[("video", Playing), ("music", Paused)], &[]);
    f.expect(400, &[("video", Paused), ("music", Paused)], &[]);
    f.expect(899, &[("music", Paused), ("video", Paused)], &[]);
    f.expect(1050, &[("music", Paused), ("video", Paused)], &[("music", Play)]);
    f.expect(1150, &[("music", Playing), ("video", Paused)], &[]);
    f.expect(2000, &[("music", Playing), ("video", Paused)], &[]);
}

#[test]
fn short_video_gaps_reset_the_grace_period() {
    let mut f = Fixture::interrupted();
    f.expect(300, &[("music", Paused), ("video", Paused)], &[]);
    f.expect(550, &[("music", Paused), ("video", Playing)], &[]);
    f.expect(800, &[("music", Paused), ("video", Paused)], &[]);
    f.expect(1100, &[("music", Paused), ("video", Paused)], &[]);
    f.expect(1450, &[("music", Paused), ("video", Paused)], &[("music", Play)]);
}

#[test]
fn a_closed_or_stopped_interrupter_releases_music() {
    for stopped in [true, false] {
        let mut f = Fixture::interrupted();
        let mut remaining = vec![("music", Paused)];
        if stopped {
            remaining.push(("video", Stopped));
        }
        f.expect(300, &remaining, &[]);
        f.expect(950, &remaining, &[("music", Play)]);
    }
}

#[test]
fn never_resumes_a_manual_pause_even_if_it_coincides_with_a_new_player() {
    let mut f = Fixture::new();
    f.expect(0, &[("music", Playing), ("old", Paused)], &[]);
    f.expect(100, &[("music", Paused), ("old", Paused), ("video", Playing)], &[]);
    f.expect(200, &[("music", Paused), ("old", Paused), ("video", Paused)], &[]);
    f.expect(900, &[("music", Paused), ("old", Paused), ("video", Paused)], &[]);
}

#[test]
fn a_rejected_pause_never_grants_permission_to_resume() {
    let mut f = Fixture::new();
    f.expect(0, &[("music", Playing)], &[]);
    assert_eq!(
        f.observe(100, &[("music", Playing), ("video", Playing)], false),
        [("music", Pause)]
    );
    f.expect(200, &[("music", Paused), ("video", Playing)], &[]);
    f.expect(300, &[("music", Paused)], &[]);
    f.expect(950, &[("music", Paused)], &[]);
}

#[test]
fn an_unacknowledged_pause_expires_before_a_later_manual_pause() {
    let mut f = Fixture::new();
    f.expect(0, &[("music", Playing)], &[]);
    f.expect(100, &[("music", Playing), ("video", Playing)], &[("music", Pause)]);
    f.expect(4000, &[("music", Playing), ("video", Playing)], &[]);
    f.expect(4100, &[("music", Paused), ("video", Playing)], &[]);
    f.expect(4200, &[("music", Paused)], &[]);
    f.expect(5000, &[("music", Paused)], &[]);
}

#[test]
fn nested_interruptions_resume_in_reverse_order() {
    let mut f = Fixture::nested();
    f.expect(500, &[("music", Paused), ("video", Paused)], &[]);
    f.expect(1150, &[("music", Paused), ("video", Paused)], &[("video", Play)]);
    f.expect(1250, &[("music", Paused), ("video", Playing)], &[]);
    f.expect(1350, &[("music", Paused), ("video", Paused)], &[]);
    f.expect(2000, &[("music", Paused), ("video", Paused)], &[("music", Play)]);
}

#[test]
fn resuming_music_by_hand_moves_it_to_the_top_without_a_duplicate() {
    let mut f = Fixture::interrupted();
    f.expect(300, &[("music", Playing), ("video", Playing)], &[("video", Pause)]);
    f.expect(400, &[("music", Playing), ("video", Paused)], &[]);
    f.expect(500, &[("music", Paused), ("video", Paused)], &[]);
    f.expect(1150, &[("music", Paused), ("video", Paused)], &[("video", Play)]);
    f.expect(1250, &[("music", Paused), ("video", Playing)], &[]);
    f.expect(1350, &[("music", Paused), ("video", Paused)], &[]);
    f.expect(2000, &[("music", Paused), ("video", Paused)], &[]);
}

#[test]
fn a_new_player_during_grace_delays_the_original_resume() {
    let mut f = Fixture::interrupted();
    f.expect(300, &[("music", Paused)], &[]);
    f.expect(600, &[("music", Paused), ("third", Playing)], &[]);
    f.expect(1200, &[("music", Paused), ("third", Playing)], &[]);
    f.expect(1300, &[("music", Paused)], &[]);
    f.expect(1950, &[("music", Paused)], &[("music", Play)]);
}

#[test]
fn removed_or_stopped_suspended_players_are_forgotten() {
    for stopped in [true, false] {
        let mut f = Fixture::nested();
        let mut remaining = vec![("music", Paused), ("third", Playing)];
        if stopped {
            remaining.push(("video", Stopped));
        }
        f.expect(500, &remaining, &[]);
        // The same identifier reappearing paused does not restore its old resume permission.
        f.expect(600, &[("music", Paused), ("video", Paused), ("third", Playing)], &[]);
        f.expect(700, &[("music", Paused), ("video", Paused)], &[]);
        f.expect(1350, &[("music", Paused), ("video", Paused)], &[("music", Play)]);
    }
}

#[test]
fn a_buffering_video_cancels_an_in_progress_resume_delay() {
    let mut f = Fixture::interrupted();
    let idle = [("music", Paused), ("video", Paused)];
    f.expect(300, &idle, &[]);
    assert!(f.stack.awaiting_change());
    f.expect(900, &[("music", Paused), ("video", Unknown)], &[]);
    f.expect(1200, &idle, &[]);
    f.expect(1800, &idle, &[("music", Play)]);
}

#[test]
fn losing_playback_status_does_not_leave_a_pending_pause_forever() {
    let mut f = Fixture::new();
    f.expect(0, &[("music", Playing)], &[]);
    f.expect(100, &[("music", Playing), ("video", Playing)], &[("music", Pause)]);
    f.expect(2500, &[("music", Unknown), ("video", Playing)], &[]);
    assert!(!f.stack.awaiting_change());
    f.expect(2800, &[("music", Paused), ("video", Paused)], &[]);
    f.expect(3500, &[("music", Paused), ("video", Paused)], &[]);
}

#[test]
fn unknown_active_state_is_not_a_pause() {
    let mut f = Fixture::interrupted();
    f.expect(300, &[("music", Paused), ("video", Unknown)], &[]);
    f.expect(1200, &[("music", Paused), ("video", Unknown)], &[]);
    f.expect(1300, &[("music", Paused), ("video", Playing)], &[]);
    f.expect(1400, &[("music", Paused), ("video", Paused)], &[]);
    f.expect(2050, &[("music", Paused), ("video", Paused)], &[("music", Play)]);
}

#[test]
fn unknown_suspended_state_does_not_skip_to_an_older_player() {
    let mut f = Fixture::nested();
    f.expect(500, &[("music", Paused), ("video", Unknown), ("third", Playing)], &[]);
    f.expect(600, &[("music", Paused), ("video", Unknown)], &[]);
    f.expect(1250, &[("music", Paused), ("video", Unknown)], &[]);
    f.expect(1500, &[("music", Paused), ("video", Paused)], &[]);
    f.expect(2150, &[("music", Paused), ("video", Paused)], &[("video", Play)]);
}

#[test]
fn failed_or_unconfirmed_resume_must_not_play_an_older_entry() {
    for accepted in [true, false] {
        let mut f = Fixture::nested();
        let quiet = [("music", Paused), ("video", Paused)];
        f.expect(500, &quiet, &[]);
        assert_eq!(f.observe(1150, &quiet, accepted), [("video", Play)]);
        for ms in [1250, 1900, 3000, 6000] {
            let requests = f.observe(ms, &quiet, accepted);
            assert!(
                !requests.contains(&("music", Play)),
                "at {ms} ms, accepted = {accepted}"
            );
        }
    }
}

#[test]
fn new_player_superseding_in_flight_resume_pauses_the_resumed_player_instead() {
    let mut f = Fixture::interrupted();
    f.expect(300, &[("music", Paused), ("video", Paused)], &[]);
    f.expect(950, &[("music", Paused), ("video", Paused)], &[("music", Play)]);
    // User restarts video before music acknowledges Play.
    f.expect(1000, &[("music", Paused), ("video", Playing)], &[]);
    // Music's in-flight Play arrives: pause music, never pause the user's video.
    f.expect(1080, &[("music", Playing), ("video", Playing)], &[("music", Pause)]);
    f.expect(1150, &[("music", Paused), ("video", Playing)], &[]);
    f.expect(1300, &[("music", Paused), ("video", Paused)], &[]);
    f.expect(1900, &[("music", Paused), ("video", Paused)], &[("music", Play)]);
}

#[test]
fn timed_out_superseded_resume_keeps_paused_player_in_stack() {
    let mut f = Fixture::interrupted();
    f.expect(300, &[("music", Paused), ("video", Paused)], &[]);
    f.expect(950, &[("music", Paused), ("video", Paused)], &[("music", Play)]);
    f.expect(1000, &[("music", Paused), ("video", Playing)], &[]);
    // Even if music never turned Playing within ACK_TIMEOUT, video keeps playing and music resumes later.
    f.expect(3200, &[("music", Paused), ("video", Playing)], &[]);
    f.expect(3300, &[("music", Paused), ("video", Paused)], &[]);
    f.expect(3900, &[("music", Paused), ("video", Paused)], &[("music", Play)]);
}

#[test]
fn unrelated_unknown_session_does_not_block_resume() {
    let mut f = Fixture::interrupted();
    f.expect(300, &[("music", Paused), ("video", Paused), ("idle-tab", Unknown)], &[]);
    f.expect(950, &[("music", Paused), ("video", Paused), ("idle-tab", Unknown)], &[("music", Play)]);
}

#[test]
fn aborted_resume_preserves_interrupted_stack() {
    let mut f = Fixture::interrupted();
    f.expect(300, &[("music", Paused), ("video", Paused)], &[]);
    let mut requests = Vec::new();
    f.stack.observe_with(
        f.start + Duration::from_millis(950),
        &[("music", Paused), ("video", Paused)],
        None,
        |player, action| {
            requests.push((*player, action));
            SendOutcome::AbortedByActive
        },
    );
    assert_eq!(requests, &[("music", Play)]);
    f.expect(1000, &[("music", Paused), ("video", Playing)], &[]);
    f.expect(1100, &[("music", Paused), ("video", Paused)], &[]);
    f.expect(1700, &[("music", Paused), ("video", Paused)], &[("music", Play)]);
}

#[test]
fn next_wake_delay_tracks_quiet_and_ack_deadlines() {
    let mut f = Fixture::interrupted();
    assert!(f.stack.is_pending_pause(&"music") == false);
    f.expect(300, &[("music", Paused), ("video", Paused)], &[]);
    assert_eq!(
        f.stack.next_wake_delay(f.start + Duration::from_millis(450)),
        Some(Duration::from_millis(350))
    );
    f.expect(950, &[("music", Paused), ("video", Paused)], &[("music", Play)]);
    assert_eq!(
        f.stack.next_wake_delay(f.start + Duration::from_millis(1200)),
        Some(Duration::from_millis(1750))
    );
}
