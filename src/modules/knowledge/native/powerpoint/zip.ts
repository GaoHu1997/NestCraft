const MAX_ENTRIES = 50_000;
const MAX_TOTAL_BYTES = 1_024 * 1_024 * 1_024;
const MAX_ENTRY_BYTES = 384 * 1_024 * 1_024;
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const utf8 = new TextEncoder();

type ZipEntry = {
  name: string;
  nameBytes: Uint8Array;
  central: Uint8Array;
  localOffset: number;
  compressedSize: number;
  uncompressedSize: number;
  method: number;
  flags: number;
  crc: number;
  modifiedTime: number;
  modifiedDate: number;
  localExtra: Uint8Array;
  rawLocal: Uint8Array;
};

const u16 = (view: DataView, offset: number) => view.getUint16(offset, true);
const u32 = (view: DataView, offset: number) => view.getUint32(offset, true);
const put16 = (view: DataView, offset: number, value: number) => view.setUint16(offset, value, true);
const put32 = (view: DataView, offset: number, value: number) => view.setUint32(offset, value, true);

function join(parts: Uint8Array[]): Uint8Array {
  const size = parts.reduce((total, part) => total + part.byteLength, 0);
  if (size > MAX_TOTAL_BYTES) throw new Error('PPTX_PACKAGE_TOO_LARGE');
  const result = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.byteLength;
  }
  return result;
}

function decodeName(bytes: Uint8Array, utf8Name: boolean): string {
  return new TextDecoder(utf8Name ? 'utf-8' : 'windows-1252', { fatal: true }).decode(bytes);
}

function safeName(name: string): boolean {
  if (!name || name.startsWith('/') || name.includes('\\') || name.includes('\0')) return false;
  const components = name.split('/');
  return !components.some(component => component === '..' || component === '.');
}

function findDirectory(bytes: Uint8Array): { offset: number; end: number; count: number; commentOffset: number; commentLength: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const min = Math.max(0, bytes.length - 65_557);
  for (let at = bytes.length - 22; at >= min; at--) {
    if (u32(view, at) !== 0x06054b50) continue;
    const commentLength = u16(view, at + 20);
    if (at + 22 + commentLength !== bytes.length) continue;
    if (u16(view, at + 4) !== 0 || u16(view, at + 6) !== 0) throw new Error('PPTX_MULTIDISK_ARCHIVE_UNSUPPORTED');
    const count = u16(view, at + 10);
    const countOnDisk = u16(view, at + 8);
    if (count !== countOnDisk || count === 0xffff) throw new Error('PPTX_ZIP64_ARCHIVE_UNSUPPORTED');
    const offset = u32(view, at + 16);
    if (offset + u32(view, at + 12) !== at) throw new Error('PPTX_ZIP_DIRECTORY_INVALID');
    return { offset, end: at, count, commentOffset: at + 22, commentLength };
  }
  throw new Error('PPTX_ZIP_DIRECTORY_INVALID');
}

const crcTable = Uint32Array.from({ length: 256 }, (_, ordinal) => {
  let value = ordinal;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (0xedb88320 & -(value & 1));
  return value;
});

function checksum32(bytes: Uint8Array): number {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value = (value >>> 8) ^ crcTable[(value ^ byte) & 255];
  }
  return (value ^ 0xffffffff) >>> 0;
}

async function transformRaw(bytes: Uint8Array, mode: 'inflate' | 'deflate', limit: number): Promise<Uint8Array> {
  const FormatStream = mode === 'inflate' ? DecompressionStream : CompressionStream;
  let stream: CompressionStream | DecompressionStream;
  try {
    stream = new FormatStream('deflate-raw' as CompressionFormat);
  } catch {
    throw new Error('PPTX_DEFLATE_RAW_UNAVAILABLE');
  }
  const writer = stream.writable.getWriter();
  const write = writer.write(bytes.slice());
  const output = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const read = (async () => {
    for (;;) {
      const part = await output.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) {
        await output.cancel('PPTX_ENTRY_TOO_LARGE');
        throw new Error('PPTX_ENTRY_TOO_LARGE');
      }
      chunks.push(part.value);
    }
  })();
  await Promise.all([write, read, writer.close()]);
  return join(chunks);
}

function localRecord(entry: ZipEntry, body: Uint8Array, originalSize: number, crc: number): Uint8Array {
  const record = new Uint8Array(30 + entry.nameBytes.length + entry.localExtra.length + body.length);
  const view = new DataView(record.buffer);
  put32(view, 0, 0x04034b50);
  put16(view, 4, 20);
  put16(view, 6, entry.flags & ~0x0008);
  put16(view, 8, 8);
  put16(view, 10, entry.modifiedTime);
  put16(view, 12, entry.modifiedDate);
  put32(view, 14, crc);
  put32(view, 18, body.length);
  put32(view, 22, originalSize);
  put16(view, 26, entry.nameBytes.length);
  put16(view, 28, entry.localExtra.length);
  record.set(entry.nameBytes, 30);
  record.set(entry.localExtra, 30 + entry.nameBytes.length);
  record.set(body, 30 + entry.nameBytes.length + entry.localExtra.length);
  return record;
}

export class NativeZip {
  private readonly source: Uint8Array;
  private readonly entries: ZipEntry[];
  private readonly byName: Map<string, ZipEntry>;
  private readonly changed = new Map<string, Uint8Array>();
  private readonly archiveComment: Uint8Array;

  private constructor(source: Uint8Array, entries: ZipEntry[], comment: Uint8Array) {
    this.source = source;
    this.entries = entries;
    this.byName = new Map(entries.map(entry => [entry.name, entry]));
    this.archiveComment = comment;
  }

  static open(source: Uint8Array): NativeZip {
    if (source.length > MAX_TOTAL_BYTES) throw new Error('PPTX_PACKAGE_TOO_LARGE');
    const bytes = new Uint8Array(source);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const directory = findDirectory(bytes);
    if (directory.count > MAX_ENTRIES) throw new Error('PPTX_ENTRY_COUNT_LIMIT');
    const entries: ZipEntry[] = [];
    const names = new Set<string>();
    let offset = directory.offset;
    let uncompressedTotal = 0;
    for (let index = 0; index < directory.count; index++) {
      if (offset + 46 > bytes.length || u32(view, offset) !== 0x02014b50) throw new Error('PPTX_ZIP_DIRECTORY_INVALID');
      const nameLength = u16(view, offset + 28);
      const extraLength = u16(view, offset + 30);
      const commentLength = u16(view, offset + 32);
      const recordEnd = offset + 46 + nameLength + extraLength + commentLength;
      if (recordEnd > bytes.length) throw new Error('PPTX_ZIP_DIRECTORY_INVALID');
      const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameLength);
      const name = decodeName(nameBytes, Boolean(u16(view, offset + 8) & 0x0800));
      if (!safeName(name) || names.has(name)) throw new Error('PPTX_ZIP_PATH_OR_DUPLICATE_ENTRY');
      names.add(name);
      const flags = u16(view, offset + 8);
      const method = u16(view, offset + 10);
      const crc = u32(view, offset + 16);
      const compressedSize = u32(view, offset + 20);
      const uncompressedSize = u32(view, offset + 24);
      const localOffset = u32(view, offset + 42);
      if (flags & 0x0041) throw new Error('PPTX_ENCRYPTED_ENTRY_UNSUPPORTED');
      if (method !== 0 && method !== 8) throw new Error('PPTX_COMPRESSION_UNSUPPORTED');
      if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) throw new Error('PPTX_ZIP64_ARCHIVE_UNSUPPORTED');
      if (uncompressedSize > MAX_ENTRY_BYTES) throw new Error('PPTX_ENTRY_TOO_LARGE');
      uncompressedTotal += uncompressedSize;
      if (uncompressedTotal > MAX_TOTAL_BYTES) throw new Error('PPTX_TOTAL_UNCOMPRESSED_LIMIT');
      const localHeaderEnd = localOffset + 30;
      if (localHeaderEnd > bytes.length || u32(view, localOffset) !== 0x04034b50) throw new Error('PPTX_LOCAL_HEADER_INVALID');
      const localNameLength = u16(view, localOffset + 26);
      const localExtraLength = u16(view, localOffset + 28);
      const dataStart = localHeaderEnd + localNameLength + localExtraLength;
      const dataEnd = dataStart + compressedSize;
      let end = dataEnd;
      if (flags & 0x0008) {
        if (u32(view, dataEnd) === 0x08074b50) end += 16;
        else end += 12;
      }
      if (dataEnd > bytes.length || end > directory.offset || nameLength !== localNameLength
        || !nameBytes.every((value, index) => value === bytes[localHeaderEnd + index])
        || u16(view, localOffset + 8) !== method || u16(view, localOffset + 6) !== flags
        || (!(flags & 8) && (u32(view, localOffset + 14) !== crc || u32(view, localOffset + 18) !== compressedSize || u32(view, localOffset + 22) !== uncompressedSize))) throw new Error('PPTX_LOCAL_ENTRY_INVALID');
      entries.push({
        name,
        nameBytes,
        central: bytes.subarray(offset, recordEnd),
        localOffset,
        compressedSize,
        uncompressedSize,
        method,
        flags,
        crc,
        modifiedTime: u16(view, offset + 12),
        modifiedDate: u16(view, offset + 14),
        localExtra: bytes.subarray(localHeaderEnd + localNameLength, dataStart),
        rawLocal: bytes.subarray(localOffset, end),
      });
      offset = recordEnd;
    }
    if (offset !== directory.end) throw new Error('PPTX_ZIP_DIRECTORY_INVALID');
    const ordered = [...entries].sort((left, right) => left.localOffset - right.localOffset);
    if (ordered.some((entry, index) => index > 0 && ordered[index - 1].localOffset + ordered[index - 1].rawLocal.length > entry.localOffset)) throw new Error('PPTX_OVERLAPPING_ZIP_ENTRIES');
    const comment = bytes.subarray(directory.commentOffset, directory.commentOffset + directory.commentLength);
    return new NativeZip(bytes, entries, comment);
  }

  has(name: string): boolean {
    return this.byName.has(name);
  }

  names(): string[] {
    return this.entries.map(entry => entry.name);
  }

  async read(name: string, limit = MAX_ENTRY_BYTES): Promise<Uint8Array> {
    const changed = this.changed.get(name);
    if (changed) return changed.slice();
    const entry = this.byName.get(name);
    if (!entry) throw new Error(`PPTX_PART_MISSING:${name}`);
    if (entry.uncompressedSize > limit) throw new Error(`PPTX_ENTRY_TOO_LARGE:${name}`);
    const view = new DataView(this.source.buffer, this.source.byteOffset, this.source.byteLength);
    const header = entry.localOffset;
    const dataOffset = header + 30 + u16(view, header + 26) + u16(view, header + 28);
    const packed = this.source.subarray(dataOffset, dataOffset + entry.compressedSize);
    const unpacked = entry.method === 0 ? packed.slice() : await transformRaw(packed, 'inflate', entry.uncompressedSize);
    if (unpacked.length !== entry.uncompressedSize || checksum32(unpacked) !== entry.crc) throw new Error(`PPTX_PART_CHECKSUM_INVALID:${name}`);
    return unpacked;
  }

  set(name: string, bytes: Uint8Array): void {
    if (!this.byName.has(name)) throw new Error(`PPTX_PART_MISSING:${name}`);
    if (bytes.byteLength > MAX_ENTRY_BYTES) throw new Error('PPTX_ENTRY_TOO_LARGE');
    this.changed.set(name, bytes.slice());
  }

  async write(): Promise<Uint8Array> {
    if (!this.changed.size) return this.source.slice();
    const localParts: Uint8Array[] = [];
    const replacements = new Map<string, { crc: number; compressedSize: number; size: number }>();
    const positions = new Map<string, number>();
    let localOffset = 0;
    const localEntries = [...this.entries].sort((left, right) => left.localOffset - right.localOffset);
    for (const entry of localEntries) {
      positions.set(entry.name, localOffset);
      const changed = this.changed.get(entry.name);
      if (!changed) {
        localParts.push(entry.rawLocal);
        localOffset += entry.rawLocal.length;
        continue;
      }
      const packed = await transformRaw(changed, 'deflate', MAX_ENTRY_BYTES);
      const crc = checksum32(changed);
      const record = localRecord(entry, packed, changed.length, crc);
      replacements.set(entry.name, {
        crc,
        compressedSize: packed.length,
        size: changed.length,
      });
      localParts.push(record);
      localOffset += record.length;
    }
    if (localOffset > 0xffffffff) throw new Error('PPTX_ZIP64_ARCHIVE_UNSUPPORTED');
    const centralParts: Uint8Array[] = [];
    let centralSize = 0;
    for (const entry of this.entries) {
      const replacement = replacements.get(entry.name);
      const central = entry.central.slice();
      const view = new DataView(central.buffer, central.byteOffset, central.byteLength);
      put32(view, 42, positions.get(entry.name)!);
      if (replacement) {
        put16(view, 8, u16(view, 8) & ~0x0008);
        put16(view, 10, 8);
        put32(view, 16, replacement.crc);
        put32(view, 20, replacement.compressedSize);
        put32(view, 24, replacement.size);
      }
      centralParts.push(central);
      centralSize += central.length;
    }
    if (centralSize > 0xffffffff) throw new Error('PPTX_ZIP64_ARCHIVE_UNSUPPORTED');
    const footer = new Uint8Array(22 + this.archiveComment.length);
    const view = new DataView(footer.buffer);
    put32(view, 0, 0x06054b50);
    put16(view, 4, 0);
    put16(view, 6, 0);
    put16(view, 8, this.entries.length);
    put16(view, 10, this.entries.length);
    put32(view, 12, centralSize);
    put32(view, 16, localOffset);
    put16(view, 20, this.archiveComment.length);
    footer.set(this.archiveComment, 22);
    return join([...localParts, ...centralParts, footer]);
  }
}

export function utf8Part(bytes: Uint8Array): string {
  return UTF8.decode(bytes);
}

export function encodeUtf8(value: string): Uint8Array {
  return utf8.encode(value);
}
