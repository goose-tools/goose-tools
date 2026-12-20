/**
 * The wire format between the check Worker and the check page.
 *
 * The Workers Free plan allows 10 ms of CPU a request. Decoding a 2 MB page and writing it into
 * JSON would use most of that, so the Worker sends the bytes as fetched:
 *
 *   4 bytes   length of the header, big-endian
 *   header    UTF-8 JSON: { v: 1, parts: [Part, ...] }
 *   bodies    each part's body, in the order of `parts`, `size` bytes each
 *
 * A Part is { name, url, status, headers: [[name, value], ...], size, truncated, redirects }
 * or { name, url, error: { code, reason } } when it could not be fetched.
 *
 * Plain JavaScript, no dependencies. Runs in the Worker and in the browser.
 */

export const VERSION = 1;

/**
 * @typedef {object} PartHead
 * @property {string} name page, robots, sitemap, llms, or script.
 * @property {string} url The URL asked for, or the final URL after redirects.
 * @property {number} [status]
 * @property {[string, string][]} [headers]
 * @property {number} [size] Body bytes that follow in the frame.
 * @property {boolean} [truncated]
 * @property {string[]} [redirects]
 * @property {{code: string, reason: string}} [error]
 */

/**
 * Build a frame.
 * @param {{head: PartHead, body?: Uint8Array}[]} parts
 * @returns {Uint8Array}
 */
export function frame(parts) {
  const heads = parts.map(({ head, body }) => (head.error ? head : { ...head, size: body ? body.byteLength : 0 }));
  const header = new TextEncoder().encode(JSON.stringify({ v: VERSION, parts: heads }));
  const total = 4 + header.byteLength + parts.reduce((n, p) => n + (p.head.error || !p.body ? 0 : p.body.byteLength), 0);
  const out = new Uint8Array(total);
  new DataView(out.buffer).setUint32(0, header.byteLength);
  out.set(header, 4);
  let at = 4 + header.byteLength;
  for (const p of parts) {
    if (p.head.error || !p.body) continue;
    out.set(p.body, at);
    at += p.body.byteLength;
  }
  return out;
}

/**
 * @typedef {PartHead & {bytes: Uint8Array | null}} Part
 */

/**
 * Read a frame. Throws on anything malformed.
 * @param {ArrayBuffer | Uint8Array} input
 * @returns {Part[]}
 */
export function unframe(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < 4) throw new Error('frame: too short');
  const len = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
  if (4 + len > bytes.byteLength) throw new Error('frame: header runs past the end');
  const head = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(4, 4 + len)));
  if (!head || head.v !== VERSION || !Array.isArray(head.parts)) throw new Error('frame: unknown version');
  let at = 4 + len;
  /** @type {Part[]} */
  const out = [];
  for (const p of head.parts) {
    if (p.error) {
      out.push({ ...p, bytes: null });
      continue;
    }
    const size = Number(p.size);
    if (!Number.isInteger(size) || size < 0 || at + size > bytes.byteLength) throw new Error('frame: body runs past the end');
    out.push({ ...p, bytes: bytes.subarray(at, at + size) });
    at += size;
  }
  if (at !== bytes.byteLength) throw new Error('frame: extra bytes at the end');
  return out;
}

/**
 * A part's body as text. Invalid UTF-8 becomes U+FFFD, as a browser shows it.
 * @param {Part} part
 * @returns {string}
 */
export function text(part) {
  return part.bytes ? new TextDecoder('utf-8').decode(part.bytes) : '';
}
