//! Which points of an account's value history to keep. The background records the value at most once an hour;
//! the core decides what survives: every point of the last week, then the last point of each day, for about a year.

const HOUR: u64 = 3_600_000;
const DAY: u64 = 24 * HOUR;
const WEEK: u64 = 7 * DAY;
const KEEP: u64 = 400 * DAY;

/// `points`: `(time in ms, value)`, oldest first.
pub fn compact(points: &[(u64, f64)], now: u64) -> Vec<(u64, f64)> {
    let mut out: Vec<(u64, f64)> = Vec::with_capacity(points.len());
    for &(t, v) in points {
        if now.saturating_sub(t) > KEEP {
            continue;
        }
        let old = now.saturating_sub(t) > WEEK;
        // An old point replaces the previous one of the same day: the day keeps its closing value.
        if old && out.last().is_some_and(|&(p, _)| p / DAY == t / DAY) {
            out.pop();
        }
        out.push((t, v));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_000 * DAY;

    #[test]
    fn recent_week_keeps_every_point() {
        let pts: Vec<_> = (0..48).map(|i| (NOW - i * HOUR, i as f64)).rev().collect();
        assert_eq!(compact(&pts, NOW), pts);
    }

    #[test]
    fn older_days_keep_their_last_point() {
        let day = NOW - 30 * DAY;
        let pts = [(day + HOUR, 1.0), (day + 5 * HOUR, 2.0), (day + 23 * HOUR, 3.0), (day + DAY + HOUR, 4.0)];
        assert_eq!(compact(&pts, NOW), vec![(day + 23 * HOUR, 3.0), (day + DAY + HOUR, 4.0)]);
    }

    #[test]
    fn points_older_than_the_window_go() {
        let pts = [(NOW - 401 * DAY, 1.0), (NOW - 10 * DAY, 2.0), (NOW - HOUR, 3.0)];
        assert_eq!(compact(&pts, NOW), vec![(NOW - 10 * DAY, 2.0), (NOW - HOUR, 3.0)]);
    }
}
