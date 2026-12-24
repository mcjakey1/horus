//! The window opens where it was when Horus closed, and always whole on a screen: that screen
//! may be gone, or smaller than the window (E9-1).

use crate::settings::Theme;
use serde::{Deserialize, Serialize};
use tauri::window::Color;
use tauri::{PhysicalPosition, PhysicalSize, Runtime, WebviewWindow, Window};

/// The whole window with its frame and menu bar, in the screen's own pixels.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    /// The rest is then the place it goes back to.
    #[serde(default)]
    pub maximized: bool,
}

/// On Windows a window has an edge that can't be seen, left, right and below: one that fills
/// half of the screen starts a few pixels outside.
const EDGE: i32 = if cfg!(windows) { 16 } else { 0 };

/// `want` as it is when it is on `screen`, apart from that edge, and else moved and made smaller
/// until it is. The title bar is never above it.
fn fit(want: Place, screen: Place) -> Place {
    let room = |at: i32, size: u32, from: i32, space: u32, before: i32| {
        let [a, s, first, end] = [
            at.into(),
            size.into(),
            from.into(),
            i64::from(from) + i64::from(space),
        ];
        if a >= first - i64::from(before) && a + s <= end + i64::from(EDGE) {
            return (at, size);
        }
        let size = size.min(space);
        (a.clamp(first, end - i64::from(size)) as i32, size)
    };
    let (x, width) = room(want.x, want.width, screen.x, screen.width, EDGE);
    let (y, height) = room(want.y, want.height, screen.y, screen.height, 0);
    Place {
        x,
        y,
        width,
        height,
        ..want
    }
}

/// How many pixels of `a` lie on `b`.
fn overlap(a: &Place, b: &Place) -> i64 {
    let shared = |at: i32, size: u32, from: i32, space: u32| {
        let end = |at: i32, size: u32| i64::from(at) + i64::from(size);
        (end(at, size).min(end(from, space)) - i64::from(at.max(from))).max(0)
    };
    shared(a.x, a.width, b.x, b.width) * shared(a.y, a.height, b.y, b.height)
}

/// The screen most of `want` is on; `None` when it is on none of them.
fn pick(want: &Place, screens: &[Place]) -> Option<Place> {
    let on = screens.iter().filter(|s| overlap(want, s) > 0);
    on.max_by_key(|s| overlap(want, s)).copied()
}

fn of<R: Runtime>(w: &Window<R>) -> Option<Place> {
    let (at, size) = (w.outer_position().ok()?, w.outer_size().ok()?);
    let place = Place {
        x: at.x,
        y: at.y,
        width: size.width,
        height: size.height,
        maximized: false,
    };
    (size.width > 0 && size.height > 0).then_some(place)
}

fn put<R: Runtime>(w: &Window<R>, to: Place) {
    let _ = w.set_position(PhysicalPosition::new(to.x, to.y));
    // `set_size` is without the frame.
    if let (Ok(outer), Ok(inner)) = (w.outer_size(), w.inner_size()) {
        let width = to
            .width
            .saturating_sub(outer.width - inner.width.min(outer.width));
        let height = (to.height).saturating_sub(outer.height - inner.height.min(outer.height));
        let _ = w.set_size(PhysicalSize::new(width, height));
    }
}

/// The title bar, the menu and the ground under the page in the artist's theme. Before the window
/// shows, or a dark start is a white window until the page is drawn (E6-3).
pub fn dress<R: Runtime>(w: &WebviewWindow<R>, theme: Theme) {
    let chosen = match theme {
        Theme::System => None,
        Theme::Light => Some(tauri::Theme::Light),
        Theme::Dark => Some(tauri::Theme::Dark),
    };
    let _ = w.set_theme(chosen);
    // styles.css `--shell`
    let shell = match chosen.or_else(|| w.theme().ok()) {
        Some(tauri::Theme::Dark) => Color(0x15, 0x15, 0x15, 0xFF),
        _ => Color(0xF3, 0xF3, 0xF2, 0xFF),
    };
    let _ = w.set_background_color(Some(shell));
}

/// Shows the window at `last`, or on a first run where the system puts it. Returns its place.
pub fn open_at<R: Runtime>(w: &Window<R>, last: Option<Place>) -> Option<Place> {
    let work = |m: &tauri::Monitor| {
        let area = m.work_area();
        Place {
            x: area.position.x,
            y: area.position.y,
            width: area.size.width,
            height: area.size.height,
            maximized: false,
        }
    };
    let now = of(w);
    let want = last.or(now);
    let screens: Vec<Place> = w
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(work)
        .collect();
    let main = || w.primary_monitor().ok().flatten().as_ref().map(work);
    let to = want.and_then(|want| Some(fit(want, pick(&want, &screens).or_else(main)?)));
    if let Some(to) = to.filter(|_| to != now) {
        put(w, to);
        if to.maximized {
            let _ = w.maximize();
        }
    }
    let _ = w.show();
    // Another screen can have another scale, and a hidden window may hear of it only now.
    if let Some(to) = to.filter(|to| !to.maximized && of(w).is_some_and(|now| now != *to)) {
        put(w, to);
    }
    to
}

/// After a move or a new size, unless the window is minimised, full screen or maximised: none of
/// these is a place to go back to. A window that is being maximised moves first and is known to
/// be maximised only with its new size, so a move with another size waits for that.
pub fn note<R: Runtime>(w: &Window<R>, moved: bool, last: &mut Option<Place>) {
    if w.is_minimized().unwrap_or(true) || w.is_fullscreen().unwrap_or(true) {
        return;
    }
    if w.is_maximized().unwrap_or(false) {
        if let Some(p) = last {
            p.maximized = true;
        }
        return;
    }
    let size = |p: &Place| (p.width, p.height);
    if let Some(now) = of(w)
        && (!moved || last.as_ref().map(size) == Some(size(&now)))
    {
        *last = Some(now);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(x: i32, y: i32, width: u32, height: u32) -> Place {
        Place {
            x,
            y,
            width,
            height,
            maximized: false,
        }
    }

    #[test]
    fn the_window_always_fits_on_a_screen() {
        let laptop = at(0, 0, 1280, 672);
        let side = at(1280, -200, 1920, 1032);
        // A place that is fine stays, on the second screen and with the unseen edge outside too.
        for (want, screen) in [
            (at(100, 40, 1000, 600), laptop),
            (at(1400, -100, 1500, 900), side),
            (at(-EDGE / 2, 0, 640, 672), laptop),
        ] {
            assert_eq!(pick(&want, &[laptop, side]), Some(screen));
            assert_eq!(fit(want, screen), want);
        }
        // Taller than the screen: the bottom, with the footer, comes up from under the taskbar.
        let tall = fit(at(50, 50, 1200, 852), laptop);
        assert_eq!(
            (tall.x, tall.y, tall.width, tall.height),
            (50, 0, 1200, 672)
        );
        // The second screen is gone.
        let lost = at(1400, -100, 1000, 600);
        assert_eq!(pick(&lost, &[laptop]), None);
        let found = fit(lost, laptop);
        assert_eq!(found, at(280, 0, 1000, 600));
        // What a hand-edited settings.json can hold.
        let odd = at(i32::MAX, i32::MIN, u32::MAX, u32::MAX);
        assert_eq!(fit(odd, laptop), at(0, 0, 1280, 672));
        assert_eq!(pick(&odd, &[laptop, side]), None);
        // Mostly on the second screen, and maximised stays what it is.
        let both = Place {
            maximized: true,
            ..at(1200, 0, 900, 600)
        };
        assert_eq!(pick(&both, &[laptop, side]), Some(side));
        assert!(fit(both, side).maximized);
    }
}
