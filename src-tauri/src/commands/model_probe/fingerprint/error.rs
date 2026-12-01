// Adapted from Ikaleio/lm-detector, commit 1ff1bf942da84b14652e9db9bd7df35aaf2e27a0.
// MIT License, Copyright (c) 2026 xqy2006; see LICENSE-MIT.
use std::fmt;

/// An lmfpd error. The message is the same in every lmfpd SDK.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error(String);

impl Error {
    pub(crate) fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }

    pub fn message(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Error {}
