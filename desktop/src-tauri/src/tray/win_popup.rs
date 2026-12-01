use super::{ManagedTrayState, EVENT_TRAY_OPENED, TRAY_WINDOW_LABEL};
use tauri::{
    Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalRect, PhysicalSize, Rect, Runtime,
    WebviewWindow,
};

#[derive(Default)]
pub(super) struct Presentation {
    ready: bool,
    pub(super) pending: Option<PhysicalRect<i32, u32>>,
}

impl Presentation {
    fn request(&mut self, anchor: PhysicalRect<i32, u32>) -> Option<PhysicalRect<i32, u32>> {
        if self.ready {
            Some(anchor)
        } else {
            self.pending = Some(anchor);
            None
        }
    }

    fn mark_ready(&mut self) -> Option<PhysicalRect<i32, u32>> {
        self.ready = true;
        self.pending.take()
    }
}

pub(super) fn request_open<R: Runtime>(
    window: &WebviewWindow<R>,
    cursor: PhysicalPosition<f64>,
    icon: Rect,
) {
    // [FORK-FIX]: Shell_NotifyIconGetRect returns screen pixels on Windows. An empty
    // rect means Explorer couldn't resolve the icon, so use the actual click point.
    let mut anchor = PhysicalRect {
        position: icon.position.to_physical::<i32>(1.0),
        size: icon.size.to_physical::<u32>(1.0),
    };
    if anchor.size.width == 0 || anchor.size.height == 0 {
        anchor = PhysicalRect {
            position: cursor.cast(),
            size: PhysicalSize::new(0, 0),
        };
    }
    let state = window.state::<ManagedTrayState>();
    let anchor = state.windows_popup.lock().unwrap().request(anchor);
    show_if_requested(window, anchor);
}

pub(super) fn mark_ready<R: Runtime>(window: &WebviewWindow<R>) {
    let state = window.state::<ManagedTrayState>();
    let anchor = state.windows_popup.lock().unwrap().mark_ready();
    show_if_requested(window, anchor);
}

fn show_if_requested<R: Runtime>(
    window: &WebviewWindow<R>,
    anchor: Option<PhysicalRect<i32, u32>>,
) {
    if let Some(anchor) = anchor {
        if let Err(error) = show_anchored(window, anchor) {
            eprintln!("Windows tray card could not open: {error}");
        }
    }
}

fn show_anchored<R: Runtime>(
    window: &WebviewWindow<R>,
    anchor: PhysicalRect<i32, u32>,
) -> Result<(), String> {
    let (anchor_x, anchor_y) = center(anchor);
    let monitor = window
        .monitor_from_point(anchor_x, anchor_y)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "tray icon is outside the available monitors".to_string())?;
    let configuration = window
        .config()
        .app
        .windows
        .iter()
        .find(|config| config.label == TRAY_WINDOW_LABEL)
        .ok_or_else(|| "tray card has no window configuration".to_string())?;
    let scale = monitor.scale_factor();
    let desired =
        LogicalSize::new(configuration.width, configuration.height).to_physical::<u32>(scale);
    let work = *monitor.work_area();
    let size = PhysicalSize::new(
        desired.width.min(work.size.width),
        desired.height.min(work.size.height),
    );
    let position = popup_origin(anchor, work, size);

    // [FORK-FIX]: Move while hidden, so the destination DPI is selected before sizing.
    // WM_DPICHANGED can adjust position during that first move, so anchor it again.
    window
        .set_position(position)
        .map_err(|error| error.to_string())?;
    window.set_size(size).map_err(|error| error.to_string())?;
    window
        .set_position(position)
        .map_err(|error| error.to_string())?;
    window.show().map_err(|error| error.to_string())?;
    window.set_focus().map_err(|error| error.to_string())?;
    window
        .emit(EVENT_TRAY_OPENED, ())
        .map_err(|error| error.to_string())
}

fn center(rect: PhysicalRect<i32, u32>) -> (f64, f64) {
    (
        f64::from(rect.position.x) + f64::from(rect.size.width) / 2.0,
        f64::from(rect.position.y) + f64::from(rect.size.height) / 2.0,
    )
}

fn popup_origin(
    anchor: PhysicalRect<i32, u32>,
    work: PhysicalRect<i32, u32>,
    size: PhysicalSize<u32>,
) -> PhysicalPosition<i32> {
    let (anchor_x, anchor_y) = center(anchor);
    let (left, top) = (f64::from(work.position.x), f64::from(work.position.y));
    let (right, bottom) = (
        left + f64::from(work.size.width),
        top + f64::from(work.size.height),
    );
    let (width, height) = (f64::from(size.width), f64::from(size.height));
    let centered_x = anchor_x - width / 2.0;
    let centered_y = anchor_y - height / 2.0;

    let (x, y) = if anchor_y < top {
        (centered_x, top)
    } else if anchor_y >= bottom {
        (centered_x, bottom - height)
    } else if anchor_x < left {
        (left, centered_y)
    } else if anchor_x >= right {
        (right - width, centered_y)
    } else if anchor_y < top + f64::from(work.size.height) / 2.0 {
        // Auto-hidden taskbars and the icon overflow flyout can overlap the work area.
        (centered_x, anchor_y + f64::from(anchor.size.height) / 2.0)
    } else {
        (
            centered_x,
            anchor_y - f64::from(anchor.size.height) / 2.0 - height,
        )
    };
    PhysicalPosition::new(
        x.round().clamp(left, right - width) as i32,
        y.round().clamp(top, bottom - height) as i32,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: i32, y: i32, width: u32, height: u32) -> PhysicalRect<i32, u32> {
        PhysicalRect {
            position: PhysicalPosition::new(x, y),
            size: PhysicalSize::new(width, height),
        }
    }

    #[test]
    fn aligns_to_work_area_on_top_and_bottom_monitors_at_different_dpi() {
        let top_work = rect(-2560, -1380, 2560, 1380);
        let bottom_work = rect(0, 0, 1920, 1020);
        for (scale, width, height) in [(1.25, 430, 575), (1.5, 516, 690), (2.0, 688, 920)] {
            let size = LogicalSize::new(344.0, 460.0).to_physical::<u32>(scale);
            assert_eq!(size, PhysicalSize::new(width, height));
            assert_eq!(
                popup_origin(rect(-44, -1428, 24, 24), top_work, size),
                PhysicalPosition::new(-(width as i32), -1380)
            );
            assert_eq!(
                popup_origin(rect(1844, 1032, 32, 32), bottom_work, size),
                PhysicalPosition::new(1920 - width as i32, 1020 - height as i32)
            );
            // A bottom taskbar on a monitor with negative virtual Y still opens upwards.
            let upper_work = rect(-1920, -1080, 1920, 1020);
            assert_eq!(
                popup_origin(rect(-70, -54, 24, 30), upper_work, size),
                PhysicalPosition::new(-(width as i32), -60 - height as i32)
            );
        }
    }

    #[test]
    fn supports_a_left_taskbar_and_cancels_a_pending_open() {
        let work = rect(-1560, 0, 1560, 900);
        let icon = rect(-1594, 660, 24, 24);
        assert_eq!(
            popup_origin(icon, work, PhysicalSize::new(516, 690)),
            PhysicalPosition::new(-1560, 210)
        );
        let mut presentation = Presentation::default();
        assert!(presentation.request(icon).is_none());
        presentation.pending = None;
        assert!(presentation.mark_ready().is_none());
        let anchor = presentation.request(icon).expect("ready popup accepts click");
        assert_eq!(anchor.position, icon.position);
        assert_eq!(anchor.size, icon.size);
    }
}
