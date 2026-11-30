export type BmEntry = {
  label: string
  addressEnd: number
  bitHigh?: number
  bitLow?: number
  values: Record<number, string>
  defaultMeaning?: string
  valueType: 'enum' | 'bcd' | 'ascii' | 'hex'
  bcdStep?: number
  bcdMin?: string
  bcdMax?: string
  hexMin?: string
  hexMax?: string
  sjis?: boolean
}
export type BmDefMap = Record<number, BmEntry[]>
export type FileBmParameterRow = {
  address: number
  addressHex: string
  addressLabel: string
  label: string
  valueText: string
  meaning: string
  valueKind: 'enum' | 'bcd' | 'bit' | 'ascii' | 'hex'
  isUndefined: boolean
  editTarget?: BmEditTarget
}

export type BmEditTarget = { address: number; entry: BmEntry; bytes: number[] }
export function parseBmDefText(text: string): BmDefMap {
  const result: BmDefMap = {}
  let currentAddr = -1
  let currentEntry: BmEntry | null = null
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('//')) continue
    // アドレスヘッダ行: [XXXX]:"ラベル" / [XXXX-YYYY]:"ラベル" / [XXXX<7-4>]:"ラベル"
    const headerMatch = line.match(/^\[([0-9A-Fa-f]+)(?:-([0-9A-Fa-f]+))?(?:<([0-7])(?:-([0-7]))?>)?\]:"(.+)"/)
    if (headerMatch) {
      currentAddr = parseInt(headerMatch[1], 16)
      const addressEnd = headerMatch[2] ? parseInt(headerMatch[2], 16) : currentAddr
      const rawBitHigh = headerMatch[3] !== undefined ? parseInt(headerMatch[3], 10) : undefined
      const rawBitLow = headerMatch[4] !== undefined ? parseInt(headerMatch[4], 10) : rawBitHigh
      currentEntry = {
        label: headerMatch[5],
        addressEnd,
        bitHigh: rawBitHigh !== undefined && rawBitLow !== undefined ? Math.max(rawBitHigh, rawBitLow) : undefined,
        bitLow: rawBitHigh !== undefined && rawBitLow !== undefined ? Math.min(rawBitHigh, rawBitLow) : undefined,
        values: {},
        valueType: 'enum',
      }
      if (!result[currentAddr]) {
        result[currentAddr] = []
      }
      result[currentAddr].push(currentEntry)
      continue
    }
    // 値行: HH:"意味" (カンマ区切り複数可) / 00-99:"BCD":1 / ASC(n)
    if (currentAddr >= 0 && currentEntry) {
      const defaultMatch = line.match(/^\*:"([^"]+)"$/)
      if (defaultMatch) {
        currentEntry.defaultMeaning = defaultMatch[1]
        continue
      }
      const bcdMatch = line.match(/^([0-9A-Fa-f]+)-([0-9A-Fa-f]+):"BCD":([0-9]+)$/)
      if (bcdMatch) {
        currentEntry.valueType = 'bcd'
        currentEntry.bcdStep = parseInt(bcdMatch[3], 10)
        currentEntry.bcdMin = bcdMatch[1]
        currentEntry.bcdMax = bcdMatch[2]
        continue
      }
      const asciiMatch = line.match(/^"?ASC(?:\(\d+\))?"?$/i)
      if (asciiMatch) {
        currentEntry.valueType = 'ascii'
        continue
      }
      const sjisMatch = line.match(/^"?SJIS(?:\(\d+\))?"?$/i)
      if (sjisMatch) {
        currentEntry.sjis = true
        currentEntry.valueType = 'ascii' // 現状は ASCII として扱う
        continue
      }
      const hexMatch = line.match(/^"?HEX"?$/i)
      if (hexMatch) {
        currentEntry.valueType = 'hex'
        continue
      }
      const hexRangeMatch = line.match(/^([0-9A-Fa-f]+)-([0-9A-Fa-f]+):"HEX":([0-9A-Fa-f]+)$/)
      if (hexRangeMatch) {
        currentEntry.valueType = 'hex'
        currentEntry.hexMin = hexRangeMatch[1]
        currentEntry.hexMax = hexRangeMatch[2]
        continue
      }
      const valueRegex = /([0-9A-Fa-f]+):"([^"]+)"/g
      let m
      while ((m = valueRegex.exec(line)) !== null) {
        currentEntry.values[parseInt(m[1], 16)] = m[2]
      }
    }
  }
  return result
}

function tryDecodeBcdBytes(bytes: number[]): string | null {
  let digits = ''
  for (const byte of bytes) {
    const high = (byte >> 4) & 0x0f
    const low = byte & 0x0f
    if (high > 9 || low > 9) {
      return null
    }
    digits += `${high}${low}`
  }
  return digits
}

function formatBmAddressLabel(entry: BmEntry, address: number): string {
  const start = address.toString(16).toUpperCase().padStart(4, '0')
  if (entry.bitHigh !== undefined && entry.bitLow !== undefined) {
    if (entry.bitHigh === entry.bitLow) {
      return `${start}<${entry.bitLow}>`
    }
    return `${start}<${entry.bitHigh}-${entry.bitLow}>`
  }
  if (entry.addressEnd !== address) {
    return `${start}-${entry.addressEnd.toString(16).toUpperCase().padStart(4, '0')}`
  }
  return start
}

function resolveBmEnumMeaning(entry: BmEntry, value: number): string | undefined {
  const meaning = entry.values[value]
  if (!meaning) return meaning

  const aliasMatch = meaning.match(/^([0-9A-Fa-f]+)と同じ$/)
  if (!aliasMatch) return meaning

  const aliasedMeaning = entry.values[parseInt(aliasMatch[1], 16)]
  return aliasedMeaning ?? meaning
}

function formatBmParameterValue(entry: BmEntry, bytes: number[]) {
  if (entry.bitHigh !== undefined && entry.bitLow !== undefined) {
    const rawByte = bytes[0]
    const bitWidth = entry.bitHigh - entry.bitLow + 1
    const bitMask = ((1 << bitWidth) - 1) << entry.bitLow
    const extracted = (rawByte & bitMask) >> entry.bitLow
    const rawByteHex = rawByte.toString(16).toUpperCase().padStart(2, '0')
    const extractedText = extracted.toString(16).toUpperCase()
    const displayText = `${extractedText} ${rawByteHex}`
    return {
      valueText: displayText,
      meaning: entry.values[extracted] ?? '未定義',
      summary: entry.values[extracted] ?? displayText,
      valueKind: 'bit' as const,
      isUndefined: entry.values[extracted] === undefined,
    }
  }

  if (entry.valueType === 'bcd') {
    const digits = tryDecodeBcdBytes(bytes) ?? bytes.map(byte => byte.toString(16).toUpperCase().padStart(2, '0')).join('')
    const specialMeaning = entry.values[parseInt(bytes.map(byte => byte.toString(16).padStart(2, '0')).join(''), 16)]
    return {
      valueText: digits,
      meaning: specialMeaning ?? `BCD:${entry.bcdStep ?? 1}単位`,
      summary: specialMeaning ?? digits,
      valueKind: 'bcd' as const,
      isUndefined: false,
    }
  }

  if (entry.valueType === 'ascii') {
    const text = bytes
      .map(b => (b >= 32 && b <= 126 ? String.fromCharCode(b) : ''))
      .join('')
      .trim()
    const hex = bytes.map(byte => byte.toString(16).toUpperCase().padStart(2, '0')).join('')
    return {
      valueText: text,
      meaning: hex,
      summary: text,
      valueKind: 'ascii' as const,
      isUndefined: false,
    }
  }

  if (entry.valueType === 'hex') {
    const hex = bytes.map(byte => byte.toString(16).toUpperCase().padStart(2, '0')).join(' ')
    const dec = bytes.map(byte => byte.toString(10)).join(' ')
    const specialMeaning = entry.values[parseInt(hex.replace(/ /g, ''), 16)]
    return {
      valueText: hex,
      meaning: specialMeaning ?? dec,
      summary: specialMeaning ?? hex,
      valueKind: 'hex' as const,
      isUndefined: false,
    }
  }

  const valueHex = bytes.map(byte => byte.toString(16).toUpperCase().padStart(2, '0')).join('')
  const value = parseInt(valueHex, 16)
  const meaning = resolveBmEnumMeaning(entry, value) ?? entry.defaultMeaning ?? '未定義'
  return {
    valueText: valueHex,
    meaning,
    summary: meaning !== '未定義' ? meaning : valueHex,
    valueKind: 'enum' as const,
    isUndefined: meaning === '未定義',
  }
}

export function createFileBmParameterRows(bytes: number[], defMap: BmDefMap): FileBmParameterRow[] {
  if (!defMap) return []

  const addresses = Object.keys(defMap).map(Number).sort((left, right) => left - right)
  return addresses.flatMap(address =>
    defMap[address]
      .filter(entry => entry.addressEnd < bytes.length)
      .map(entry => {
        const rawBytes = bytes.slice(address, entry.addressEnd + 1)
        const formatted = formatBmParameterValue(entry, rawBytes)
        return {
          address,
          editTarget: { address, entry, bytes: rawBytes },
          addressHex: address.toString(16).toUpperCase().padStart(4, '0'),
          addressLabel: formatBmAddressLabel(entry, address),
          label: entry.label,
          valueText: formatted.valueText,
          meaning: formatted.meaning,
          valueKind: formatted.valueKind,
          isUndefined: formatted.isUndefined,
        }
      })
  )
}

