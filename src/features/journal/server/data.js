export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const maxSource = 160 * 1024;
export const maxImage = 640 * 1024;
export const maxBackup = 16 * 1024 * 1024;
export const isoDate = (value) =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value.slice(0, 10);

export function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export async function readBytes(request, limit) {
  const reader = request.body?.getReader();
  if (!reader) fail(400, '请求内容为空');
  const chunks = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) {
      await reader.cancel();
      fail(413, '文件过大');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

export async function readJSON(request, limit = maxSource + 4096) {
  if (request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json') fail(415, '需要 JSON 请求');
  const bytes = await readBytes(request, limit);
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    fail(400, 'JSON 格式无效');
  }
}

const crcTable = new Uint32Array(256).map((_, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  return crc >>> 0;
});

function chunkCRC(bytes, start, end) {
  let crc = 0xffffffff;
  for (let index = start; index < end; index++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[index]) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

export function imageFormat(bytes) {
  const at = (offset, ...signature) => signature.every((byte, index) => bytes[offset + index] === byte);
  const info = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const safe = (width, height) => width > 0 && height > 0 && width <= 4096 && height <= 4096 && width * height <= 12000000;
  if (bytes.length >= 33 && at(0, 137, 80, 78, 71, 13, 10, 26, 10) && at(12, 73, 72, 68, 82)) {
    if (info.getUint32(8) !== 13 || !safe(info.getUint32(16), info.getUint32(20))) return '';
    let data = false;
    for (let offset = 8; offset + 12 <= bytes.length; ) {
      const payload = info.getUint32(offset);
      const end = offset + 12 + payload;
      if (end > bytes.length || chunkCRC(bytes, offset + 4, end - 4) !== info.getUint32(end - 4)) return '';
      if (at(offset + 4, 73, 68, 65, 84) && payload) data = true;
      if (at(offset + 4, 73, 69, 78, 68)) return data && !payload && end === bytes.length ? 'png' : '';
      offset = end;
    }
    return '';
  }
  if (bytes.length >= 30 && at(0, 82, 73, 70, 70) && at(8, 87, 69, 66, 80)) {
    if (info.getUint32(4, true) + 8 !== bytes.length || info.getUint32(16, true) + 20 > bytes.length) return '';
    if (at(12, 86, 80, 56, 88) && bytes.length < 38) return '';
    const little24 = (offset) => info.getUint16(offset, true) | (bytes[offset + 2] << 16);
    let valid = false;
    if (at(12, 86, 80, 56, 88)) valid = safe(1 + little24(24), 1 + little24(27));
    if (at(12, 86, 80, 56, 76) && bytes[20] === 47) {
      const bits = info.getUint32(21, true);
      valid = safe(1 + (bits & 16383), 1 + ((bits >>> 14) & 16383));
    }
    if (at(12, 86, 80, 56, 32) && at(23, 157, 1, 42)) {
      valid = safe(info.getUint16(26, true) & 16383, info.getUint16(28, true) & 16383);
    }
    return valid ? 'webp' : '';
  }
  if (at(0, 255, 216) && at(bytes.length - 2, 255, 217)) {
    for (let pos = 2; pos + 8 < bytes.length; ) {
      if (bytes[pos++] !== 255) break;
      while (bytes[pos] === 255) pos++;
      const marker = bytes[pos++];
      if (pos + 8 >= bytes.length || marker === 218 || marker === 217) break;
      const length = info.getUint16(pos);
      if (length < 2 || pos + length > bytes.length) break;
      if (marker >= 192 && marker <= 207 && ![196, 200, 204].includes(marker) && length >= 8) {
        return safe(info.getUint16(pos + 5), info.getUint16(pos + 3)) ? 'jpg' : '';
      }
      pos += length;
    }
  }
  return '';
}

export const mime = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
export const encode = (value) => {
  if (typeof value.toBase64 === 'function') return value.toBase64();
  let raw = '';
  for (let i = 0; i < value.length; i += 8192) raw += String.fromCharCode(...value.subarray(i, i + 8192));
  return btoa(raw);
};
export const decode = (value) => {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(value);
  const raw = atob(value);
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index++) bytes[index] = raw.charCodeAt(index);
  return bytes;
};
export const change = (res) => !!res.meta.changes;

export function entryInput(input) {
  return (
    input && typeof input.source === 'string' && input.source.length <= maxSource && ['draft', 'private'].includes(input.mode)
  );
}
