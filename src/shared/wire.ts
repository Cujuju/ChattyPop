// The phone transport's codec (docs/plugin-architecture.md §5): JSON plus bytes and explicit undefined. Desktop IPC stays
// structured clone; what the phone may receive or send is typed to WireValue (pluginChannels.ts).

/** Bytes travel as `{ $u8: base64 }`: JSON has no binary. */
const BYTES_TAG = '$u8';
/** Undefined travels as `{ $void: true }`: JSON drops it from objects, nulls it in arrays and has no top-level form. */
const VOID_TAG = '$void';
/** Characters converted per String.fromCharCode call; stays under engines' argument-count limits. */
const BINARY_CHUNK = 0x8000;

/** Wire carries JSON, Uint8Array bytes and undefined, including nested values. Reserved $u8/$void object shapes decode as tags. */
export type WireValue = undefined | null | boolean | number | string | Uint8Array | readonly WireValue[] | { readonly [key: string]: WireValue };

/** WireChecked maps unsupported functions/classes/bigints/symbols/unknown to never while accepting interfaces without index signatures. */
export type Wire<T> = T extends undefined | void | null | boolean | number | string
  ? T
  : T extends Uint8Array
    ? T
    : T extends (...args: never[]) => unknown
      ? never
      : T extends object
        ? { [K in keyof T]: Wire<T[K]> }
        : never;

/** Whether every part of `T` is a WireValue. */
export type IsWire<T> = [T] extends [Wire<T>] ? true : false;

function toBase64(bytes: Uint8Array): string {
  const native = bytes as Uint8Array & { toBase64?(): string };
  if (typeof native.toBase64 === 'function') return native.toBase64();
  // Older WebKit needs a binary string.
  let s = '';
  for (let i = 0; i < bytes.length; i += BINARY_CHUNK) s += String.fromCharCode(...bytes.subarray(i, i + BINARY_CHUNK));
  return btoa(s);
}

function fromBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** A tag object: exactly one own key, `tag`. */
const tagged = (v: unknown, tag: string): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.hasOwn(v, tag) && Object.keys(v).length === 1;

/** `value` as the phone transport's text; decodeWire gives back an equal WireValue. */
export function encodeWire(value: unknown): string {
  // The holder's own value: JSON.stringify has already applied a Buffer's toJSON to `v`.
  return JSON.stringify(value, function (this: Record<string, unknown>, key: string, v: unknown) {
    const raw = this[key];
    if (raw instanceof Uint8Array) return { [BYTES_TAG]: toBase64(raw) };
    return v === undefined ? { [VOID_TAG]: true } : v;
  });
}

/** Only rewrites existing own properties of fresh JSON.parse output, including __proto__ and explicit undefined slots. */
function revive(v: unknown): WireValue {
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) v[i] = revive(v[i]);
    return v;
  }
  if (typeof v !== 'object' || v === null) return v as WireValue;
  if (tagged(v, BYTES_TAG) && typeof v[BYTES_TAG] === 'string') return fromBase64(v[BYTES_TAG]);
  if (tagged(v, VOID_TAG) && v[VOID_TAG] === true) return undefined;
  const record = v as Record<string, WireValue>;
  for (const key of Object.keys(record)) record[key] = revive(record[key]);
  return record;
}

/** The WireValue `text` encodes (an undefined element or property arrives present); throws on text that isn't JSON. */
export function decodeWire(text: string): WireValue {
  const value = JSON.parse(text) as WireValue;
  // A tag key can also contain JSON Unicode escapes.
  return text.includes(BYTES_TAG) || text.includes(VOID_TAG) || text.includes('\\u') ? revive(value) : value;
}
