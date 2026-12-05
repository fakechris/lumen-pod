//! LLM keys saved from the Admin Panel (INV-2736).
//!
//! A profile names the variable its key comes from. The value of that variable is whatever
//! the environment holds — the way it always was — unless an admin saved one in the panel:
//! that is kept sealed in `llm_key_values` and wins over the environment.
//!
//! Sealing is AES-256-GCM under a key derived from `JWT_SECRET`, so there is nothing new to
//! deploy and a copy of the database alone holds no key. The price: a new `JWT_SECRET`
//! leaves saved keys unreadable, and the panel then asks for them again. The variable's
//! name is bound into the seal, so a sealed value cannot be moved under another name.

use std::collections::HashMap;

use aes_gcm::aead::{Aead, AeadCore, KeyInit, OsRng, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use hkdf::Hkdf;
use lumen_pod_core::store::LlmKeyValue;
use sha2::Sha256;

/// The variable a profile reads its key from unless it names another one.
pub const DEFAULT_KEY_ENV: &str = "LLM_API_KEY";

/// Labels that keep the sealing key distinct from the JWT signing key.
const HKDF_SALT: &[u8] = b"lumen-pod/llm-key-values/v1";
const HKDF_INFO: &[u8] = b"sealing";
/// Marks the format, so another one can be told apart later.
const SEALED_VERSION: &str = "v1:";

/// The key values are sealed and opened under. Derived from `JWT_SECRET`.
pub struct SealingKey([u8; 32]);

impl SealingKey {
    pub fn derive(jwt_secret: &str) -> Self {
        let hkdf = Hkdf::<Sha256>::new(Some(HKDF_SALT), jwt_secret.as_bytes());
        let mut key = [0u8; 32];
        hkdf.expand(HKDF_INFO, &mut key).expect("32 bytes is a valid HKDF-SHA256 output");
        SealingKey(key)
    }
}

/// Whether a profile may read its key from this variable: `LLM_API_KEY` itself, or one
/// named after it. Anything else — `JWT_SECRET`, `GOOGLE_CLIENT_SECRET` — is refused, so
/// that a profile can never send another secret to an endpoint, and no other secret can be
/// replaced from the Admin Panel.
pub fn is_allowed_key_env(name: &str) -> bool {
    name == DEFAULT_KEY_ENV
        || name.strip_prefix("LLM_API_KEY_").is_some_and(|suffix| {
            !suffix.is_empty() && suffix.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        })
}

/// The variable a profile reads: the one it names, or `LLM_API_KEY` when it names none.
pub fn normalized_key_env(key_env: &str) -> String {
    if key_env.trim().is_empty() {
        DEFAULT_KEY_ENV.into()
    } else {
        key_env.trim().to_string()
    }
}

/// Seals `value` for the variable `name`: `v1:` then hex(nonce ‖ ciphertext ‖ tag).
pub fn seal(name: &str, value: &str, key: &SealingKey) -> String {
    let cipher = Aes256Gcm::new_from_slice(&key.0).expect("a 32-byte key seals with AES-256-GCM");
    let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
    let sealed = cipher
        .encrypt(&nonce, Payload { msg: value.as_bytes(), aad: name.as_bytes() })
        .expect("encrypting in memory does not fail");
    let mut bytes = nonce.to_vec();
    bytes.extend(sealed);
    format!("{SEALED_VERSION}{}", hex(&bytes))
}

/// Opens what [`seal`] sealed for `name`. `None` when it was sealed under another
/// `JWT_SECRET` or for another variable, or is not a sealed value at all.
pub fn open(name: &str, sealed: &str, key: &SealingKey) -> Option<String> {
    let hex = sealed.strip_prefix(SEALED_VERSION)?;
    let bytes = unhex(hex)?;
    if bytes.len() <= 12 {
        return None;
    }
    let (nonce, ciphertext) = bytes.split_at(12);
    let cipher = Aes256Gcm::new_from_slice(&key.0).expect("a 32-byte key opens with AES-256-GCM");
    let opened = cipher
        .decrypt(Nonce::from_slice(nonce), Payload { msg: ciphertext, aad: name.as_bytes() })
        .ok()?;
    String::from_utf8(opened).ok()
}

/// What the panel shows of a saved key: the last four characters, and nothing for a key
/// too short to leave anything unsaid.
pub fn key_hint(value: &str) -> String {
    let chars: Vec<char> = value.chars().collect();
    if chars.len() < 8 {
        String::new()
    } else {
        format!("····{}", chars[chars.len() - 4..].iter().collect::<String>())
    }
}

/// A key value as it is on record.
#[derive(Clone, PartialEq)]
pub struct SavedKey {
    /// The last four characters, as saved beside the seal.
    pub hint: String,
    /// The opened value; `None` when it cannot be opened.
    pub value: Option<String>,
}

impl std::fmt::Debug for SavedKey {
    /// Spelled out by hand: a derived one would put the key into any log that prints it.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SavedKey")
            .field("hint", &self.hint)
            .field("value", &self.value.as_ref().map(|_| "***"))
            .finish()
    }
}

/// Where a profile's key comes from.
#[derive(Clone, PartialEq)]
pub enum ProfileKey {
    /// Saved in the Admin Panel.
    Saved(String),
    /// Read from the environment variable the profile names.
    Env(String),
    /// A value is saved for the variable but cannot be opened: `JWT_SECRET` changed since.
    Unreadable,
    /// Nothing to send: unset everywhere, or not a variable a profile may name.
    Missing,
}

impl std::fmt::Debug for ProfileKey {
    /// Spelled out by hand: a derived one would put the key into any log that prints it.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            ProfileKey::Saved(_) => "Saved(***)",
            ProfileKey::Env(_) => "Env(***)",
            ProfileKey::Unreadable => "Unreadable",
            ProfileKey::Missing => "Missing",
        })
    }
}

impl ProfileKey {
    /// The key to send, when there is one.
    pub fn value(&self) -> Option<&str> {
        match self {
            ProfileKey::Saved(key) | ProfileKey::Env(key) => Some(key),
            ProfileKey::Unreadable | ProfileKey::Missing => None,
        }
    }

    /// `"saved"`, `"env"` or `"none"`, as the panel lists it.
    pub fn source(&self) -> &'static str {
        match self {
            ProfileKey::Saved(_) => "saved",
            ProfileKey::Env(_) => "env",
            ProfileKey::Unreadable | ProfileKey::Missing => "none",
        }
    }
}

/// Where the environment is read from: the process's own variables on the server, a
/// literal one in tests. Shared between requests, so `Send` and `Sync`.
pub type EnvLookup<'a> = &'a (dyn Fn(&str) -> Option<String> + Send + Sync + 'a);

/// Every key a profile may use, by variable name. Saved values first, the environment
/// after; tests build one by hand, the server loads it from the store.
pub struct KeySources<'a> {
    saved: HashMap<String, SavedKey>,
    env: EnvLookup<'a>,
}

impl<'a> KeySources<'a> {
    /// Nothing saved: the environment alone, as before there was a panel.
    pub fn new(env: EnvLookup<'a>) -> Self {
        KeySources { saved: HashMap::new(), env }
    }

    /// Puts what is saved for `name` on record.
    pub fn with_saved(mut self, name: &str, saved: SavedKey) -> Self {
        self.saved.insert(name.to_string(), saved);
        self
    }

    /// Opens every sealed value on record. One that cannot be opened is kept as
    /// [`SavedKey::value`] `None` rather than dropped, so the panel can say so.
    pub fn open_all(
        rows: impl IntoIterator<Item = LlmKeyValue>,
        env: EnvLookup<'a>,
        key: &SealingKey,
    ) -> Self {
        let mut sources = KeySources::new(env);
        for row in rows {
            let value = open(&row.name, &row.sealed, key);
            sources.saved.insert(row.name, SavedKey { hint: row.last_four, value });
        }
        sources
    }

    /// The key a profile reading `key_env` sends, and where it came from.
    pub fn get(&self, key_env: &str) -> ProfileKey {
        if !is_allowed_key_env(key_env) {
            return ProfileKey::Missing;
        }
        if let Some(saved) = self.saved.get(key_env) {
            return match &saved.value {
                Some(value) => ProfileKey::Saved(value.clone()),
                None => ProfileKey::Unreadable,
            };
        }
        match (self.env)(key_env).map(|k| k.trim().to_string()).filter(|k| !k.is_empty()) {
            Some(value) => ProfileKey::Env(value),
            None => ProfileKey::Missing,
        }
    }

    /// `····abcd` when a value is saved for `key_env`, opened or not.
    pub fn saved_hint(&self, key_env: &str) -> Option<String> {
        self.saved.get(key_env).map(|saved| saved.hint.clone()).filter(|hint| !hint.is_empty())
    }
}

impl std::fmt::Debug for KeySources<'_> {
    /// Spelled out by hand: a derived one would put every key into any log that prints it.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("KeySources").field("saved", &self.saved.keys().collect::<Vec<_>>()).finish()
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    let bytes = text.as_bytes();
    let pairs = bytes.chunks_exact(2);
    // An odd length leaves a remainder of one byte.
    if !pairs.remainder().is_empty() || !bytes.iter().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    pairs.map(|pair| u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env_of(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let vars: HashMap<String, String> =
            pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        move |name| vars.get(name).cloned()
    }

    #[test]
    fn sealed_values_open_again_for_the_same_name_and_secret() {
        let key = SealingKey::derive("secret-one");
        let sealed = seal("LLM_API_KEY_OPENCODE", "sk-opencode-1234567890", &key);
        assert!(sealed.starts_with("v1:"), "{sealed}");
        assert_eq!(open("LLM_API_KEY_OPENCODE", &sealed, &key).as_deref(), Some("sk-opencode-1234567890"));
        // A key with characters outside ASCII seals the same way.
        let sealed = seal("LLM_API_KEY", "密钥-值-123456", &key);
        assert_eq!(open("LLM_API_KEY", &sealed, &key).as_deref(), Some("密钥-值-123456"));
    }

    #[test]
    fn sealed_values_hold_no_plaintext_and_no_two_are_alike() {
        let key = SealingKey::derive("secret-one");
        let first = seal("LLM_API_KEY", "sk-live-abcdefghijklmnop", &key);
        let second = seal("LLM_API_KEY", "sk-live-abcdefghijklmnop", &key);
        assert_ne!(first, second, "a fresh nonce every time");
        assert!(!first.contains("sk-live"), "{first}");
        assert!(!unhex(&first[3..]).unwrap().windows(4).any(|w| w == b"sk-l"));
    }

    #[test]
    fn another_secret_or_another_name_cannot_open_it() {
        let sealed = seal("LLM_API_KEY_OPENCODE", "sk-opencode-1234567890", &SealingKey::derive("secret-one"));
        // A new JWT_SECRET leaves what was saved unreadable.
        assert_eq!(open("LLM_API_KEY_OPENCODE", &sealed, &SealingKey::derive("secret-two")), None);
        // Nor can a sealed value be moved under another variable.
        assert_eq!(open("LLM_API_KEY", &sealed, &SealingKey::derive("secret-one")), None);
        // Nor is just anything a sealed value.
        for not_sealed in ["", "v1:", "sk-plain", "v1:zz", "v1:0f"] {
            assert_eq!(open("LLM_API_KEY", not_sealed, &SealingKey::derive("secret-one")), None, "{not_sealed}");
        }
    }

    #[test]
    fn the_derived_key_is_not_the_signing_key_and_follows_the_secret() {
        assert_eq!(SealingKey::derive("s").0, SealingKey::derive("s").0);
        assert_ne!(SealingKey::derive("s").0, SealingKey::derive("t").0);
        assert_ne!(SealingKey::derive("0123456789abcdef0123456789abcdef").0[..32], *b"0123456789abcdef0123456789abcdef");
    }

    #[test]
    fn hint_shows_the_last_four_and_nothing_of_a_short_key() {
        assert_eq!(key_hint("sk-opencode-1234567890"), "····7890");
        assert_eq!(key_hint("1234567"), "");
        assert_eq!(key_hint("12345678"), "····5678");
    }

    #[test]
    fn saved_wins_over_the_environment_and_clearing_falls_back() {
        let env = env_of(&[("LLM_API_KEY", " env-key "), ("LLM_API_KEY_OPENCODE", "opencode-env")]);
        let keys = KeySources::new(&env)
            .with_saved("LLM_API_KEY_OPENCODE", SavedKey { hint: "····aved".into(), value: Some("opencode-saved".into()) });
        assert_eq!(keys.get("LLM_API_KEY_OPENCODE"), ProfileKey::Saved("opencode-saved".into()));
        assert_eq!(keys.saved_hint("LLM_API_KEY_OPENCODE").as_deref(), Some("····aved"));
        // Nothing saved for it: the environment, trimmed.
        assert_eq!(keys.get("LLM_API_KEY"), ProfileKey::Env("env-key".into()));
        assert_eq!(keys.saved_hint("LLM_API_KEY"), None);
        // Cleared: back to the environment, as before.
        let cleared = KeySources::new(&env);
        assert_eq!(cleared.get("LLM_API_KEY_OPENCODE"), ProfileKey::Env("opencode-env".into()));
    }

    #[test]
    fn unreadable_is_neither_the_environment_nor_a_key() {
        let env = env_of(&[("LLM_API_KEY_OPENCODE", "opencode-env")]);
        let keys = KeySources::new(&env)
            .with_saved("LLM_API_KEY_OPENCODE", SavedKey { hint: "····aved".into(), value: None });
        let key = keys.get("LLM_API_KEY_OPENCODE");
        assert_eq!(key, ProfileKey::Unreadable);
        assert_eq!(key.value(), None);
        assert_eq!(key.source(), "none");
        assert_eq!(keys.saved_hint("LLM_API_KEY_OPENCODE").as_deref(), Some("····aved"));
    }

    #[test]
    fn missing_and_refused_names() {
        let env = env_of(&[("JWT_SECRET", "jwt-value"), ("LLM_API_KEY_BLANK", "  ")]);
        let keys = KeySources::new(&env);
        assert_eq!(keys.get("JWT_SECRET"), ProfileKey::Missing);
        assert_eq!(keys.get("LLM_API_KEY_ABSENT"), ProfileKey::Missing);
        assert_eq!(keys.get("LLM_API_KEY_BLANK"), ProfileKey::Missing);
        assert_eq!(keys.get("LLM_API_KEY_ABSENT").source(), "none");
        // A value saved under a refused name would not be read either.
        let keys = keys.with_saved("JWT_SECRET", SavedKey { hint: "".into(), value: Some("x".into()) });
        assert_eq!(keys.get("JWT_SECRET"), ProfileKey::Missing);
    }

    #[test]
    fn open_all_keeps_what_it_cannot_open() {
        let env = env_of(&[]);
        let sealed = seal("LLM_API_KEY", "sk-live-123456789", &SealingKey::derive("secret-one"));
        let keys = KeySources::open_all(
            [LlmKeyValue { name: "LLM_API_KEY".into(), sealed, last_four: "····6789".into() }],
            &env,
            &SealingKey::derive("secret-two"),
        );
        assert_eq!(keys.get("LLM_API_KEY"), ProfileKey::Unreadable);
        assert_eq!(keys.saved_hint("LLM_API_KEY").as_deref(), Some("····6789"));
    }

    #[test]
    fn debug_output_names_no_key() {
        let env = env_of(&[]);
        let keys = KeySources::new(&env)
            .with_saved("LLM_API_KEY", SavedKey { hint: "····5678".into(), value: Some("sk-live-secret-5678".into()) });
        let printed = format!("{keys:?} {keys:?} {saved:?} {key:?}", saved = keys.get("LLM_API_KEY"), key = keys.get("LLM_API_KEY"));
        assert!(!printed.contains("sk-live-secret-5678"), "{printed}");
        assert!(printed.contains("Saved(***)"), "{printed}");
    }
}
