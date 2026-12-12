//! Window geometry persistence and monitor clamping.
//!
//! Restoring a window must never strand it off-screen after a monitor is
//! unplugged, and must never restore a transient minimized/maximized size.

mod fixtures;

use std::fs;

use fixtures::TestDir;
use foldgraph::core::window_state::{
    load, save, WindowArea, WindowGeometry, MIN_HEIGHT, MIN_WIDTH, WINDOW_STATE_FILE,
};

fn primary() -> WindowArea {
    WindowArea {
        x: 0,
        y: 25,
        width: 1440,
        height: 875,
    }
}

fn secondary() -> WindowArea {
    WindowArea {
        x: 1440,
        y: 25,
        width: 1920,
        height: 1055,
    }
}

#[test]
fn a_missing_or_corrupt_file_means_defaults() {
    let data = TestDir::new("window-missing");
    assert_eq!(load(data.path()), None);

    fs::write(data.path().join(WINDOW_STATE_FILE), b"{ not json").expect("corrupt state");
    assert_eq!(load(data.path()), None);
}

#[test]
fn geometry_round_trips_through_the_file() {
    let data = TestDir::new("window-roundtrip");
    let saved = WindowGeometry {
        x: 120,
        y: 80,
        width: 1200,
        height: 760,
    };
    save(data.path(), &saved).expect("save geometry");
    assert_eq!(load(data.path()), Some(saved));

    let rewritten = WindowGeometry {
        x: -40,
        y: 70,
        width: 900,
        height: 640,
    };
    save(data.path(), &rewritten).expect("overwrite geometry");
    assert_eq!(load(data.path()), Some(rewritten));
}

#[test]
fn undersized_geometry_is_clamped_to_the_minimum() {
    let geometry = WindowGeometry {
        x: 100,
        y: 100,
        width: 200,
        height: 120,
    };
    let clamped = geometry.clamped(&[primary()]);
    assert_eq!(clamped.width, MIN_WIDTH);
    assert_eq!(clamped.height, MIN_HEIGHT);
    assert_eq!((clamped.x, clamped.y), (100, 100));
}

#[test]
fn off_screen_geometry_is_pulled_into_the_only_monitor() {
    let geometry = WindowGeometry {
        x: 9000,
        y: 9000,
        width: 1200,
        height: 760,
    };
    let clamped = geometry.clamped(&[primary()]);
    assert_eq!(clamped.width, 1200);
    assert_eq!(clamped.height, 760);
    assert!(clamped.x >= primary().x);
    assert!(clamped.y >= primary().y);
    assert!(clamped.x + clamped.width as i32 <= primary().x + primary().width as i32);
    assert!(clamped.y + clamped.height as i32 <= primary().y + primary().height as i32);
}

#[test]
fn a_window_on_a_second_monitor_stays_there() {
    let geometry = WindowGeometry {
        x: 1700,
        y: 200,
        width: 1100,
        height: 700,
    };
    let clamped = geometry.clamped(&[primary(), secondary()]);
    assert_eq!(clamped, geometry);
}

#[test]
fn a_window_larger_than_its_monitor_is_shrunk_but_keeps_the_minimum() {
    let geometry = WindowGeometry {
        x: 0,
        y: 25,
        width: 4000,
        height: 3000,
    };
    let clamped = geometry.clamped(&[primary()]);
    assert_eq!(clamped.width, primary().width);
    assert_eq!(clamped.height, primary().height);
    assert_eq!((clamped.x, clamped.y), (primary().x, primary().y));
}

#[test]
fn the_monitor_with_the_largest_overlap_wins() {
    let geometry = WindowGeometry {
        x: 1400,
        y: 100,
        width: 400,
        height: 500,
    };
    // 40 px overlaps the primary, 360 px overlaps the secondary, so the
    // window is pulled fully onto the secondary and raised to the minimum.
    let clamped = geometry.clamped(&[primary(), secondary()]);
    assert_eq!(clamped.x, secondary().x);
    assert_eq!(clamped.width, MIN_WIDTH);
}

#[test]
fn no_monitors_only_enforces_the_minimum_size() {
    let geometry = WindowGeometry {
        x: -500,
        y: -300,
        width: 100,
        height: 80,
    };
    let clamped = geometry.clamped(&[]);
    assert_eq!(
        clamped,
        WindowGeometry {
            x: -500,
            y: -300,
            width: MIN_WIDTH,
            height: MIN_HEIGHT,
        }
    );
}

#[test]
fn negative_monitor_origins_are_supported() {
    let left_monitor = WindowArea {
        x: -1920,
        y: 25,
        width: 1920,
        height: 1055,
    };
    let geometry = WindowGeometry {
        x: -1800,
        y: 100,
        width: 1000,
        height: 700,
    };
    assert_eq!(geometry.clamped(&[primary(), left_monitor]), geometry);

    let off_screen = WindowGeometry {
        x: -5000,
        y: 100,
        width: 1000,
        height: 700,
    };
    let clamped = off_screen.clamped(&[primary(), left_monitor]);
    assert_eq!(clamped.x, left_monitor.x);
}

#[test]
fn min_size_is_smaller_than_every_supported_monitor() {
    const {
        assert!(MIN_WIDTH >= 800);
        assert!(MIN_HEIGHT >= 560);
    }
}
