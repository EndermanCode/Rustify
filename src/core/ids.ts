// Spotify writes the same 128-bit id in two ways: 22 base-62 characters in uris and links,
// 32 hex digits ("gid") in its metadata service.

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'

/** `4uLU6hMCjMI75M1A2tKUQC` → 32 hex digits, or null if it is not a valid id. */
export function idToHex(id: string): string | null {
  if (id.length !== 22) return null
  let value = 0n
  for (const char of id) {
    const digit = ALPHABET.indexOf(char)
    if (digit < 0) return null
    value = value * 62n + BigInt(digit)
  }
  const hex = value.toString(16)
  return hex.length > 32 ? null : hex.padStart(32, '0')
}

/** 32 hex digits → the 22-character id, or null if it is not valid hex. */
export function hexToId(hex: string): string | null {
  if (!/^[0-9a-f]{32}$/i.test(hex)) return null
  let value = BigInt('0x' + hex)
  let id = ''
  while (value > 0n) {
    id = ALPHABET[Number(value % 62n)] + id
    value /= 62n
  }
  return id.padStart(22, '0')
}
