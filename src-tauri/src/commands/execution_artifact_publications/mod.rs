//! FEAT020 / STORY123. Frozen PUB-CONTRACT-2 source proposal; not installed.
pub(crate) mod contract;
mod store;
mod service;
pub(crate) mod host;
pub(crate) mod ai_read;
pub(crate) use contract::*;
pub(crate) use service::*;
pub(crate) use store::PublicationStore;
pub(crate) use store::safe_bytes as source_bytes;
#[cfg(test)]
mod tests;

pub(crate) use service::consumer_read;
