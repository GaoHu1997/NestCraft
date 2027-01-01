//! Native first-paint cover for the window created before WebView2 can display the HTML startup screen.
//! The interface is an opaque, separate top-level window; it never owns or changes application data.

#[cfg(not(windows))]
mod imp {
    pub(crate) fn start() -> bool {
        false
    }
    pub(crate) fn finish() {}
}

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use std::io::Cursor;
    use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
    use std::sync::{mpsc, OnceLock};
    use std::time::{Duration, Instant};

    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;
    use windows_sys::Win32::Graphics::Gdi::{
        AlphaBlend, BeginPaint, BitBlt, CreateCompatibleBitmap, CreateCompatibleDC,
        CreateDIBSection, CreateFontW, CreatePen, CreateSolidBrush, DeleteDC, DeleteObject,
        DrawTextW, Ellipse, EndPaint, FillRect, IntersectClipRect, InvalidateRect, RestoreDC,
        SaveDC, SelectObject, SetBkMode, SetTextColor, UpdateWindow, AC_SRC_ALPHA, AC_SRC_OVER,
        BITMAPINFO, BITMAPINFOHEADER, BI_RGB, BLENDFUNCTION, CLEARTYPE_QUALITY, DEFAULT_CHARSET,
        DIB_RGB_COLORS, DT_CENTER, DT_NOPREFIX, DT_SINGLELINE, DT_VCENTER, FW_NORMAL, PAINTSTRUCT,
        PS_SOLID, SRCCOPY, TRANSPARENT,
    };
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::HiDpi::{
        GetDpiForSystem, SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetClientRect,
        GetMessageW, GetSystemMetrics, KillTimer, LoadCursorW, PostMessageW, PostQuitMessage,
        RegisterClassExW, SetTimer, ShowWindow, SystemParametersInfoW, TranslateMessage, IDC_ARROW,
        SM_CXSCREEN, SM_CYSCREEN, SPI_GETCLIENTAREAANIMATION, SPI_GETWORKAREA, SW_SHOWNA, WM_APP,
        WM_CLOSE, WM_DESTROY, WM_PAINT, WM_TIMER, WNDCLASSEXW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
        WS_POPUP,
    };

    static HWND_VALUE: AtomicIsize = AtomicIsize::new(0);
    static ACTIVE: AtomicBool = AtomicBool::new(false);
    const PRESENT: u32 = WM_APP + 0x51;
    const TIMER: usize = 0x51;
    const SETTLE_TIMER: usize = 0x52;
    const BG: u32 = colour(0xf5, 0xf6, 0xf8);
    const MUTED: u32 = colour(0x86, 0x90, 0x9c);
    const LINE: u32 = colour(0xd7, 0xdb, 0xe0);
    const INNER_LINE: u32 = colour(0xcc, 0xe6, 0xe5);
    const ACCENT: u32 = colour(0x0f, 0x9f, 0x8f);
    const CLASS_NAME: &[u16] = &[
        b'N' as u16,
        b'e' as u16,
        b's' as u16,
        b't' as u16,
        b'C' as u16,
        b'r' as u16,
        b'a' as u16,
        b'f' as u16,
        b't' as u16,
        b'S' as u16,
        b't' as u16,
        b'a' as u16,
        b'r' as u16,
        b't' as u16,
        b'u' as u16,
        b'p' as u16,
        0,
    ];
    const TITLE: &[u16] = &[
        0x6816,
        0x9020,
        b' ' as u16,
        b'N' as u16,
        b'e' as u16,
        b's' as u16,
        b't' as u16,
        b'C' as u16,
        b'r' as u16,
        b'a' as u16,
        b'f' as u16,
        b't' as u16,
        0,
    ];
    const FONT: &[u16] = &[
        b'M' as u16,
        b'i' as u16,
        b'c' as u16,
        b'r' as u16,
        b'o' as u16,
        b's' as u16,
        b'o' as u16,
        b'f' as u16,
        b't' as u16,
        b' ' as u16,
        b'Y' as u16,
        b'a' as u16,
        b'H' as u16,
        b'e' as u16,
        b'i' as u16,
        b' ' as u16,
        b'U' as u16,
        b'I' as u16,
        0,
    ];
    const FALLBACK_FONT: &[u16] = &[
        b'S' as u16,
        b'e' as u16,
        b'g' as u16,
        b'o' as u16,
        b'e' as u16,
        b' ' as u16,
        b'U' as u16,
        b'I' as u16,
        0,
    ];
    const MESSAGE: &[u16] = &[0x6b63, 0x5728, 0x51c6, 0x5907, 0x5de5, 0x4f5c, 0x53f0, 0];

    static STARTED: OnceLock<Instant> = OnceLock::new();
    static MOTION: OnceLock<bool> = OnceLock::new();
    static FINISHED: AtomicBool = AtomicBool::new(false);
    static LOGO: OnceLock<Option<Logo>> = OnceLock::new();
    static LOGO_RASTER: OnceLock<(usize, Vec<u8>)> = OnceLock::new();
    const LOGO_PNG: &[u8] = include_bytes!("../../public/brand/logo-sail.png");

    struct Logo {
        pixels: Vec<u8>,
        width: u32,
        height: u32,
    }

    fn logo() -> Option<&'static Logo> {
        LOGO.get_or_init(|| decode_logo().ok()).as_ref()
    }

    fn decode_logo() -> Result<Logo, ()> {
        let decoder = png::Decoder::new(Cursor::new(LOGO_PNG));
        let mut reader = decoder.read_info().map_err(|_| ())?;
        let mut pixels = vec![0; reader.output_buffer_size().ok_or(())?];
        let frame = reader.next_frame(&mut pixels).map_err(|_| ())?;
        if frame.color_type != png::ColorType::Rgba
            || pixels.len() < frame.width as usize * frame.height as usize * 4
        {
            return Err(());
        }
        Ok(Logo {
            pixels,
            width: frame.width,
            height: frame.height,
        })
    }

    const LOGO_TAPS: f32 = 3.0;

    fn lanczos3(x: f32) -> f32 {
        let distance = x.abs();
        if distance < 1e-6 {
            return 1.0;
        }
        if distance >= LOGO_TAPS {
            return 0.0;
        }
        let px = std::f32::consts::PI * x;
        let px3 = px / LOGO_TAPS;
        (px.sin() / px) * (px3.sin() / px3)
    }

    /// Premultiplied, separable Lanczos3 downsampling. Every source contributor is evaluated once per DPI.
    fn resample_logo(logo: &Logo, side: usize) -> Vec<u8> {
        let (sw, sh) = (logo.width as usize, logo.height as usize);
        if side == 0 || sw == 0 || sh == 0 || logo.pixels.len() < sw * sh * 4 {
            return Vec::new();
        }
        let scale_x = sw as f32 / side as f32;
        let mut horizontal = vec![0.0f32; side * sh * 4];
        for dx in 0..side {
            let center = (dx as f32 + 0.5) * scale_x - 0.5;
            let radius = LOGO_TAPS * scale_x;
            let start = (center - radius).floor().max(0.0) as usize;
            let end = (center + radius).ceil().min((sw - 1) as f32) as usize;
            if start > end || end >= sw {
                continue;
            }
            let weights: Vec<f32> = (start..=end)
                .map(|ix| lanczos3((ix as f32 - center) / scale_x))
                .collect();
            let total: f32 = weights.iter().sum();
            if total.abs() < 1e-8 {
                continue;
            }
            for iy in 0..sh {
                let mut acc = [0.0f32; 4];
                for (offset, weight) in weights.iter().enumerate() {
                    let index = (iy * sw + start + offset) * 4;
                    let alpha = logo.pixels[index + 3] as f32 / 255.0;
                    acc[0] += logo.pixels[index] as f32 * alpha * weight;
                    acc[1] += logo.pixels[index + 1] as f32 * alpha * weight;
                    acc[2] += logo.pixels[index + 2] as f32 * alpha * weight;
                    acc[3] += logo.pixels[index + 3] as f32 * weight;
                }
                let destination = (iy * side + dx) * 4;
                for channel in 0..4 {
                    horizontal[destination + channel] = acc[channel] / total;
                }
            }
        }

        let scale_y = sh as f32 / side as f32;
        let mut bgra = vec![0u8; side * side * 4];
        for dy in 0..side {
            let center = (dy as f32 + 0.5) * scale_y - 0.5;
            let radius = LOGO_TAPS * scale_y;
            let start = (center - radius).floor().max(0.0) as usize;
            let end = (center + radius).ceil().min((sh - 1) as f32) as usize;
            if start > end || end >= sh {
                continue;
            }
            let weights: Vec<f32> = (start..=end)
                .map(|iy| lanczos3((iy as f32 - center) / scale_y))
                .collect();
            let total: f32 = weights.iter().sum();
            if total.abs() < 1e-8 {
                continue;
            }
            for dx in 0..side {
                let mut acc = [0.0f32; 4];
                for (offset, weight) in weights.iter().enumerate() {
                    let index = ((start + offset) * side + dx) * 4;
                    for channel in 0..4 {
                        acc[channel] += horizontal[index + channel] * weight;
                    }
                }
                let alpha = (acc[3] / total).clamp(0.0, 255.0);
                let destination = (dy * side + dx) * 4;
                // AlphaBlend requires premultiplied BGRA; ringing cannot make RGB exceed alpha.
                for (channel, output) in bgra[destination..destination + 3].iter_mut().enumerate() {
                    let source_channel = 2 - channel;
                    *output = (acc[source_channel] / total).clamp(0.0, alpha).round() as u8;
                }
                bgra[destination + 3] = alpha.round() as u8;
            }
        }
        bgra
    }

    const fn colour(r: u8, g: u8, b: u8) -> u32 {
        (r as u32) | ((g as u32) << 8) | ((b as u32) << 16)
    }

    pub(crate) fn start() -> bool {
        if ACTIVE.load(Ordering::Acquire) {
            return true;
        }
        // Match the physical scale of the Tauri window at display scaling (e.g. 125%/150%) before sizing the cover.
        unsafe {
            SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        }
        let (ready, created) = mpsc::sync_channel(1);
        if std::thread::Builder::new()
            .name("nestcraft-startup-splash".into())
            .spawn(move || run_native(ready))
            .is_err()
        {
            return false;
        }
        created
            .recv_timeout(Duration::from_millis(1200))
            .unwrap_or(false)
    }

    /// Called only by the main webview once its static startup layer has painted.
    pub(crate) fn finish() {
        if FINISHED.swap(true, Ordering::AcqRel) {
            return;
        }
        let hwnd = HWND_VALUE.load(Ordering::Acquire);
        if hwnd != 0 {
            // PostMessage is safe from the Tauri thread; the splash thread owns all window/GDI objects.
            unsafe {
                PostMessageW(hwnd as HWND, PRESENT, 0, 0);
            }
        }
    }

    fn run_native(ready: mpsc::SyncSender<bool>) {
        STARTED.get_or_init(Instant::now);
        let hwnd = unsafe { create_window() };
        if hwnd.is_null() {
            let _ = ready.send(false);
            return;
        }
        HWND_VALUE.store(hwnd as isize, Ordering::Release);
        ACTIVE.store(true, Ordering::Release);
        let _ = ready.send(true);
        unsafe {
            run_message_loop(hwnd);
        }
        ACTIVE.store(false, Ordering::Release);
        HWND_VALUE.store(0, Ordering::Release);
    }

    unsafe fn create_window() -> HWND {
        let module = GetModuleHandleW(std::ptr::null());
        let class = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            style: 0,
            lpfnWndProc: Some(window_proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: module,
            hIcon: std::ptr::null_mut(),
            hCursor: LoadCursorW(std::ptr::null_mut(), IDC_ARROW),
            hbrBackground: CreateSolidBrush(BG),
            lpszMenuName: std::ptr::null(),
            lpszClassName: CLASS_NAME.as_ptr(),
            hIconSm: std::ptr::null_mut(),
        };
        // The process owns its class atom and exits shortly after this thread; no shared registration.
        if RegisterClassExW(&class) == 0 {
            DeleteObject(class.hbrBackground);
            return std::ptr::null_mut();
        }
        let mut work = RECT::default();
        let has_work = SystemParametersInfoW(
            SPI_GETWORKAREA,
            0,
            (&mut work as *mut RECT).cast::<c_void>(),
            0,
        ) != 0;
        let (left, top, screen_w, screen_h) = if has_work {
            (
                work.left,
                work.top,
                work.right - work.left,
                work.bottom - work.top,
            )
        } else {
            (
                0,
                0,
                GetSystemMetrics(SM_CXSCREEN),
                GetSystemMetrics(SM_CYSCREEN),
            )
        };
        let dpi = GetDpiForSystem().max(96);
        let scale = |value: i32| -> i32 { ((value as i64 * dpi as i64 + 48) / 96) as i32 };
        let width = scale(1440).min(screen_w);
        let height = scale(900).min(screen_h);
        let x = left + (screen_w - width) / 2;
        let y = top + (screen_h - height) / 2;
        let motion = client_animation_enabled().unwrap_or(true);
        MOTION.get_or_init(|| motion);
        let hwnd = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            CLASS_NAME.as_ptr(),
            TITLE.as_ptr(),
            WS_POPUP,
            x,
            y,
            width,
            height,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            module,
            std::ptr::null(),
        );
        if !hwnd.is_null() {
            // Windows 11 rounded corners; older systems are allowed to reject the attribute.
            let preference: u32 = 2;
            let _ = DwmSetWindowAttribute(
                hwnd,
                33,
                (&preference as *const u32).cast::<c_void>(),
                std::mem::size_of::<u32>() as u32,
            );
            // Paint into the backing store before the first visible frame; never expose a blank HWND.
            InvalidateRect(hwnd, std::ptr::null(), 0);
            UpdateWindow(hwnd);
            let _ = ShowWindow(hwnd, SW_SHOWNA);
            if motion {
                SetTimer(hwnd, TIMER, 33, None);
            }
        }
        hwnd
    }

    // Separate function keeps the SPI out-pointer scoped for the lifetime of the API call.
    unsafe fn client_animation_enabled() -> Option<bool> {
        let mut enabled: i32 = 1;
        (SystemParametersInfoW(
            SPI_GETCLIENTAREAANIMATION,
            0,
            (&mut enabled as *mut i32).cast::<c_void>(),
            0,
        ) != 0)
            .then_some(enabled != 0)
    }

    unsafe fn run_message_loop(hwnd: HWND) {
        let mut message = std::mem::zeroed();
        while GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) > 0 {
            TranslateMessage(&message);
            DispatchMessageW(&message);
        }
        DestroyWindow(hwnd);
    }

    unsafe extern "system" fn window_proc(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match message {
            PRESENT => {
                // Keep the native frame alive briefly while WebView's already-painted surface is composed.
                // This does not hold up setup, React, focus or input behind it.
                KillTimer(hwnd, TIMER);
                SetTimer(hwnd, SETTLE_TIMER, 120, None);
                0
            }
            WM_CLOSE => 0,
            WM_TIMER if wparam == TIMER => {
                InvalidateRect(hwnd, std::ptr::null(), 0);
                0
            }
            WM_TIMER if wparam == SETTLE_TIMER => {
                KillTimer(hwnd, SETTLE_TIMER);
                DestroyWindow(hwnd);
                0
            }
            WM_PAINT => {
                paint(hwnd);
                0
            }
            WM_DESTROY => {
                KillTimer(hwnd, TIMER);
                KillTimer(hwnd, SETTLE_TIMER);
                PostQuitMessage(0);
                0
            }
            _ => DefWindowProcW(hwnd, message, wparam, lparam),
        }
    }

    unsafe fn paint(hwnd: HWND) {
        let mut paint = PAINTSTRUCT::default();
        let target = BeginPaint(hwnd, &mut paint);
        let mut client = RECT::default();
        if target.is_null() || GetClientRect(hwnd, &mut client) == 0 {
            if !target.is_null() {
                EndPaint(hwnd, &paint);
            }
            return;
        }
        let width = (client.right - client.left).max(1);
        let height = (client.bottom - client.top).max(1);
        let memory = CreateCompatibleDC(target);
        let bitmap = CreateCompatibleBitmap(target, width, height);
        if memory.is_null() || bitmap.is_null() {
            if !memory.is_null() {
                DeleteDC(memory);
            }
            if !bitmap.is_null() {
                DeleteObject(bitmap);
            }
            EndPaint(hwnd, &paint);
            return;
        }
        let old_bitmap = SelectObject(memory, bitmap);
        draw_screen(memory, width, height);
        BitBlt(target, 0, 0, width, height, memory, 0, 0, SRCCOPY);
        SelectObject(memory, old_bitmap);
        DeleteObject(bitmap);
        DeleteDC(memory);
        EndPaint(hwnd, &paint);
    }

    unsafe fn draw_screen(dc: windows_sys::Win32::Graphics::Gdi::HDC, width: i32, height: i32) {
        let fill = CreateSolidBrush(BG);
        FillRect(
            dc,
            &RECT {
                left: 0,
                top: 0,
                right: width,
                bottom: height,
            },
            fill,
        );
        DeleteObject(fill);

        let dpi = GetDpiForSystem().max(96) as f64 / 96.0;
        let px = |value: f64| -> i32 { (value * dpi).round() as i32 };
        let total = px(136.0);
        let centre_x = width / 2;
        let top = (height - total) / 2;

        // 76px double ring with the platform sailboat; no duplicated brand-name lines.
        let outer = px(76.0);
        let emblem_rect = RECT {
            left: centre_x - outer / 2,
            top,
            right: centre_x - outer / 2 + outer + 1,
            bottom: top + outer + 1,
        };
        draw_ellipse(dc, &emblem_rect, LINE, 1, BG);
        let inner_inset = px(4.0);
        let inner_rect = RECT {
            left: emblem_rect.left + inner_inset,
            top: emblem_rect.top + inner_inset,
            right: emblem_rect.right - inner_inset,
            bottom: emblem_rect.bottom - inner_inset,
        };
        draw_ellipse(dc, &inner_rect, INNER_LINE, 1, BG);

        let elapsed = STARTED.get_or_init(Instant::now).elapsed().as_secs_f64();
        let motion = MOTION.get().copied().unwrap_or(true);
        let phase = if motion {
            elapsed * std::f64::consts::TAU / 1.6
        } else {
            0.0
        };
        let radius = px(38.0) as f64;
        let dot = px(3.0).max(2);
        let dot_x = centre_x as f64 + radius * (phase - std::f64::consts::FRAC_PI_2).cos();
        let dot_y = emblem_rect.top as f64
            + radius
            + 0.5
            + radius * (phase - std::f64::consts::FRAC_PI_2).sin();
        let dot_rect = RECT {
            left: (dot_x - dot as f64 / 2.0).round() as i32,
            top: (dot_y - dot as f64 / 2.0).round() as i32,
            right: (dot_x + dot as f64 / 2.0).round() as i32 + 1,
            bottom: (dot_y + dot as f64 / 2.0).round() as i32 + 1,
        };
        draw_ellipse(dc, &dot_rect, ACCENT, 1, ACCENT);
        let logo_side = px(54.0);
        draw_logo(
            dc,
            centre_x - logo_side / 2,
            emblem_rect.top + (outer - logo_side) / 2,
            logo_side,
        );

        draw_centered_text(
            dc,
            MESSAGE,
            centre_x,
            top + px(100.0),
            px(320.0),
            px(21.0),
            px(13.0),
            FW_NORMAL,
            MUTED,
        );

        // Indeterminate sweep: clipped to the track, with no numeric progress or invented phase.
        let track_w = px(128.0);
        let track_h = px(2.0).max(2);
        let track_x = centre_x - track_w / 2;
        let track_y = top + px(134.0);
        let line = CreateSolidBrush(LINE);
        FillRect(
            dc,
            &RECT {
                left: track_x,
                top: track_y,
                right: track_x + track_w,
                bottom: track_y + track_h,
            },
            line,
        );
        DeleteObject(line);
        let cycle = if motion { (elapsed % 1.45) / 1.45 } else { 0.0 };
        let eased = cycle * cycle * (3.0 - 2.0 * cycle);
        let cursor = if motion { -54.0 + 183.0 * eased } else { 37.0 };
        let segment_x = track_x + px(cursor);
        let segment_w = px(54.0);
        let saved = SaveDC(dc);
        if saved != 0 {
            IntersectClipRect(dc, track_x, track_y, track_x + track_w, track_y + track_h);
            let accent = CreateSolidBrush(ACCENT);
            FillRect(
                dc,
                &RECT {
                    left: segment_x,
                    top: track_y,
                    right: segment_x + segment_w,
                    bottom: track_y + track_h,
                },
                accent,
            );
            DeleteObject(accent);
            RestoreDC(dc, saved);
        }
    }

    unsafe fn draw_logo(
        dc: windows_sys::Win32::Graphics::Gdi::HDC,
        left: i32,
        top: i32,
        side: i32,
    ) {
        if side <= 1 {
            return;
        }
        let side_px = side as usize;
        let (cached_side, bgra) = LOGO_RASTER.get_or_init(|| {
            let raster = logo()
                .map(|source| resample_logo(source, side_px))
                .unwrap_or_default();
            (side_px, raster)
        });
        if *cached_side != side_px || bgra.len() != side_px * side_px * 4 {
            return;
        }
        let mut bitmap_info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: side,
                biHeight: -side,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits: *mut c_void = std::ptr::null_mut();
        let bitmap = CreateDIBSection(
            dc,
            &mut bitmap_info,
            DIB_RGB_COLORS,
            &mut bits,
            std::ptr::null_mut(),
            0,
        );
        if bitmap.is_null() || bits.is_null() {
            return;
        }
        std::ptr::copy_nonoverlapping(bgra.as_ptr(), bits.cast::<u8>(), bgra.len());
        let source = CreateCompatibleDC(dc);
        if source.is_null() {
            DeleteObject(bitmap);
            return;
        }
        let old = SelectObject(source, bitmap);
        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            BlendFlags: 0,
            SourceConstantAlpha: 255,
            AlphaFormat: AC_SRC_ALPHA as u8,
        };
        AlphaBlend(dc, left, top, side, side, source, 0, 0, side, side, blend);
        SelectObject(source, old);
        DeleteObject(bitmap);
        DeleteDC(source);
    }

    unsafe fn draw_ellipse(
        dc: windows_sys::Win32::Graphics::Gdi::HDC,
        bounds: &RECT,
        stroke: u32,
        stroke_width: i32,
        fill: u32,
    ) {
        let pen = CreatePen(PS_SOLID, stroke_width, stroke);
        let brush = CreateSolidBrush(fill);
        let old_pen = SelectObject(dc, pen);
        let old_brush = SelectObject(dc, brush);
        Ellipse(dc, bounds.left, bounds.top, bounds.right, bounds.bottom);
        SelectObject(dc, old_pen);
        SelectObject(dc, old_brush);
        DeleteObject(pen);
        DeleteObject(brush);
    }

    #[allow(clippy::too_many_arguments)]
    unsafe fn draw_centered_text(
        dc: windows_sys::Win32::Graphics::Gdi::HDC,
        text: &[u16],
        centre_x: i32,
        top: i32,
        width: i32,
        height: i32,
        size: i32,
        weight: u32,
        color: u32,
    ) {
        let mut font = CreateFontW(
            -size.max(1),
            0,
            0,
            0,
            weight as i32,
            0,
            0,
            0,
            DEFAULT_CHARSET as u32,
            0,
            0,
            CLEARTYPE_QUALITY as u32,
            0,
            FONT.as_ptr(),
        );
        if font.is_null() {
            font = CreateFontW(
                -size.max(1),
                0,
                0,
                0,
                weight as i32,
                0,
                0,
                0,
                DEFAULT_CHARSET as u32,
                0,
                0,
                CLEARTYPE_QUALITY as u32,
                0,
                FALLBACK_FONT.as_ptr(),
            );
        }
        if font.is_null() {
            return;
        }
        let old_font = SelectObject(dc, font);
        SetBkMode(dc, TRANSPARENT as i32);
        SetTextColor(dc, color);
        let mut bounds = RECT {
            left: centre_x - width / 2,
            top,
            right: centre_x + width / 2,
            bottom: top + height + 1,
        };
        DrawTextW(
            dc,
            text.as_ptr(),
            -1,
            &mut bounds,
            DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX,
        );
        SelectObject(dc, old_font);
        DeleteObject(font);
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetForegroundWindow, GetWindow, GetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE,
            GW_HWNDPREV, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
            WS_EX_TOPMOST,
        };

        struct TestWindow(HWND);

        impl Drop for TestWindow {
            fn drop(&mut self) {
                unsafe {
                    DestroyWindow(self.0);
                }
            }
        }

        fn is_above(upper: HWND, lower: HWND) -> bool {
            let mut current = unsafe { GetWindow(lower, GW_HWNDPREV) };
            while !current.is_null() {
                if current == upper {
                    return true;
                }
                current = unsafe { GetWindow(current, GW_HWNDPREV) };
            }
            false
        }

        #[test]
        fn startup_cover_is_not_topmost_and_other_windows_can_cover_it() {
            unsafe {
                let foreground = GetForegroundWindow();
                let splash = TestWindow(create_window());
                assert!(!splash.0.is_null());
                assert_eq!(
                    GetWindowLongPtrW(splash.0, GWL_EXSTYLE) & WS_EX_TOPMOST as isize,
                    0
                );
                let make_window = || {
                    let window = TestWindow(CreateWindowExW(
                        WS_EX_TOOLWINDOW,
                        CLASS_NAME.as_ptr(),
                        TITLE.as_ptr(),
                        WS_POPUP,
                        20,
                        20,
                        80,
                        60,
                        std::ptr::null_mut(),
                        std::ptr::null_mut(),
                        GetModuleHandleW(std::ptr::null()),
                        std::ptr::null(),
                    ));
                    assert!(!window.0.is_null());
                    window
                };
                let other = make_window();
                assert_ne!(
                    SetWindowPos(
                        other.0,
                        HWND_TOP,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW
                    ),
                    0
                );
                assert!(is_above(other.0, splash.0));
                assert_eq!(GetForegroundWindow(), foreground);
                drop(splash);
                assert_eq!(GetForegroundWindow(), foreground);
            }
        }

        #[test]
        fn startup_text_and_palette_are_local_and_stable() {
            assert_eq!(super::FONT.last(), Some(&0));
            assert_eq!(super::MESSAGE.last(), Some(&0));
            assert_eq!(super::BG, 0x00f8f6f5);
            assert_eq!(super::ACCENT, 0x008f9f0f);
        }
    }
}

pub(crate) use imp::{finish, start};
