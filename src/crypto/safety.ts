import { sha256 } from '@noble/hashes/sha2.js'

import { utf8Encode } from './encoding'

const SAFETY_CONTEXT = 'gt-remote-safety-v1'
const SAFETY_DIGITS = 20
const SAFETY_BYTES = 12

function toDecimal(bytes: Uint8Array): string {
  const digits: number[] = []
  for (let i = 0; i < SAFETY_BYTES; i += 1) {
    let carry = bytes[i]
    for (let d = 0; d < digits.length; d += 1) {
      const value = digits[d] * 256 + carry
      digits[d] = value % 10
      carry = (value - digits[d]) / 10
    }
    while (carry > 0) {
      digits.push(carry % 10)
      carry = (carry - (carry % 10)) / 10
    }
  }
  let decimal = ''
  for (let i = digits.length - 1; i >= 0; i -= 1) decimal += String(digits[i])
  return decimal.length === 0 ? '0' : decimal
}

export function safetyNumber(first: string, second: string): string {
  if (typeof first !== 'string' || typeof second !== 'string' || first.length === 0 || second.length === 0) {
    throw new TypeError('safetyNumber: expected two non-empty strings')
  }
  const ordered = first <= second ? [first, second] : [second, first]
  const digest = sha256(utf8Encode(`${SAFETY_CONTEXT}|${ordered[0]}|${ordered[1]}`))
  const decimal = toDecimal(digest).slice(-SAFETY_DIGITS).padStart(SAFETY_DIGITS, '0')
  return [decimal.slice(0, 5), decimal.slice(5, 10), decimal.slice(10, 15), decimal.slice(15, 20)].join(' ')
}
