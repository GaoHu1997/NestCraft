//! FEAT020 / STORY123. Frozen PUB-CONTRACT-2 source proposal; not installed.
pub(crate) mod ai_read;
pub(crate) mod contract;
pub(crate) mod host;
mod service;
mod store;
pub(crate) use contract::*;
pub(crate) use service::*;
pub(crate) use store::safe_bytes as source_bytes;
pub(crate) use store::PublicationStore;
#[cfg(test)]
mod tests;

pub(crate) use service::consumer_read;
