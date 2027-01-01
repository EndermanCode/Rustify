//! Spotify writes the same 128-bit id in two ways: 22 base-62 characters in uris and links, 16 bytes or
//! 32 hex digits ("gid") in its services.

const ALPHABET: &[u8; 62] = b"0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

/// `4uLU6hMCjMI75M1A2tKUQC` as 32 hex digits; none if it is not a valid id.
pub fn to_hex(id: &str) -> Option<String> {
    if id.len() != 22 {
        return None;
    }
    let value = id.bytes().try_fold(0u128, |value, char| {
        let digit = ALPHABET.iter().position(|known| *known == char)?;
        value.checked_mul(62)?.checked_add(digit as u128)
    })?;
    Some(format!("{value:032x}"))
}

fn write(mut value: u128) -> String {
    let mut id = [b'0'; 22];
    for place in id.iter_mut().rev() {
        *place = ALPHABET[(value % 62) as usize];
        value /= 62;
    }
    id.iter().map(|char| char::from(*char)).collect()
}

/// 32 hex digits as the 22-character id; none if they are not valid hex.
pub fn from_hex(hex: &str) -> Option<String> {
    let valid = hex.len() == 32 && hex.bytes().all(|char| char.is_ascii_hexdigit());
    valid.then(|| u128::from_str_radix(hex, 16).ok().map(write)).flatten()
}

/// The 16 bytes of a gid as the 22-character id.
pub fn from_gid(gid: &[u8]) -> Option<String> {
    <[u8; 16]>::try_from(gid).ok().map(|bytes| write(u128::from_be_bytes(bytes)))
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub fn unhex(hex: &str) -> Option<Vec<u8>> {
    if hex.is_empty() || !hex.len().is_multiple_of(2) || !hex.bytes().all(|char| char.is_ascii_hexdigit()) {
        return None;
    }
    (0..hex.len()).step_by(2).map(|at| u8::from_str_radix(&hex[at..at + 2], 16).ok()).collect()
}

/// The id in a uri of this kind, if it can stand in an address as it is. What the UI hands in ends up in
/// addresses that carry the login, so nothing but letters and digits is let through.
pub fn of<'a>(uri: &'a str, kind: &str) -> Option<&'a str> {
    let id = uri.strip_prefix("spotify:")?.strip_prefix(kind)?.strip_prefix(':')?;
    (!id.is_empty() && id.bytes().all(|char| char.is_ascii_alphanumeric())).then_some(id)
}

/// The id of a playlist, also in the older form of its uri that names its owner.
pub fn of_playlist(uri: &str) -> Option<&str> {
    let (_, id) = uri.strip_prefix("spotify:")?.rsplit_once("playlist:")?;
    (!id.is_empty() && id.bytes().all(|char| char.is_ascii_alphanumeric())).then_some(id)
}

pub fn is_track(uri: &str) -> bool {
    of(uri, "track").is_some()
}

/// A piece of text as part of an address.
pub fn encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        match byte {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => out.push(byte.into()),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_between_the_base_62_id_and_the_hex_gid_both_ways() {
        // 62^21 is "1" followed by 21 zeros in base 62.
        let hex = format!("{:032x}", 62u128.pow(21));
        assert_eq!(to_hex("1000000000000000000000").as_deref(), Some(&*hex));
        assert_eq!(from_hex(&hex).as_deref(), Some("1000000000000000000000"));
        for id in ["4uLU6hMCjMI75M1A2tKUQC", "0000000000000000000001", "7GhIk7Il098yCjg4BQjzvb"] {
            let gid = to_hex(id).unwrap();
            assert_eq!(gid.len(), 32);
            assert_eq!(from_hex(&gid).as_deref(), Some(id));
            assert_eq!(from_gid(&unhex(&gid).unwrap()).as_deref(), Some(id));
        }
    }

    #[test]
    fn agrees_with_librespot() {
        let id = "4uLU6hMCjMI75M1A2tKUQC";
        assert_eq!(to_hex(id), librespot_core::SpotifyId::from_base62(id).unwrap().to_base16().ok());
    }

    #[test]
    fn rejects_what_is_not_an_id() {
        assert_eq!(to_hex("short"), None);
        assert_eq!(to_hex("4uLU6hMCjMI75M1A2tKU-C"), None);
        assert_eq!(to_hex("ZZZZZZZZZZZZZZZZZZZZZZ"), None);
        assert_eq!(from_hex("xyz"), None);
        assert_eq!(from_hex("+0000000000000000000000000000001"), None);
        assert_eq!(from_gid(&[1, 2]), None);
        assert_eq!(unhex("abc"), None);
        assert_eq!(unhex("zz"), None);
        assert_eq!(unhex("äb"), None);
    }

    #[test]
    fn takes_only_ids_that_are_safe_in_an_address() {
        assert_eq!(of("spotify:track:abc", "track"), Some("abc"));
        assert_eq!(of("spotify:track:../x", "track"), None);
        assert_eq!(of("spotify:track:", "track"), None);
        assert_eq!(of("spotify:album:abc", "track"), None);
        assert_eq!(of_playlist("spotify:playlist:abc"), Some("abc"));
        assert_eq!(of_playlist("spotify:user:me:playlist:abc"), Some("abc"));
        assert_eq!(of_playlist("spotify:album:abc"), None);
        assert_eq!(encode("a b/ü"), "a%20b%2F%C3%BC");
    }
}
