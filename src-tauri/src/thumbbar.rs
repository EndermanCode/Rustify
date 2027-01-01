//! The buttons Windows shows under the window's preview in the taskbar: previous, play or pause, next.

/// What a button shows.
#[cfg(any(windows, test))]
#[derive(Clone, Copy)]
enum Glyph {
    Previous,
    Play,
    Pause,
    Next,
}

/// Whether the point, in a square from 0 to 1, is part of the glyph.
#[cfg(any(windows, test))]
fn covers(glyph: Glyph, x: f32, y: f32) -> bool {
    // A triangle pointing right, from `left` to `right`, as tall as the glyph.
    let triangle = |left: f32, right: f32, top: f32| x >= left && (y - 0.5).abs() <= (0.5 - top) * (1.0 - (x - left) / (right - left));
    let bar = |left: f32, right: f32, top: f32| x >= left && x < right && y >= top && y < 1.0 - top;
    match glyph {
        Glyph::Play => triangle(0.27, 0.81, 0.19),
        Glyph::Pause => bar(0.25, 0.43, 0.2) || bar(0.57, 0.75, 0.2),
        Glyph::Next => triangle(0.19, 0.67, 0.22) || bar(0.69, 0.81, 0.22),
        Glyph::Previous => covers(Glyph::Next, 1.0 - x, y),
    }
}

/// The glyph as a picture of `size` by `size` pixels: blue, green, red and how solid, for each pixel.
#[cfg(any(windows, test))]
fn picture(glyph: Glyph, size: usize, shade: u8) -> Vec<u8> {
    // Each pixel is looked at in this many places a side, which smooths the slanted edges.
    const FINE: usize = 4;
    let mut pixels = Vec::with_capacity(size * size * 4);
    for row in 0..size {
        for column in 0..size {
            let mut hits = 0;
            for dy in 0..FINE {
                for dx in 0..FINE {
                    let at = |pixel: usize, part: usize| (pixel as f32 + (part as f32 + 0.5) / FINE as f32) / size as f32;
                    hits += usize::from(covers(glyph, at(column, dx), at(row, dy)));
                }
            }
            pixels.extend([shade, shade, shade, (hits * 255 / (FINE * FINE)) as u8]);
        }
    }
    pixels
}

#[cfg(not(windows))]
pub fn install(_window: &tauri::WebviewWindow) {}

#[cfg(not(windows))]
pub fn set_playing(_app: &tauri::AppHandle, _playing: bool) {}

#[cfg(windows)]
pub use system::{install, set_playing};

#[cfg(windows)]
mod system {
    use super::{picture, Glyph};
    use crate::hub;
    use std::cell::RefCell;
    use tauri::{AppHandle, Manager, WebviewWindow};
    use windows::{
        core::w,
        Win32::{
            Foundation::{HWND, LPARAM, LRESULT, WPARAM},
            System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER},
            UI::{
                Shell::{DefSubclassProc, ITaskbarList3, SetWindowSubclass, TaskbarList, THBF_ENABLED, THB_FLAGS, THB_ICON, THB_TOOLTIP, THUMBBUTTON},
                WindowsAndMessaging::{CreateIcon, GetSystemMetrics, RegisterWindowMessageW, HICON, SM_CXSMICON, WM_COMMAND},
            },
        },
    };
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};

    const PREVIOUS: u32 = 1;
    const TOGGLE: u32 = 2;
    const NEXT: u32 = 3;
    /// How Windows marks a click on one of the buttons.
    const CLICKED: usize = 0x1800;

    struct Bar {
        app: AppHandle,
        window: HWND,
        taskbar: ITaskbarList3,
        previous: HICON,
        play: HICON,
        pause: HICON,
        next: HICON,
        playing: bool,
        /// Windows has been given the buttons; from then on they can only be changed.
        added: bool,
        /// The message Windows sends when the window's button in the taskbar is there, also anew after
        /// the taskbar was restarted. Only then can it be given buttons.
        button_there: u32,
    }

    // Everything here happens on the thread the window belongs to.
    thread_local! {
        static BAR: RefCell<Option<Bar>> = const { RefCell::new(None) };
    }

    fn icon(glyph: Glyph, size: usize, shade: u8) -> Option<HICON> {
        let pixels = picture(glyph, size, shade);
        // The picture says itself how solid each pixel is, so nothing is masked out.
        let mask = vec![0u8; size * size];
        unsafe { CreateIcon(None, size as i32, size as i32, 1, 32, mask.as_ptr(), pixels.as_ptr()) }.ok()
    }

    /// The taskbar follows the system's colours, not the app's: dark glyphs on a light one.
    fn shade() -> u8 {
        let light: Result<u32, _> = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")
            .and_then(|key| key.get_value("SystemUsesLightTheme"));
        if light.is_ok_and(|light| light == 1) { 0x20 } else { 0xff }
    }

    fn button(id: u32, icon: HICON, tip: &str) -> THUMBBUTTON {
        let mut button = THUMBBUTTON { dwMask: THB_ICON | THB_TOOLTIP | THB_FLAGS, iId: id, hIcon: icon, dwFlags: THBF_ENABLED, ..Default::default() };
        // The last place stays empty: that is where the text ends.
        let room = button.szTip.len() - 1;
        for (place, unit) in button.szTip.iter_mut().zip(tip.encode_utf16().take(room)) {
            *place = unit;
        }
        button
    }

    impl Bar {
        fn show(&mut self) {
            let (toggle, tip) = if self.playing { (self.pause, "Pause") } else { (self.play, "Wiedergabe") };
            let buttons = [button(PREVIOUS, self.previous, "Zurück"), button(TOGGLE, toggle, tip), button(NEXT, self.next, "Weiter")];
            unsafe {
                if self.added {
                    let _ = self.taskbar.ThumbBarUpdateButtons(self.window, &buttons);
                } else {
                    // Fails while the window has no button in the taskbar yet, as when it starts hidden.
                    self.added = self.taskbar.ThumbBarAddButtons(self.window, &buttons).is_ok();
                }
            }
        }
    }

    unsafe extern "system" fn heard(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM, _id: usize, _data: usize) -> LRESULT {
        if message == WM_COMMAND && (wparam.0 >> 16) & 0xffff == CLICKED {
            let method = match (wparam.0 & 0xffff) as u32 {
                PREVIOUS => "previous",
                TOGGLE => "toggle",
                NEXT => "next",
                _ => "",
            };
            let app = BAR.with(|bar| bar.try_borrow().ok()?.as_ref().map(|bar| bar.app.clone()));
            if let (Some(app), false) = (app, method.is_empty()) {
                hub::tell(&app, method);
                return LRESULT(0);
            }
        } else {
            // While `show` waits for the taskbar, Windows may well deliver further messages to this window.
            // Those find the bar in use. Insisting on it would panic, and a panic in here ends the app.
            BAR.with(|bar| {
                let Ok(mut bar) = bar.try_borrow_mut() else { return };
                if let Some(bar) = bar.as_mut().filter(|bar| bar.button_there == message) {
                    bar.added = false;
                    bar.show();
                }
            });
        }
        DefSubclassProc(window, message, wparam, lparam)
    }

    /// Gives the window its buttons. Has to be called on the thread the window belongs to.
    pub fn install(window: &WebviewWindow) {
        let Ok(hwnd) = window.hwnd() else { return };
        let made = (|| unsafe {
            let taskbar: ITaskbarList3 = CoCreateInstance(&TaskbarList, None, CLSCTX_INPROC_SERVER).ok()?;
            taskbar.HrInit().ok()?;
            let size = GetSystemMetrics(SM_CXSMICON).max(16) as usize;
            let shade = shade();
            Some(Bar {
                app: window.app_handle().clone(),
                window: hwnd,
                taskbar,
                previous: icon(Glyph::Previous, size, shade)?,
                play: icon(Glyph::Play, size, shade)?,
                pause: icon(Glyph::Pause, size, shade)?,
                next: icon(Glyph::Next, size, shade)?,
                playing: false,
                added: false,
                button_there: RegisterWindowMessageW(w!("TaskbarButtonCreated")),
            })
        })();
        // Without the buttons the app is the same as before; it is no reason not to start.
        let Some(mut bar) = made else { return };
        bar.show();
        BAR.set(Some(bar));
        unsafe {
            let _ = SetWindowSubclass(hwnd, Some(heard), 1, 0);
        }
    }

    /// Makes the middle button show what a click on it does now.
    pub fn set_playing(app: &AppHandle, playing: bool) {
        let _ = app.run_on_main_thread(move || {
            BAR.with_borrow_mut(|bar| {
                if let Some(bar) = bar.as_mut().filter(|bar| bar.playing != playing) {
                    bar.playing = playing;
                    bar.show();
                }
            })
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn draws_glyphs_with_soft_edges() {
        let play = picture(Glyph::Play, 16, 0xff);
        assert_eq!(play.len(), 16 * 16 * 4);
        let solid = |pixels: &[u8], column: usize, row: usize| pixels[(row * 16 + column) * 4 + 3];
        assert_eq!(solid(&play, 0, 0), 0);
        assert_eq!(solid(&play, 7, 8), 255);
        assert!(play.chunks(4).any(|pixel| pixel[3] > 0 && pixel[3] < 255));
        // Previous is next, seen in a mirror.
        let (next, previous) = (picture(Glyph::Next, 16, 0xff), picture(Glyph::Previous, 16, 0xff));
        for row in 0..16 {
            for column in 0..16 {
                assert_eq!(solid(&next, column, row), solid(&previous, 15 - column, row));
            }
        }
    }
}
