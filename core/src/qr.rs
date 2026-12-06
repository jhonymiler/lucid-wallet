//! QR code matrix for the Receive screen. The page draws it; the core only encodes.

use qrcode::{Color, QrCode};

/// Returns (modules per side, row-major '1'/'0' string; '1' = dark). No quiet zone included.
pub fn matrix(text: &str) -> Result<(usize, String), String> {
    let code = QrCode::new(text.as_bytes()).map_err(|e| e.to_string())?;
    let bits = code.to_colors().iter().map(|c| if *c == Color::Dark { '1' } else { '0' }).collect();
    Ok((code.width(), bits))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn address_fits_a_small_code() {
        let (size, bits) = matrix("0x70997970C51812dc3A010C7d01b50e0d17dc79C8").unwrap();
        assert_eq!(bits.len(), size * size);
        assert!(size <= 37, "{size}"); // version <= 5: readable on a small screen
        assert_eq!(&bits[..7], "1111111"); // finder pattern, top-left corner
    }
}
