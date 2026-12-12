//! What the operating system lets the app record, for the onboarding screen.
//!
//! macOS: the microphone status comes from AVFoundation. "Grabación de audio del sistema" has no
//! public API, so its status is read with the private `TCCAccessPreflight` when it loads, and is
//! otherwise confirmed by the live test (a tap without permission delivers silence, not an error).
//! Windows: the microphone privacy switches are read from the registry; loopback needs no
//! permission and is confirmed by the live test.

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Perm {
    Granted,
    Denied,
    /// macOS has not asked yet: "Permitir" shows the system dialog.
    NotDetermined,
    /// Can't be read; the live test tells.
    Unknown,
    /// This system can't record it at all (macOS before 14.2 for the system audio).
    Unsupported,
}

pub const MIC_SETTINGS: &str = if cfg!(target_os = "macos") {
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
} else {
    "ms-settings:privacy-microphone"
};

/// The "Grabación de pantalla y audio del sistema" pane, which lists system-audio-only apps too.
pub const SYSTEM_AUDIO_SETTINGS: &str = "x-apple.systempreferences:com.apple.preference.security?Privacy_AudioCapture";

/// Opens a system settings pane. The URLs are the fixed constants above.
pub fn open_settings(url: &'static str) {
    let result = if cfg!(target_os = "macos") {
        std::process::Command::new("open").arg(url).spawn()
    } else if cfg!(windows) {
        std::process::Command::new("explorer").arg(url).spawn()
    } else {
        return;
    };
    if let Err(e) = result {
        eprintln!("no se pudo abrir la configuración: {e}");
    }
}

pub fn microphone() -> Perm {
    #[cfg(target_os = "macos")]
    return macos::microphone();
    #[cfg(windows)]
    return windows::microphone();
    #[allow(unreachable_code)]
    Perm::Unknown
}

pub fn system_audio() -> Perm {
    #[cfg(target_os = "macos")]
    return macos::system_audio();
    #[allow(unreachable_code)]
    Perm::Unknown
}

/// Shows the microphone dialog (macOS, when not asked yet) and reports whether access was given.
/// `done` runs on an arbitrary thread.
pub fn request_microphone(done: impl FnOnce(bool) + Send + 'static) {
    #[cfg(target_os = "macos")]
    return macos::request_microphone(done);
    #[allow(unreachable_code)]
    done(microphone() == Perm::Granted)
}

/// macOS 14.2 added the process taps that record the system output.
pub fn system_audio_supported() -> bool {
    if !cfg!(target_os = "macos") {
        return cfg!(windows);
    }
    let Ok(out) = std::process::Command::new("sw_vers").arg("-productVersion").output() else { return true };
    let version = String::from_utf8_lossy(&out.stdout);
    let mut parts = version.trim().split('.').map(|p| p.parse::<u32>().unwrap_or(0));
    let (major, minor) = (parts.next().unwrap_or(0), parts.next().unwrap_or(0));
    (major, minor) >= (14, 2)
}

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::{c_char, c_void};
    use std::sync::Mutex;

    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_av_foundation::{AVAuthorizationStatus, AVCaptureDevice, AVMediaTypeAudio};

    use super::Perm;

    pub fn microphone() -> Perm {
        let Some(audio) = (unsafe { AVMediaTypeAudio }) else { return Perm::Unknown };
        match unsafe { AVCaptureDevice::authorizationStatusForMediaType(audio) } {
            AVAuthorizationStatus::Authorized => Perm::Granted,
            AVAuthorizationStatus::NotDetermined => Perm::NotDetermined,
            AVAuthorizationStatus::Denied | AVAuthorizationStatus::Restricted => Perm::Denied,
            _ => Perm::Unknown,
        }
    }

    pub fn request_microphone(done: impl FnOnce(bool) + Send + 'static) {
        let Some(audio) = (unsafe { AVMediaTypeAudio }) else { return done(false) };
        let done = Mutex::new(Some(done));
        let block = RcBlock::new(move |granted: Bool| {
            if let Some(done) = done.lock().ok().and_then(|mut d| d.take()) {
                done(granted.as_bool());
            }
        });
        unsafe { AVCaptureDevice::requestAccessForMediaType_completionHandler(audio, &block) };
    }

    pub fn system_audio() -> Perm {
        if !super::system_audio_supported() {
            return Perm::Unsupported;
        }
        match tcc_preflight(c"kTCCServiceAudioCapture") {
            Some(0) => Perm::Granted,
            Some(1) => Perm::Denied,
            Some(2) => Perm::NotDetermined,
            _ => Perm::Unknown,
        }
    }

    unsafe extern "C" {
        fn dlopen(path: *const c_char, mode: i32) -> *mut c_void;
        fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFStringCreateWithCString(alloc: *const c_void, s: *const c_char, encoding: u32) -> *const c_void;
        fn CFRelease(cf: *const c_void);
    }

    const RTLD_LAZY: i32 = 1;
    const UTF8: u32 = 0x0800_0100;

    /// `TCCAccessPreflight` from the private TCC framework: 0 granted, 1 denied, 2 not asked yet.
    /// Only used to show a status; `None` when the framework or symbol is missing.
    fn tcc_preflight(service: &std::ffi::CStr) -> Option<i32> {
        unsafe {
            let handle = dlopen(c"/System/Library/PrivateFrameworks/TCC.framework/TCC".as_ptr(), RTLD_LAZY);
            if handle.is_null() {
                return None;
            }
            let symbol = dlsym(handle, c"TCCAccessPreflight".as_ptr());
            if symbol.is_null() {
                return None;
            }
            let preflight: extern "C" fn(*const c_void, *const c_void) -> i32 = std::mem::transmute(symbol);
            let name = CFStringCreateWithCString(std::ptr::null(), service.as_ptr(), UTF8);
            if name.is_null() {
                return None;
            }
            let result = preflight(name, std::ptr::null());
            CFRelease(name);
            Some(result)
        }
    }
}

#[cfg(windows)]
mod windows {
    use windows_sys::Win32::System::Registry::{HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW};

    use super::Perm;

    const STORE: &str = r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone";

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(Some(0)).collect()
    }

    /// The "Value" of a consent switch: "Allow" or "Deny".
    fn consent(root: HKEY, subkey: &str) -> Option<String> {
        let (subkey, value) = (wide(subkey), wide("Value"));
        let mut buf = [0u16; 16];
        let mut size = std::mem::size_of_val(&buf) as u32;
        let status = unsafe {
            RegGetValueW(
                root,
                subkey.as_ptr(),
                value.as_ptr(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                buf.as_mut_ptr().cast(),
                &mut size,
            )
        };
        if status != 0 {
            return None;
        }
        let len = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
        Some(String::from_utf16_lossy(&buf[..len]))
    }

    /// Windows has a device-wide switch, a per-user one, and one for desktop (non-Store) apps.
    pub fn microphone() -> Perm {
        let device = consent(HKEY_LOCAL_MACHINE, STORE);
        let user = consent(HKEY_CURRENT_USER, STORE);
        let desktop = consent(HKEY_CURRENT_USER, &format!(r"{STORE}\NonPackaged"));
        let all = [&device, &user, &desktop];
        if all.iter().any(|v| v.as_deref() == Some("Deny")) {
            Perm::Denied
        } else if user.as_deref() == Some("Allow") {
            Perm::Granted
        } else {
            Perm::Unknown
        }
    }
}
