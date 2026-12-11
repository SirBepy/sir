//! The fingerprint of the mail Joe was shown, sent with a Send so rodge can refuse when the draft is not
//! that mail any more. The format is shared byte for byte with rodge (`apps/server/src/send/digest.ts`): each
//! of To, Cc, subject, text and file names is written as its length in bytes, a newline, the item and a
//! newline, then everything is hashed with SHA-256 (hex). The two test vectors below are the same ones rodge's
//! `digest.test.ts` checks.

use sha2::{Digest, Sha256};

pub(crate) struct Mail<'a> {
    pub to: &'a [String],
    pub cc: &'a [String],
    pub subject: &'a str,
    pub text: &'a str,
    /// `(id, filename)` in the draft's order.
    pub files: &'a [(String, String)],
}

pub(crate) fn digest(mail: &Mail) -> String {
    let mut items: Vec<String> = Vec::new();
    items.extend(mail.to.iter().map(|a| format!("to:{a}")));
    items.extend(mail.cc.iter().map(|a| format!("cc:{a}")));
    items.push(format!("subject:{}", mail.subject));
    items.push(format!("text:{}", mail.text));
    items.extend(mail.files.iter().map(|(id, name)| format!("file:{id}:{name}")));
    let mut hash = Sha256::new();
    for item in &items {
        hash.update(format!("{}\n{item}\n", item.len()).as_bytes());
    }
    hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_rodges_digest_for_the_shared_vectors() {
        let files = [("att-1".to_string(), "ponuda.pdf".to_string())];
        let mail = Mail {
            to: &["marta@example.com".to_string()],
            cc: &["tomo@example.com".to_string()],
            subject: "Re: Ponuda",
            text: "Pozdrav\r\nzena \u{17e} <b>",
            files: &files,
        };
        assert_eq!(digest(&mail), "baab7428825d9dca114dcade62482fb3b87a2b39026a2b24b21989b74ee0ed91");
        let empty = Mail { to: &[], cc: &[], subject: "", text: "", files: &[] };
        assert_eq!(digest(&empty), "e5f6649b417664f9b0a0cc0fc3119c781c06c7152fb7d9b342f0070a580118dc");
    }
}
