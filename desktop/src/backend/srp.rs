//! Cognito's SRP-6a variant (USER_SRP_AUTH), as in amazon-cognito-identity-js' AuthenticationHelper.

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use hmac::{Hmac, KeyInit, Mac};
use num_bigint::BigUint;
use sha2::{Digest, Sha256};

const N_HEX: &str = concat!(
    "FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD1",
    "29024E088A67CC74020BBEA63B139B22514A08798E3404DD",
    "EF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245",
    "E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED",
    "EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3D",
    "C2007CB8A163BF0598DA48361C55D39A69163FA8FD24CF5F",
    "83655D23DCA3AD961C62F356208552BB9ED529077096966D",
    "670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B",
    "E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9",
    "DE2BCBF6955817183995497CEA956AE515D2261898FA0510",
    "15728E5A8AAAC42DAD33170D04507A33A85521ABDF1CBA64",
    "ECFB850458DBEF0A8AEA71575D060C7DB3970F85A6E1E4C7",
    "ABF5AE8CDB0933D71E8C94E04A25619DCEE3D2261AD2EE6B",
    "F12FFA06D98A0864D87602733EC86A64521F2B18177B200C",
    "BBE117577A615D6C770988C0BAD946E208E24FA074E5AB31",
    "43DB5BFCE0FD108E4B82D120A93AD2CAFFFFFFFFFFFFFFFF",
);
const INFO: &[u8] = b"Caldera Derived Key";

type HmacSha256 = Hmac<Sha256>;

fn n() -> BigUint {
    BigUint::parse_bytes(N_HEX.as_bytes(), 16).expect("valid N")
}

fn g() -> BigUint {
    BigUint::from(2u32)
}

/// Hex with an even length and a leading "00" when the high bit is set (a positive Java BigInteger).
pub fn pad_hex(value: &BigUint) -> String {
    let mut hex = value.to_str_radix(16);
    if hex.len() % 2 == 1 {
        hex.insert(0, '0');
    } else if matches!(hex.as_bytes()[0], b'8'..=b'9' | b'a'..=b'f') {
        hex.insert_str(0, "00");
    }
    hex
}

fn hex_bytes(hex: &str) -> Vec<u8> {
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).expect("hex"))
        .collect()
}

fn padded_bytes(value: &BigUint) -> Vec<u8> {
    hex_bytes(&pad_hex(value))
}

fn hash(parts: &[&[u8]]) -> [u8; 32] {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}

fn hmac(key: &[u8], parts: &[&[u8]]) -> Vec<u8> {
    let mut mac = <HmacSha256 as KeyInit>::new_from_slice(key).expect("hmac key");
    for p in parts {
        mac.update(p);
    }
    mac.finalize().into_bytes().to_vec()
}

pub struct SrpClient {
    a: BigUint,
    pub a_public: BigUint,
}

impl SrpClient {
    pub fn new() -> Self {
        let n = n();
        loop {
            let mut bytes = [0u8; 128];
            rand::fill(&mut bytes);
            let a = BigUint::from_bytes_be(&bytes);
            let a_public = g().modpow(&a, &n);
            if a_public.clone() % &n != BigUint::ZERO {
                return Self { a, a_public };
            }
        }
    }

    pub fn srp_a_hex(&self) -> String {
        self.a_public.to_str_radix(16)
    }

    /// The PASSWORD_VERIFIER challenge responses' signature key (HKDF, 16 bytes).
    pub fn password_key(&self, pool_name: &str, user_id: &str, password: &str, salt_hex: &str, b_hex: &str) -> Result<Vec<u8>, String> {
        let n = n();
        let b = BigUint::parse_bytes(b_hex.as_bytes(), 16).ok_or("SRP_B inválido")?;
        if b.clone() % &n == BigUint::ZERO {
            return Err("SRP_B inválido".into());
        }
        let salt = BigUint::parse_bytes(salt_hex.as_bytes(), 16).ok_or("SALT inválido")?;
        let k = BigUint::from_bytes_be(&hash(&[&padded_bytes(&n), &padded_bytes(&g())]));
        let u = BigUint::from_bytes_be(&hash(&[&padded_bytes(&self.a_public), &padded_bytes(&b)]));
        if u == BigUint::ZERO {
            return Err("SRP u = 0".into());
        }
        let user_hash = hash(&[pool_name.as_bytes(), user_id.as_bytes(), b":", password.as_bytes()]);
        let x = BigUint::from_bytes_be(&hash(&[&padded_bytes(&salt), &user_hash]));
        let gx = (k * g().modpow(&x, &n)) % &n;
        let base = ((&b % &n) + &n - gx) % &n;
        let exp = &self.a + &u * &x;
        let s = base.modpow(&exp, &n);

        let hk = hkdf::Hkdf::<Sha256>::new(Some(&padded_bytes(&u)), &padded_bytes(&s));
        let mut key = vec![0u8; 16];
        hk.expand(INFO, &mut key).map_err(|_| "HKDF")?;
        Ok(key)
    }
}

/// "EEE MMM d HH:mm:ss UTC yyyy" in English, as Cognito expects.
pub fn timestamp(now: chrono::DateTime<chrono::Utc>) -> String {
    now.format("%a %b %-d %H:%M:%S UTC %Y").to_string()
}

pub fn signature(key: &[u8], pool_name: &str, user_id: &str, secret_block_b64: &str, timestamp: &str) -> Result<String, String> {
    let secret = B64.decode(secret_block_b64).map_err(|_| "SECRET_BLOCK inválido")?;
    let mac = hmac(key, &[pool_name.as_bytes(), user_id.as_bytes(), &secret, timestamp.as_bytes()]);
    Ok(B64.encode(mac))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pad_hex_follows_java_biginteger() {
        assert_eq!(pad_hex(&BigUint::from(0x1u32)), "01");
        assert_eq!(pad_hex(&BigUint::from(0x7fu32)), "7f");
        assert_eq!(pad_hex(&BigUint::from(0x80u32)), "0080");
        assert_eq!(pad_hex(&BigUint::from(0xabcu32)), "0abc");
    }

    #[test]
    fn timestamp_has_unpadded_day() {
        let t = chrono::DateTime::parse_from_rfc3339("2024-09-03T08:05:09Z").unwrap().to_utc();
        assert_eq!(timestamp(t), "Tue Sep 3 08:05:09 UTC 2024");
    }

    #[test]
    fn n_is_the_3072_bit_group() {
        assert_eq!(n().bits(), 3072);
    }
}
