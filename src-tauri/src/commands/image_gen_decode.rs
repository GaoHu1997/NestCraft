use std::io::Cursor;

const MAX_EDGE: u32 = 16_384;
const MAX_FRAME_PIXELS: u64 = 32 * 1024 * 1024;
const MAX_TOTAL_PIXELS: u64 = 64 * 1024 * 1024;
const MAX_FRAMES: u32 = 120;
const MAX_DECODE_BYTES: usize = 128 * 1024 * 1024;
const INVALID_IMAGE: &str = "生成图片无法完整解码";
const IMAGE_LIMIT: &str = "生成图片尺寸、帧数或解码大小超过上限";

pub(super) fn decode_dimensions(bytes: &[u8]) -> Result<(&'static str, u32, u32), &'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        let (width, height) = decode_png(bytes)?;
        return Ok(("image/png", width, height));
    }
    if bytes.starts_with(b"\xff\xd8") {
        let (width, height) = decode_jpeg(bytes)?;
        return Ok(("image/jpeg", width, height));
    }
    if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        let (width, height) = decode_webp(bytes)?;
        return Ok(("image/webp", width, height));
    }
    Err("生成结果不是可识别的 PNG、JPEG 或 WebP 图片")
}

fn check_dimensions(width: u32, height: u32, frames: u32) -> Result<(), &'static str> {
    let pixels = u64::from(width) * u64::from(height);
    if width == 0
        || height == 0
        || width > MAX_EDGE
        || height > MAX_EDGE
        || frames == 0
        || frames > MAX_FRAMES
        || pixels > MAX_FRAME_PIXELS
        || pixels * u64::from(frames) > MAX_TOTAL_PIXELS
    {
        return Err(IMAGE_LIMIT);
    }
    Ok(())
}

fn output_buffer(size: Option<usize>) -> Result<Vec<u8>, &'static str> {
    let size = size
        .filter(|&size| size > 0 && size <= MAX_DECODE_BYTES)
        .ok_or(IMAGE_LIMIT)?;
    let mut buffer = Vec::new();
    buffer.try_reserve_exact(size).map_err(|_| IMAGE_LIMIT)?;
    buffer.resize(size, 0);
    Ok(buffer)
}

fn decode_png(bytes: &[u8]) -> Result<(u32, u32), &'static str> {
    let limits = png::Limits {
        bytes: MAX_DECODE_BYTES,
    };
    let mut decoder = png::Decoder::new_with_limits(Cursor::new(bytes), limits);
    let header = decoder.read_header_info().map_err(|_| INVALID_IMAGE)?;
    check_dimensions(header.width, header.height, 1)?;
    let mut reader = decoder.read_info().map_err(|_| INVALID_IMAGE)?;
    let (width, height) = reader.info().size();
    let frames = match reader.info().animation_control {
        Some(animation) => animation
            .num_frames
            .checked_add(u32::from(reader.info().frame_control.is_none()))
            .ok_or(IMAGE_LIMIT)?,
        None => 1,
    };
    check_dimensions(width, height, frames)?;
    let mut buffer = output_buffer(reader.output_buffer_size())?;
    for _ in 0..frames {
        reader.next_frame(&mut buffer).map_err(|_| INVALID_IMAGE)?;
    }
    reader.finish().map_err(|_| INVALID_IMAGE)?;
    Ok((width, height))
}

fn decode_jpeg(bytes: &[u8]) -> Result<(u32, u32), &'static str> {
    let mut decoder = jpeg_decoder::Decoder::new(Cursor::new(bytes));
    decoder.set_max_decoding_buffer_size(MAX_DECODE_BYTES);
    decoder.read_info().map_err(|_| INVALID_IMAGE)?;
    let info = decoder.info().ok_or(INVALID_IMAGE)?;
    check_dimensions(u32::from(info.width), u32::from(info.height), 1)?;
    let pixels = decoder.decode().map_err(|_| INVALID_IMAGE)?;
    let decoded = decoder.info().ok_or(INVALID_IMAGE)?;
    let expected = usize::from(decoded.width)
        * usize::from(decoded.height)
        * decoded.pixel_format.pixel_bytes();
    if pixels.len() != expected || expected == 0 || expected > MAX_DECODE_BYTES {
        return Err(INVALID_IMAGE);
    }
    Ok((u32::from(decoded.width), u32::from(decoded.height)))
}

fn decode_webp(bytes: &[u8]) -> Result<(u32, u32), &'static str> {
    let payload_size = bytes
        .get(4..8)
        .and_then(|size| size.try_into().ok())
        .map(u32::from_le_bytes);
    if payload_size.map(u64::from) != Some(bytes.len() as u64 - 8) {
        return Err(INVALID_IMAGE);
    }
    let mut decoder =
        image_webp::WebPDecoder::new(Cursor::new(bytes)).map_err(|_| INVALID_IMAGE)?;
    let (width, height) = decoder.dimensions();
    decoder.set_memory_limit(MAX_DECODE_BYTES);
    let frames = if decoder.is_animated() {
        decoder.num_frames()
    } else {
        1
    };
    check_dimensions(width, height, frames)?;
    let mut buffer = output_buffer(decoder.output_buffer_size())?;
    if decoder.is_animated() {
        for _ in 0..frames {
            decoder.read_frame(&mut buffer).map_err(|_| INVALID_IMAGE)?;
        }
    } else {
        decoder.read_image(&mut buffer).map_err(|_| INVALID_IMAGE)?;
    }
    Ok((width, height))
}
