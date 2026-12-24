//! The one error-copy table (R11). Every Find similar error the artist sees comes from here;
//! raw error text (network, I/O, ORT, HTTP codes) goes to stderr only.

use super::download::DlError;
use super::encoder::LoadError;

pub const NETWORK: &str = "Couldn't reach the download. Check your connection and try again.";
pub const HTTP: &str = "The download server didn't answer. Try again later.";
pub const CHECKSUM: &str = "The download didn't finish correctly. Try again.";
pub const IO: &str = "Couldn't save the model. Check free disk space.";
pub const CANT_START: &str = "Find similar couldn't start on this computer.";
pub const NO_AVX2: &str = "This computer's processor can't run Find similar.";
/// Plan 6 B1: the pinned ORT dylib is built for macOS 14.
pub const MACOS_14: &str = "Find similar needs macOS 14 or later.";
pub const UNKNOWN: &str = "Find similar ran into a problem. Try again.";
/// The G9 ruling: Horus ships no Microsoft runtime, so on Windows a library that won't load asks
/// for it. The URL is plain text (no scheme), as About's source line.
pub const NO_VCREDIST: &str = "Find similar needs Microsoft's Visual C++ Redistributable. Install the x64 version from Microsoft (aka.ms/vs/17/release/vc_redist.x64.exe), then choose Try again.";

/// An installer always brings onnxruntime; a virus scanner or a cleaner can take it away.
pub const NO_ORT: &str = "A file that Find similar needs is missing from Horus (onnxruntime). Install Horus again, then choose Try again.";

pub fn download(e: &DlError) -> &'static str {
    match e {
        DlError::Network(_) => NETWORK,
        DlError::Http(_) => HTTP,
        DlError::Checksum { .. } => CHECKSUM,
        DlError::Io(_) => IO,
        DlError::Cancelled => UNKNOWN,
    }
}

/// The model files read the same to the artist on every platform. On Windows, every Lib-stage
/// failure names Microsoft's runtime: the loader's error can't tell a missing runtime from a
/// missing onnxruntime.dll, so that file is looked for first (`NoLib`).
pub fn load(e: &LoadError) -> &'static str {
    match e {
        LoadError::NoLib(_) => NO_ORT,
        LoadError::Lib(_) if cfg!(windows) => NO_VCREDIST,
        _ => CANT_START,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_error_has_plain_copy() {
        let dl = [
            (DlError::Network("dns: no such host".into()), NETWORK),
            (DlError::Http(503), HTTP),
            (
                DlError::Checksum {
                    path: "onnx/x.onnx".into(),
                },
                CHECKSUM,
            ),
            (DlError::Io("os error 112".into()), IO),
            (DlError::Cancelled, UNKNOWN),
        ];
        for (e, want) in dl {
            assert_eq!(download(&e), want);
        }
        // G9 ruling: on Windows a library that won't load points to Microsoft's runtime.
        assert_eq!(
            load(&LoadError::Lib("LoadLibraryExW failed".into())),
            if cfg!(windows) {
                NO_VCREDIST
            } else {
                CANT_START
            }
        );
        assert_eq!(
            load(&LoadError::NoLib("ort/onnxruntime.dll".into())),
            NO_ORT
        );
        assert_eq!(load(&LoadError::Model("protobuf parse".into())), CANT_START);
    }

    #[test]
    fn no_vcredist_names_the_x64_package_as_plain_text() {
        assert!(NO_VCREDIST.contains("Visual C++ Redistributable"));
        assert!(NO_VCREDIST.contains("aka.ms/vs/17/release/vc_redist.x64.exe"));
        assert!(!NO_VCREDIST.contains("://")); // plain text, as About's source line
        assert!(NO_VCREDIST.ends_with("then choose Try again.")); // the button's own label
    }
}
