//! 普通会话新执行器的有界 NDJSON。品牌握手、认证和轮次语义留在适配器。
use serde::{Deserialize, Deserializer};
use serde_json::{Map, Number, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fmt, io, time::Duration};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    sync::oneshot,
    time::{timeout_at, Instant},
};

pub(crate) const MAX_FRAME_BYTES: usize = 2 * 1024 * 1024;
const MAX_PENDING_REQUESTS: usize = 32;
const MAX_REQUEST_DURATION: Duration = Duration::from_secs(3600);
// ZCode 的兼容端使用 JavaScript 数字。
const MAX_HOST_ID: u64 = (1 << 53) - 1;
const STDERR_PREFIX_BYTES: usize = 64 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum WireProtocol {
    Acp,
    Zcode,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum RpcId {
    Number(Number),
    String(String),
}

impl RpcId {
    fn parse(value: Value) -> Result<Self, ReadError> {
        match value {
            Value::Number(number) if number.is_i64() || number.is_u64() => Ok(Self::Number(number)),
            Value::String(string) => Ok(Self::String(string)),
            _ => Err(ReadError::BadEnvelope),
        }
    }

    fn to_value(&self) -> Value {
        match self {
            Self::Number(number) => Value::Number(number.clone()),
            Self::String(string) => Value::String(string.clone()),
        }
    }
}

#[derive(Debug, PartialEq)]
pub(crate) enum RpcReply {
    Result(Value),
    Error(i64),
}

#[derive(Debug, PartialEq)]
pub(crate) enum RpcFrame {
    Request {
        id: RpcId,
        method: String,
        params: Option<Value>,
    },
    Notification {
        method: String,
        params: Option<Value>,
    },
    Response {
        id: RpcId,
        reply: RpcReply,
    },
}

fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

// 保留字段缺失与显式 null 的区别，例如 result:null 是有效回包。
#[derive(Deserialize)]
struct Envelope {
    #[serde(default, deserialize_with = "present")]
    jsonrpc: Option<Value>,
    #[serde(default, deserialize_with = "present")]
    id: Option<Value>,
    #[serde(default, deserialize_with = "present")]
    method: Option<Value>,
    #[serde(default, deserialize_with = "present")]
    params: Option<Value>,
    #[serde(default, deserialize_with = "present")]
    result: Option<Value>,
    #[serde(default, deserialize_with = "present")]
    error: Option<Option<ReplyError>>,
}

#[derive(Deserialize)]
struct ReplyError {
    code: i64,
    message: Option<String>,
}

impl WireProtocol {
    fn envelope(self) -> Map<String, Value> {
        let mut fields = Map::new();
        if self == Self::Acp {
            fields.insert("jsonrpc".into(), Value::String("2.0".into()));
        }
        fields
    }

    pub(crate) fn request(self, id: u64, method: &str, params: Option<Value>) -> Value {
        let mut fields = self.method_fields(method, params);
        fields.insert("id".into(), id.into());
        fields.into()
    }

    pub(crate) fn notification(self, method: &str, params: Option<Value>) -> Value {
        self.method_fields(method, params).into()
    }

    fn method_fields(self, method: &str, params: Option<Value>) -> Map<String, Value> {
        let mut fields = self.envelope();
        fields.insert("method".into(), method.into());
        if let Some(params) = params {
            fields.insert("params".into(), params);
        }
        fields
    }

    pub(crate) fn result(self, id: &RpcId, result: Value) -> Value {
        let mut fields = self.envelope();
        fields.insert("id".into(), id.to_value());
        fields.insert("result".into(), result);
        fields.into()
    }

    pub(crate) fn unsupported(self, id: &RpcId) -> Value {
        let mut fields = self.envelope();
        fields.insert("id".into(), id.to_value());
        fields.insert(
            "error".into(),
            serde_json::json!({"code": -32601, "message": "Method not supported"}),
        );
        fields.into()
    }

    fn decode(self, bytes: &[u8]) -> Result<RpcFrame, ReadError> {
        let text = std::str::from_utf8(bytes).map_err(|_| ReadError::BadUtf8)?;
        if !text
            .trim_start_matches([' ', '\t', '\r', '\n'])
            .starts_with('{')
        {
            return Err(ReadError::BadEnvelope);
        }
        let envelope: Envelope = serde_json::from_str(text).map_err(|error| {
            if error.is_data() {
                ReadError::BadEnvelope
            } else {
                ReadError::BadJson
            }
        })?;
        match (self, &envelope.jsonrpc) {
            (Self::Acp, Some(version)) if version.as_str() == Some("2.0") => (),
            (Self::Zcode, None) => (),
            _ => return Err(ReadError::WrongProtocol),
        }
        let id = envelope.id.map(RpcId::parse).transpose()?;
        if let Some(method) = envelope.method {
            let Value::String(method) = method else {
                return Err(ReadError::BadEnvelope);
            };
            if method.is_empty() || envelope.result.is_some() || envelope.error.is_some() {
                return Err(ReadError::BadEnvelope);
            }
            if envelope
                .params
                .as_ref()
                .is_some_and(|value| !value.is_object() && !value.is_array())
            {
                return Err(ReadError::BadEnvelope);
            }
            return match id {
                Some(id) if self == Self::Acp || matches!(id, RpcId::String(_)) => {
                    Ok(RpcFrame::Request {
                        id,
                        method,
                        params: envelope.params,
                    })
                }
                Some(_) => Err(ReadError::BadEnvelope),
                None => Ok(RpcFrame::Notification {
                    method,
                    params: envelope.params,
                }),
            };
        }
        let id = id.ok_or(ReadError::BadEnvelope)?;
        if envelope.params.is_some() {
            return Err(ReadError::BadEnvelope);
        }
        let reply = match (envelope.result, envelope.error) {
            (Some(result), None) => RpcReply::Result(result),
            (None, Some(Some(error))) if self == Self::Zcode || error.message.is_some() => {
                RpcReply::Error(error.code)
            }
            _ => return Err(ReadError::BadEnvelope),
        };
        // 不同类型的回包保留其原始 ID，由 pending 表判定是否有对应正向请求。
        Ok(RpcFrame::Response { id, reply })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ReadError {
    Deadline,
    Closed,
    Io,
    FrameTooLarge,
    Truncated,
    BadUtf8,
    BadJson,
    BadEnvelope,
    WrongProtocol,
}

impl fmt::Display for ReadError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Deadline => "等待执行器响应超时",
            Self::Closed => "执行器输出连接已关闭",
            Self::Io => "执行器输出读取中断",
            Self::FrameTooLarge => "执行器单条输出超过上限",
            Self::Truncated => "执行器输出结束时留有不完整数据",
            Self::BadUtf8 | Self::BadJson | Self::BadEnvelope => "执行器返回了无效的协议数据",
            Self::WrongProtocol => "执行器返回了不兼容的连接协议",
        })
    }
}

impl std::error::Error for ReadError {}

pub(crate) struct FrameReader<R> {
    protocol: WireProtocol,
    input: R,
    partial: Vec<u8>,
    failed: bool,
    limit: usize,
}

impl<R: AsyncBufRead + Unpin> FrameReader<R> {
    pub(crate) fn new(protocol: WireProtocol, input: R) -> Self {
        Self::with_limit(protocol, input, MAX_FRAME_BYTES)
    }

    pub(crate) fn with_limit(protocol: WireProtocol, input: R, limit: usize) -> Self {
        Self {
            protocol,
            input,
            partial: Vec::new(),
            failed: false,
            limit: limit.max(1),
        }
    }

    pub(crate) async fn read(&mut self, deadline: Instant) -> Result<Option<RpcFrame>, ReadError> {
        if self.failed {
            return Err(ReadError::Closed);
        }
        let result = self.read_frame(deadline).await;
        if matches!(result, Err(error) if error != ReadError::Deadline) {
            self.failed = true;
            self.partial.clear();
        }
        result
    }

    async fn read_frame(&mut self, deadline: Instant) -> Result<Option<RpcFrame>, ReadError> {
        loop {
            tokio::task::consume_budget().await;
            if Instant::now() >= deadline {
                return Err(ReadError::Deadline);
            }
            let available = timeout_at(deadline, self.input.fill_buf())
                .await
                .map_err(|_| ReadError::Deadline)?
                .map_err(|_| ReadError::Io)?;
            if Instant::now() >= deadline {
                return Err(ReadError::Deadline);
            }
            if available.is_empty() {
                return if self.partial.is_empty() {
                    Ok(None)
                } else {
                    Err(ReadError::Truncated)
                };
            }
            let remaining = self.limit.saturating_sub(self.partial.len());
            let bounded = &available[..available.len().min(remaining + 1)];
            let newline = bounded.iter().position(|byte| *byte == b'\n');
            let data_len = newline.unwrap_or(bounded.len());
            if data_len > remaining {
                return Err(ReadError::FrameTooLarge);
            }
            // partial 存在 reader 上，外层 select! 中断读取时保留已消耗的分片。
            self.partial.extend_from_slice(&bounded[..data_len]);
            self.input
                .consume(data_len + usize::from(newline.is_some()));
            if newline.is_some() {
                let bytes = self.partial.strip_suffix(b"\r").unwrap_or(&self.partial);
                if bytes.is_empty() {
                    self.partial.clear();
                    continue;
                }
                let frame = self.protocol.decode(bytes);
                self.partial.clear();
                return frame.map(Some);
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum WriteError {
    Encoding,
    FrameTooLarge,
    Deadline { may_have_written: bool },
    Io { may_have_written: bool },
    Closed { may_have_written: bool },
}

impl WriteError {
    pub(crate) fn may_have_written(self) -> bool {
        match self {
            Self::Encoding | Self::FrameTooLarge => false,
            Self::Deadline { may_have_written }
            | Self::Io { may_have_written }
            | Self::Closed { may_have_written } => may_have_written,
        }
    }
}

impl fmt::Display for WriteError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Encoding => "无法编码执行器请求",
            Self::FrameTooLarge => "执行器单条请求超过上限",
            Self::Deadline { .. } => "写入执行器请求超时",
            Self::Io { .. } => "执行器请求写入中断",
            Self::Closed { .. } => "执行器输入连接已关闭",
        })
    }
}

impl std::error::Error for WriteError {}

#[derive(Clone, Copy)]
enum WriteState {
    Ready,
    Writing,
    Failed(bool),
}

#[derive(Default)]
struct BoundedFrame {
    bytes: Vec<u8>,
    exceeded: bool,
}

impl io::Write for BoundedFrame {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() > MAX_FRAME_BYTES - self.bytes.len() {
            self.exceeded = true;
            return Err(io::Error::other("NDJSON frame exceeds limit"));
        }
        self.bytes.extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub(crate) struct FrameWriter<W> {
    output: W,
    state: WriteState,
}

impl<W: AsyncWrite + Unpin> FrameWriter<W> {
    pub(crate) fn new(output: W) -> Self {
        Self {
            output,
            state: WriteState::Ready,
        }
    }

    /// 调用方取消已开始的 send 时，写端拒绝后续请求。连接所有者应释放已污染的管道。
    pub(crate) async fn send(
        &mut self,
        frame: &Value,
        deadline: Instant,
    ) -> Result<(), WriteError> {
        let closed = match self.state {
            WriteState::Writing => Some(true),
            WriteState::Failed(written) => Some(written),
            WriteState::Ready => None,
        };
        if let Some(may_have_written) = closed {
            return Err(WriteError::Closed { may_have_written });
        }
        let mut encoded = BoundedFrame::default();
        if serde_json::to_writer(&mut encoded, frame).is_err() {
            return Err(if encoded.exceeded {
                WriteError::FrameTooLarge
            } else {
                WriteError::Encoding
            });
        }
        if Instant::now() >= deadline {
            return Err(WriteError::Deadline {
                may_have_written: false,
            });
        }
        encoded.bytes.push(b'\n');
        self.state = WriteState::Writing;
        let mut sent = 0;
        let result = timeout_at(deadline, async {
            while sent < encoded.bytes.len() {
                tokio::task::consume_budget().await;
                if Instant::now() >= deadline {
                    return Err(WriteError::Deadline {
                        may_have_written: sent != 0,
                    });
                }
                let count = self
                    .output
                    .write(&encoded.bytes[sent..])
                    .await
                    .map_err(|_| WriteError::Io {
                        may_have_written: sent != 0,
                    })?;
                if count == 0 {
                    return Err(WriteError::Io {
                        may_have_written: sent != 0,
                    });
                }
                sent += count;
            }
            if Instant::now() >= deadline {
                return Err(WriteError::Deadline {
                    may_have_written: true,
                });
            }
            self.output.flush().await.map_err(|_| WriteError::Io {
                may_have_written: true,
            })?;
            if Instant::now() >= deadline {
                return Err(WriteError::Deadline {
                    may_have_written: true,
                });
            }
            Ok(())
        })
        .await
        .unwrap_or_else(|_| {
            Err(WriteError::Deadline {
                may_have_written: sent != 0,
            })
        });
        self.state = match result {
            Ok(()) => WriteState::Ready,
            Err(error) => WriteState::Failed(error.may_have_written()),
        };
        result
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CloseReason {
    Cancelled,
    Exited,
    Protocol,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RequestError {
    Deadline,
    InvalidDeadline,
    AtCapacity,
    IdExhausted,
    Cancelled,
    Closed(CloseReason),
}

impl fmt::Display for RequestError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Deadline => "执行器请求等待超时",
            Self::InvalidDeadline => "执行器请求等待时间超过上限",
            Self::AtCapacity => "等待执行器确认的请求过多",
            Self::IdExhausted => "执行器连接请求编号已耗尽",
            Self::Cancelled | Self::Closed(CloseReason::Cancelled) => "执行器请求已取消",
            Self::Closed(CloseReason::Exited) => "执行器连接已结束",
            Self::Closed(CloseReason::Protocol) => "执行器连接协议错误",
        })
    }
}

impl std::error::Error for RequestError {}

pub(crate) type PendingReceiver = oneshot::Receiver<Result<RpcReply, RequestError>>;

struct PendingRequest {
    deadline: Instant,
    reply: oneshot::Sender<Result<RpcReply, RequestError>>,
}

#[derive(Default)]
pub(crate) struct PendingRequests {
    last_id: u64,
    requests: BTreeMap<u64, PendingRequest>,
    closed: Option<CloseReason>,
}

impl PendingRequests {
    pub(crate) fn register(
        &mut self,
        deadline: Instant,
    ) -> Result<(u64, PendingReceiver), RequestError> {
        if let Some(reason) = self.closed {
            return Err(RequestError::Closed(reason));
        }
        let now = Instant::now();
        self.expire_at(now);
        if deadline <= now {
            return Err(RequestError::Deadline);
        }
        if deadline - now > MAX_REQUEST_DURATION {
            return Err(RequestError::InvalidDeadline);
        }
        if self.requests.len() >= MAX_PENDING_REQUESTS {
            return Err(RequestError::AtCapacity);
        }
        if self.last_id == MAX_HOST_ID {
            return Err(RequestError::IdExhausted);
        }
        self.last_id += 1;
        let (reply, receiver) = oneshot::channel();
        self.requests
            .insert(self.last_id, PendingRequest { deadline, reply });
        Ok((self.last_id, receiver))
    }

    pub(crate) fn resolve(&mut self, id: RpcId, reply: RpcReply) -> bool {
        let RpcId::Number(id) = id else { return false };
        let Some(id) = id.as_u64() else { return false };
        let Some(request) = self.requests.remove(&id) else {
            return false;
        };
        if Instant::now() >= request.deadline {
            let _ = request.reply.send(Err(RequestError::Deadline));
            return false;
        }
        request.reply.send(Ok(reply)).is_ok()
    }

    pub(crate) fn next_deadline(&self) -> Option<Instant> {
        self.requests.values().map(|request| request.deadline).min()
    }

    pub(crate) fn expire(&mut self) {
        self.expire_at(Instant::now());
    }

    fn expire_at(&mut self, now: Instant) {
        let mut expired = Vec::new();
        for (id, request) in &self.requests {
            if request.deadline <= now || request.reply.is_closed() {
                expired.push(*id);
            }
        }
        for id in expired {
            if let Some(request) = self.requests.remove(&id) {
                let _ = request.reply.send(Err(RequestError::Deadline));
            }
        }
    }

    pub(crate) fn cancel(&mut self, id: u64) -> bool {
        let Some(request) = self.requests.remove(&id) else {
            return false;
        };
        let _ = request.reply.send(Err(RequestError::Cancelled));
        true
    }

    pub(crate) fn close(&mut self, reason: CloseReason) {
        if self.closed.is_none() {
            self.closed = Some(reason);
            for (_, request) in std::mem::take(&mut self.requests) {
                let _ = request.reply.send(Err(RequestError::Closed(reason)));
            }
        }
    }
}

impl Drop for PendingRequests {
    fn drop(&mut self) {
        self.close(CloseReason::Exited);
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct StderrSummary {
    pub(crate) bytes: u64,
    pub(crate) digest: [u8; 32],
}

/// 应与 stdout 读取并行运行。只对前缀计算摘要，并持续读取其余数据。
pub(crate) async fn drain_stderr(
    mut input: impl AsyncRead + Unpin,
) -> Result<StderrSummary, ReadError> {
    let mut digest = Sha256::new();
    let mut bytes = 0_u64;
    let mut remaining = STDERR_PREFIX_BYTES;
    let mut buffer = [0_u8; 8192];
    loop {
        tokio::task::consume_budget().await;
        let read = input.read(&mut buffer).await.map_err(|_| ReadError::Io)?;
        if read == 0 {
            return Ok(StderrSummary {
                bytes,
                digest: digest.finalize().into(),
            });
        }
        let prefix = read.min(remaining);
        if prefix > 0 {
            digest.update(&buffer[..prefix]);
            remaining -= prefix;
        }
        bytes = bytes.saturating_add(read as u64);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{
        pin::Pin,
        task::{Context, Poll},
    };
    use tokio::io::{duplex, BufReader};

    fn deadline() -> Instant {
        Instant::now() + Duration::from_secs(5)
    }

    async fn read_once(
        protocol: WireProtocol,
        bytes: &[u8],
    ) -> Result<Option<RpcFrame>, ReadError> {
        FrameReader::new(protocol, BufReader::new(bytes))
            .read(deadline())
            .await
    }

    #[tokio::test]
    async fn frame_survives_interruptions_and_retains_its_utf8_boundaries() {
        let (mut pipe, reader) = duplex(128);
        let mut reader = FrameReader::new(WireProtocol::Acp, BufReader::with_capacity(8, reader));
        let bytes = "\r\n{\"jsonrpc\":\"2.0\",\"method\":\"更新\"}\r\n".as_bytes();
        let split = bytes.iter().position(|byte| *byte >= 128).unwrap() + 1;
        pipe.write_all(&bytes[..split]).await.unwrap();
        tokio::select! {
            biased;
            result = reader.read(deadline()) => panic!("分片尚未结束: {result:?}"),
            _ = std::future::ready(()) => (),
        }
        assert_eq!(
            reader
                .read(Instant::now() + Duration::from_millis(10))
                .await,
            Err(ReadError::Deadline)
        );
        pipe.write_all(&bytes[split..]).await.unwrap();
        drop(pipe);
        assert_eq!(
            reader.read(deadline()).await.unwrap(),
            Some(RpcFrame::Notification {
                method: "更新".into(),
                params: None,
            })
        );
        assert_eq!(reader.read(deadline()).await.unwrap(), None);
    }

    #[tokio::test]
    async fn frame_limit_is_checked_even_without_a_delimiter() {
        let mut bytes = vec![b' '; MAX_FRAME_BYTES];
        let prefix = br#"{"id":1,"result":null}"#;
        bytes[..prefix.len()].copy_from_slice(prefix);
        bytes.push(b'\n');
        assert!(matches!(
            read_once(WireProtocol::Zcode, &bytes).await,
            Ok(Some(RpcFrame::Response {
                reply: RpcReply::Result(Value::Null),
                ..
            }))
        ));
        bytes[MAX_FRAME_BYTES] = b' ';
        assert_eq!(
            read_once(WireProtocol::Zcode, &bytes).await,
            Err(ReadError::FrameTooLarge)
        );
        assert_eq!(
            read_once(WireProtocol::Zcode, prefix).await,
            Err(ReadError::Truncated)
        );
    }

    #[tokio::test]
    async fn malformed_frame_closes_reader_and_cannot_be_followed_by_apparent_success() {
        for (bytes, expected) in [
            (&b"{\"result\":\"\xFF\"}\n"[..], ReadError::BadUtf8),
            (&b"{bogus}\n"[..], ReadError::BadJson),
            (&b"[]\n"[..], ReadError::BadEnvelope),
            (
                &b"{\"id\":2,\"id\":3,\"result\":null}\n"[..],
                ReadError::BadEnvelope,
            ),
            (
                &b"{\"id\":2,\"result\":null,\"error\":null}\n"[..],
                ReadError::BadEnvelope,
            ),
            (
                &b"{\"method\":\"event\",\"result\":true}\n"[..],
                ReadError::BadEnvelope,
            ),
            (
                &b"{\"id\":7,\"method\":\"reverse\"}\n"[..],
                ReadError::BadEnvelope,
            ),
            (
                &b"{\"id\":1,\"error\":{\"code\":\"-32601\"}}\n"[..],
                ReadError::BadEnvelope,
            ),
        ] {
            let mut input = bytes.to_vec();
            input.extend_from_slice(b"{\"id\":1,\"result\":true}\n");
            let mut reader =
                FrameReader::new(WireProtocol::Zcode, BufReader::new(input.as_slice()));
            assert_eq!(reader.read(deadline()).await, Err(expected));
            assert_eq!(reader.read(deadline()).await, Err(ReadError::Closed));
        }
    }

    #[tokio::test]
    async fn protocols_validate_their_version_and_keep_reverse_request_id_type() {
        let acp = b"{\"jsonrpc\":\"2.0\",\"id\":7,\"method\":\"host/unknown\"}\n";
        let zcode = b"{\"id\":\"7\",\"method\":\"host/unknown\"}\n";
        assert_eq!(
            read_once(WireProtocol::Acp, zcode).await,
            Err(ReadError::WrongProtocol)
        );
        assert_eq!(
            read_once(WireProtocol::Zcode, acp).await,
            Err(ReadError::WrongProtocol)
        );
        for (protocol, bytes, expected_id) in [
            (WireProtocol::Acp, acp.as_slice(), json!(7)),
            (WireProtocol::Zcode, zcode.as_slice(), json!("7")),
        ] {
            let Some(RpcFrame::Request { id, method, .. }) =
                read_once(protocol, bytes).await.unwrap()
            else {
                panic!("反向请求未解析");
            };
            assert_eq!(method, "host/unknown");
            let answer = protocol.unsupported(&id);
            assert_eq!(answer["id"], expected_id);
            assert_eq!(answer["error"]["code"], -32601);
            assert_eq!(
                answer.get("jsonrpc").and_then(Value::as_str),
                (protocol == WireProtocol::Acp).then_some("2.0")
            );
        }
        let error = b"{\"id\":1,\"error\":{\"code\":-42,\"message\":\"private fixture\",\"data\":\"private fixture\"}}\n";
        assert!(matches!(
            read_once(WireProtocol::Zcode, error).await,
            Ok(Some(RpcFrame::Response {
                reply: RpcReply::Error(-42),
                ..
            }))
        ));
    }

    #[tokio::test]
    async fn bidirectional_fixtures_deliver_notifications_before_the_matching_reply() {
        for (protocol, method, wire_event, wire_reply) in [
            (
                WireProtocol::Acp,
                "initialize",
                "{\"jsonrpc\":\"2.0\",\"method\":\"fixture/update\"}\n",
                "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"accepted\":true}}\n",
            ),
            (
                WireProtocol::Zcode,
                "session/subscribe",
                "{\"method\":\"fixture/update\"}\n",
                "{\"id\":1,\"result\":{\"accepted\":true}}\n",
            ),
        ] {
            let (stdin, fixture_input) = duplex(23);
            let (mut fixture_output, stdout) = duplex(23);
            let mut writer = FrameWriter::new(stdin);
            let mut reader = FrameReader::new(protocol, BufReader::new(stdout));
            let until = deadline();
            let child = async {
                let mut input = String::new();
                BufReader::new(fixture_input)
                    .read_line(&mut input)
                    .await
                    .unwrap();
                let request: Value =
                    serde_json::from_str(input.strip_suffix('\n').unwrap()).unwrap();
                assert_eq!(request["id"], 1);
                assert_eq!(request["method"], method);
                assert_eq!(request["params"], json!({"fixture": true}));
                assert_eq!(
                    request.get("jsonrpc").and_then(Value::as_str),
                    (protocol == WireProtocol::Acp).then_some("2.0")
                );
                fixture_output
                    .write_all(wire_event.as_bytes())
                    .await
                    .unwrap();
                fixture_output
                    .write_all(wire_reply.as_bytes())
                    .await
                    .unwrap();
            };
            let host = async {
                let mut pending = PendingRequests::default();
                let (id, response) = pending.register(until).unwrap();
                writer
                    .send(
                        &protocol.request(id, method, Some(json!({"fixture": true}))),
                        until,
                    )
                    .await
                    .unwrap();
                assert_eq!(
                    reader.read(until).await.unwrap(),
                    Some(RpcFrame::Notification {
                        method: "fixture/update".into(),
                        params: None,
                    })
                );
                let Some(RpcFrame::Response { id, reply }) = reader.read(until).await.unwrap()
                else {
                    panic!("未收到预期回包");
                };
                assert!(pending.resolve(id, reply));
                assert_eq!(
                    response.await.unwrap(),
                    Ok(RpcReply::Result(json!({"accepted": true})))
                );
            };
            timeout_at(until, async { tokio::join!(child, host) })
                .await
                .unwrap();
        }
    }

    #[tokio::test]
    async fn pending_matches_out_of_order_replies_without_reusing_or_coercing_ids() {
        let mut pending = PendingRequests::default();
        let (first, mut first_reply) = pending.register(deadline()).unwrap();
        let (second, second_reply) = pending.register(deadline()).unwrap();
        assert!(!pending.resolve(
            RpcId::String(first.to_string()),
            RpcReply::Result(json!(false))
        ));
        assert!(!pending.resolve(
            RpcId::Number((second + 1).into()),
            RpcReply::Result(json!(false))
        ));
        assert!(pending.resolve(RpcId::Number(second.into()), RpcReply::Result(json!(true))));
        assert_eq!(
            second_reply.await.unwrap(),
            Ok(RpcReply::Result(json!(true)))
        );
        assert!(matches!(
            first_reply.try_recv(),
            Err(oneshot::error::TryRecvError::Empty)
        ));
        assert!(!pending.resolve(RpcId::Number(second.into()), RpcReply::Result(json!(false))));
        assert!(pending.cancel(first));
        assert_eq!(first_reply.await.unwrap(), Err(RequestError::Cancelled));
        let (third, third_reply) = pending.register(deadline()).unwrap();
        assert!(third > second);
        assert!(!pending.resolve(RpcId::Number(first.into()), RpcReply::Result(json!(false))));
        drop(pending);
        assert_eq!(
            third_reply.await.unwrap(),
            Err(RequestError::Closed(CloseReason::Exited))
        );
    }

    #[tokio::test]
    async fn pending_enforces_deadlines_capacity_and_close_reason() {
        let mut pending = PendingRequests::default();
        assert!(matches!(
            pending.register(Instant::now()),
            Err(RequestError::Deadline)
        ));
        assert!(matches!(
            pending.register(Instant::now() + MAX_REQUEST_DURATION * 2),
            Err(RequestError::InvalidDeadline)
        ));
        let soon = Instant::now() + Duration::from_millis(20);
        let (id, response) = pending.register(soon).unwrap();
        let (_, expiring) = pending.register(soon).unwrap();
        let remaining = (2..MAX_PENDING_REQUESTS)
            .map(|_| pending.register(deadline()).unwrap().1)
            .collect::<Vec<_>>();
        assert_eq!(pending.next_deadline(), Some(soon));
        assert!(matches!(
            pending.register(deadline()),
            Err(RequestError::AtCapacity)
        ));
        tokio::time::sleep_until(soon).await;
        assert!(!pending.resolve(RpcId::Number(id.into()), RpcReply::Result(Value::Null)));
        assert_eq!(response.await.unwrap(), Err(RequestError::Deadline));
        pending.expire();
        assert_eq!(expiring.await.unwrap(), Err(RequestError::Deadline));
        pending.close(CloseReason::Protocol);
        assert_eq!(pending.next_deadline(), None);
        assert!(matches!(
            pending.register(deadline()),
            Err(RequestError::Closed(CloseReason::Protocol))
        ));
        for receiver in remaining {
            assert_eq!(
                receiver.await.unwrap(),
                Err(RequestError::Closed(CloseReason::Protocol))
            );
        }
    }

    struct ShortPipe(usize);

    impl AsyncWrite for ShortPipe {
        fn poll_write(
            mut self: Pin<&mut Self>,
            _: &mut Context<'_>,
            bytes: &[u8],
        ) -> Poll<io::Result<usize>> {
            let written = self.0.min(bytes.len());
            self.0 -= written;
            if written == 0 {
                Poll::Ready(Err(io::ErrorKind::BrokenPipe.into()))
            } else {
                Poll::Ready(Ok(written))
            }
        }

        fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
            Poll::Ready(Ok(()))
        }

        fn poll_shutdown(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
            Poll::Ready(Ok(()))
        }
    }

    #[tokio::test]
    async fn writing_after_a_short_write_or_interrupted_send_cannot_resubmit() {
        let frame = WireProtocol::Acp.request(1, "session/prompt", None);
        for (initial_capacity, may_have_written) in [(0, false), (8, true)] {
            let mut writer = FrameWriter::new(ShortPipe(initial_capacity));
            let error = writer.send(&frame, deadline()).await.unwrap_err();
            assert_eq!(error, WriteError::Io { may_have_written });
            assert_eq!(error.may_have_written(), may_have_written);
            assert_eq!(
                writer.send(&frame, deadline()).await,
                Err(WriteError::Closed { may_have_written })
            );
        }
        let (sender, _receiver) = duplex(8);
        let mut writer = FrameWriter::new(sender);
        tokio::select! {
            biased;
            result = writer.send(&frame, deadline()) => panic!("隔离管道尚未读出: {result:?}"),
            _ = std::future::ready(()) => (),
        }
        assert_eq!(
            writer.send(&frame, deadline()).await,
            Err(WriteError::Closed {
                may_have_written: true
            })
        );
    }

    #[tokio::test]
    async fn preflight_refusal_leaves_pipe_clean_and_write_deadline_is_absolute() {
        let frame = WireProtocol::Acp.request(1, "session/prompt", None);
        let (sender, receiver) = duplex(8);
        let mut writer = FrameWriter::new(sender);
        assert_eq!(
            writer
                .send(&json!("x".repeat(MAX_FRAME_BYTES)), deadline())
                .await,
            Err(WriteError::FrameTooLarge)
        );
        assert_eq!(
            writer.send(&frame, Instant::now()).await,
            Err(WriteError::Deadline {
                may_have_written: false
            })
        );
        assert_eq!(
            writer
                .send(&frame, Instant::now() + Duration::from_millis(20))
                .await,
            Err(WriteError::Deadline {
                may_have_written: true
            })
        );
        drop(receiver);
    }

    #[tokio::test]
    async fn drains_more_than_the_summary_prefix_while_receiving_protocol_output() {
        let (mut stderr_sender, stderr) = duplex(128);
        let (mut stdout_sender, stdout) = duplex(128);
        let mut bytes = vec![b'a'; STDERR_PREFIX_BYTES];
        bytes.extend(vec![b'b'; 24 * 1024]);
        let ((), stderr, output) = timeout_at(deadline(), async {
            tokio::join!(
                async {
                    stderr_sender.write_all(&bytes).await.unwrap();
                    drop(stderr_sender);
                    stdout_sender
                        .write_all(b"{\"id\":1,\"result\":{\"protocolVersion\":1}}\n")
                        .await
                        .unwrap();
                },
                drain_stderr(stderr),
                async {
                    FrameReader::new(WireProtocol::Zcode, BufReader::new(stdout))
                        .read(deadline())
                        .await
                }
            )
        })
        .await
        .unwrap();
        let digest: [u8; 32] = Sha256::digest(&bytes[..STDERR_PREFIX_BYTES]).into();
        assert_eq!(
            stderr.unwrap(),
            StderrSummary {
                bytes: bytes.len() as u64,
                digest
            }
        );
        assert!(
            matches!(output, Ok(Some(RpcFrame::Response { reply: RpcReply::Result(result), .. }))
            if result["protocolVersion"] == 1)
        );
    }
}
