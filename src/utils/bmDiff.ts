/** Compare an entire field, or only its defined bits. Missing bytes differ. */
export function bmFieldDiffers(left: readonly number[], right: readonly number[], bitLow?: number, bitHigh?: number): boolean {
  if (left.length !== right.length) return true
  if (bitLow !== undefined && bitHigh !== undefined && left.length) {
    const mask = ((1 << (bitHigh - bitLow + 1)) - 1) << bitLow
    return (left[0] & mask) !== (right[0] & mask)
  }
  return left.some((value, index) => value !== right[index])
}
