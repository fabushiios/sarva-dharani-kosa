/**
 * src/core/share/zipArchive.ts
 *
 * Minimal, zero-dependency PKZIP (STORE / method 0, UTF-8 EFS) archive builder.
 * PNG files are already deflate-compressed, so STORE yields fast, lossless,
 * universal .zip downloads compatible with macOS, Windows, iOS Files, Android,
 * and standard unzip tools without bloating the frontend bundle.
 */

export interface ZipInputFile {
  name: string;
  data: Uint8Array;
  lastModified?: Date;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function encodeDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = date.getSeconds();

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | ((seconds >> 1) & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

function sanitizeZipEntryPath(rawName: string): string {
  const normalized = String(rawName ?? '')
    .replace(/\\/g, '/')
    .replace(/[\u0000-\u001f\u007f]/g, '');
  const parts = normalized
    .split('/')
    .map((seg) => seg.trim())
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..');
  return parts.length > 0 ? parts.join('/') : 'file.bin';
}

function deduplicateZipEntryPath(pathStr: string, seen: Set<string>): string {
  const lowerKey = pathStr.toLowerCase();
  if (!seen.has(lowerKey)) {
    seen.add(lowerKey);
    return pathStr;
  }
  const slashIdx = pathStr.lastIndexOf('/');
  const dir = slashIdx >= 0 ? pathStr.slice(0, slashIdx + 1) : '';
  const base = slashIdx >= 0 ? pathStr.slice(slashIdx + 1) : pathStr;
  const dotIdx = base.lastIndexOf('.');
  const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
  const ext = dotIdx > 0 ? base.slice(dotIdx) : '';
  let counter = 2;
  while (true) {
    const candidate = `${dir}${stem}_${counter}${ext}`;
    if (!seen.has(candidate.toLowerCase())) {
      seen.add(candidate.toLowerCase());
      return candidate;
    }
    counter++;
  }
}

/**
 * Builds an uncompressed (STORE) PKZIP archive with UTF-8 filenames (EFS bit 11).
 */
export function buildStoreZip(files: ZipInputFile[]): Uint8Array {
  const encoder = new TextEncoder();
  const now = new Date();

  interface PreparedEntry {
    nameBytes: Uint8Array;
    data: Uint8Array;
    crc32: number;
    dosTime: number;
    dosDate: number;
    localOffset: number;
  }

  const entries: PreparedEntry[] = [];
  const seenPaths = new Set<string>();
  let localSectionSize = 0;
  let centralSectionSize = 0;

  for (const f of files) {
    const cleanName = deduplicateZipEntryPath(sanitizeZipEntryPath(f.name), seenPaths);
    const nameBytes = encoder.encode(cleanName);
    const dateVal =
      f.lastModified instanceof Date && !Number.isNaN(f.lastModified.getTime())
        ? f.lastModified
        : now;
    const { dosTime, dosDate } = encodeDosDateTime(dateVal);
    const crc32 = computeCrc32(f.data);

    entries.push({
      nameBytes,
      data: f.data,
      crc32,
      dosTime,
      dosDate,
      localOffset: localSectionSize,
    });

    localSectionSize += 30 + nameBytes.length + f.data.byteLength;
    centralSectionSize += 46 + nameBytes.length;
  }

  const totalSize = localSectionSize + centralSectionSize + 22;
  const output = new Uint8Array(totalSize);
  const view = new DataView(output.buffer);

  // 1. Local file headers + file data
  let offset = 0;
  for (const entry of entries) {
    view.setUint32(offset, 0x04034b50, true); // Local file header signature
    view.setUint16(offset + 4, 20, true); // Version needed to extract (2.0)
    view.setUint16(offset + 6, 0x0800, true); // General purpose bit flag (UTF-8)
    view.setUint16(offset + 8, 0, true); // Compression method (0 = STORE)
    view.setUint16(offset + 10, entry.dosTime, true);
    view.setUint16(offset + 12, entry.dosDate, true);
    view.setUint32(offset + 14, entry.crc32, true);
    view.setUint32(offset + 18, entry.data.byteLength, true);
    view.setUint32(offset + 22, entry.data.byteLength, true);
    view.setUint16(offset + 26, entry.nameBytes.length, true);
    view.setUint16(offset + 28, 0, true); // Extra field length
    offset += 30;

    output.set(entry.nameBytes, offset);
    offset += entry.nameBytes.length;

    output.set(entry.data, offset);
    offset += entry.data.byteLength;
  }

  // 2. Central directory file headers
  const centralDirOffset = offset;
  for (const entry of entries) {
    view.setUint32(offset, 0x02014b50, true); // Central file header signature
    view.setUint16(offset + 4, 0x0314, true); // Version made by (Unix, ZIP 2.0)
    view.setUint16(offset + 6, 20, true); // Version needed to extract
    view.setUint16(offset + 8, 0x0800, true); // UTF-8 filename flag
    view.setUint16(offset + 10, 0, true); // STORE
    view.setUint16(offset + 12, entry.dosTime, true);
    view.setUint16(offset + 14, entry.dosDate, true);
    view.setUint32(offset + 16, entry.crc32, true);
    view.setUint32(offset + 20, entry.data.byteLength, true);
    view.setUint32(offset + 24, entry.data.byteLength, true);
    view.setUint16(offset + 28, entry.nameBytes.length, true);
    view.setUint16(offset + 30, 0, true); // Extra length
    view.setUint16(offset + 32, 0, true); // Comment length
    view.setUint16(offset + 34, 0, true); // Disk number start
    view.setUint16(offset + 36, 0, true); // Internal file attributes
    view.setUint32(offset + 38, (0o100644 << 16) >>> 0, true); // External file attrs (-rw-r--r--)
    view.setUint32(offset + 42, entry.localOffset, true);
    offset += 46;

    output.set(entry.nameBytes, offset);
    offset += entry.nameBytes.length;
  }

  // 3. End of central directory record
  view.setUint32(offset, 0x06054b50, true); // EOCD signature
  view.setUint16(offset + 4, 0, true); // Disk number
  view.setUint16(offset + 6, 0, true); // Disk with CD
  view.setUint16(offset + 8, entries.length, true); // Entries on disk
  view.setUint16(offset + 10, entries.length, true); // Total entries
  view.setUint32(offset + 12, centralSectionSize, true);
  view.setUint32(offset + 16, centralDirOffset, true);
  view.setUint16(offset + 20, 0, true); // Archive comment length

  return output;
}

export function buildStoreZipBlob(files: ZipInputFile[]): Blob {
  const bytes = buildStoreZip(files);
  return new Blob([bytes as BlobPart], { type: 'application/zip' });
}
