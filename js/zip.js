// A zip file made in the browser, for a list's GPX files
// (js/listexport.js): no library, as this is all a zip needs. Each file is
// compressed where the browser can (GPX shrinks to about a sixth),
// otherwise kept as it is, which every unzipper reads too.

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// bytes compressed, or null in a browser without deflate-raw (Safari before 16.4).
async function deflate(bytes) {
  let squeeze;
  try {
    squeeze = new CompressionStream("deflate-raw");
  } catch {
    return null;
  }
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(squeeze)).arrayBuffer());
}

// fields: [size in bytes (2 or 4), value], little-endian, as zip headers are.
function header(fields) {
  const view = new DataView(new ArrayBuffer(fields.reduce((n, [size]) => n + size, 0)));
  let at = 0;
  for (const [size, value] of fields) {
    if (size === 2) view.setUint16(at, value, true);
    else view.setUint32(at, value, true);
    at += size;
  }
  return view.buffer;
}

const VERSION = 20; // 2.0: what compressed files need
const UTF8_NAMES = 0x0800;

// files: [{ name, text }], each name different; when: the time they're
// marked with. Resolves to the zip, a Blob.
export async function makeZip(files, when = new Date()) {
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const day = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const utf8 = new TextEncoder();
  const parts = [], directory = [];
  let at = 0, directorySize = 0;
  for (const file of files) {
    const name = utf8.encode(file.name), bytes = utf8.encode(file.text);
    const packed = await deflate(bytes);
    const smaller = packed && packed.length < bytes.length;
    const data = smaller ? packed : bytes;
    // the same in the file's own header and in the directory at the end
    const about = [[2, VERSION], [2, UTF8_NAMES], [2, smaller ? 8 : 0], [2, time], [2, day],
      [4, crc32(bytes)], [4, data.length], [4, bytes.length], [2, name.length], [2, 0]];
    const local = header([[4, 0x04034b50], ...about]);
    const entry = header([[4, 0x02014b50], [2, VERSION], ...about, [2, 0], [2, 0], [2, 0], [4, 0], [4, at]]);
    parts.push(local, name, data);
    directory.push(entry, name);
    at += local.byteLength + name.length + data.length;
    directorySize += entry.byteLength + name.length;
  }
  const end = header([[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, directorySize], [4, at], [2, 0]]);
  return new Blob([...parts, ...directory, end], { type: "application/zip" });
}
