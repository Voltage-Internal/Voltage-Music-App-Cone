//! Avatar and banner uploads.
//!
//! The file type comes from the bytes themselves, never from the client's Content-Type or file
//! name, and files are stored under random names, so an upload can't overwrite anything or be
//! served as something other than an image.

use std::path::{Path, PathBuf};

use rand::rngs::OsRng;
use rand::RngCore;

use crate::error::ApiErr;

pub fn sniff(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    match bytes {
        [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, ..] => Some(("png", "image/png")),
        [0xFF, 0xD8, 0xFF, ..] => Some(("jpg", "image/jpeg")),
        [b'G', b'I', b'F', b'8', ..] => Some(("gif", "image/gif")),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some(("webp", "image/webp")),
        _ => None,
    }
}

/// Names look like `<32 hex chars>.<ext>`; anything else is not one of ours.
pub fn valid_name(name: &str) -> bool {
    let Some((stem, ext)) = name.split_once('.') else { return false };
    stem.len() == 32
        && stem.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        && matches!(ext, "png" | "jpg" | "gif" | "webp")
}

pub fn content_type(name: &str) -> &'static str {
    match name.rsplit('.').next() {
        Some("png") => "image/png",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        _ => "image/jpeg",
    }
}

/// Validates and writes an upload, returning its new file name.
pub async fn store(dir: &Path, bytes: &[u8], max: usize) -> Result<String, ApiErr> {
    if bytes.is_empty() {
        return Err(ApiErr::bad("The image is empty."));
    }
    if bytes.len() > max {
        return Err(ApiErr::bad(format!("Images can be up to {} MB.", max / (1024 * 1024))));
    }
    let (ext, _) = sniff(bytes).ok_or_else(|| ApiErr::bad("Use a PNG, JPEG, GIF or WebP image."))?;
    let mut id = [0u8; 16];
    OsRng.fill_bytes(&mut id);
    let name = format!("{}.{ext}", id.iter().map(|b| format!("{b:02x}")).collect::<String>());
    tokio::fs::write(dir.join(&name), bytes).await?;
    Ok(name)
}

pub async fn remove(dir: &Path, name: &str) {
    if valid_name(name) {
        let _ = tokio::fs::remove_file(dir.join(name)).await;
    }
}

pub fn path(dir: &Path, name: &str) -> Option<PathBuf> {
    valid_name(name).then(|| dir.join(name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sniffs_real_types_only() {
        assert_eq!(sniff(b"\x89PNG\r\n\x1a\nrest").unwrap().0, "png");
        assert_eq!(sniff(b"\xFF\xD8\xFF\xE0").unwrap().0, "jpg");
        assert_eq!(sniff(b"GIF89a").unwrap().0, "gif");
        assert_eq!(sniff(b"RIFF\0\0\0\0WEBPVP8 ").unwrap().0, "webp");
        assert!(sniff(b"<svg onload=alert(1)>").is_none());
        assert!(sniff(b"MZ\x90\0").is_none());
    }

    #[test]
    fn names() {
        assert!(valid_name("0123456789abcdef0123456789abcdef.png"));
        assert!(!valid_name("../../etc/passwd"));
        assert!(!valid_name("0123456789abcdef0123456789abcdef.exe"));
        assert!(!valid_name("0123456789ABCDEF0123456789ABCDEF.png"));
    }
}
