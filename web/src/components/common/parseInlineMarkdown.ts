interface Segment {
  text: string
  bold?: boolean
  italic?: boolean
  strike?: boolean
  code?: boolean
}

export function parseInlineMarkdown(text: string): Segment[] {
  const segments: Segment[] = []
  // Match: `code`, **bold**, *italic*, ~~strike~~
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|~~[^~]+~~)/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ text: text.slice(lastIndex, match.index) })
    }

    const raw = match[0]
    if (raw.startsWith('`')) {
      segments.push({ text: raw.slice(1, -1), code: true })
    } else if (raw.startsWith('**')) {
      segments.push({ text: raw.slice(2, -2), bold: true })
    } else if (raw.startsWith('~~')) {
      segments.push({ text: raw.slice(2, -2), strike: true })
    } else if (raw.startsWith('*')) {
      segments.push({ text: raw.slice(1, -1), italic: true })
    }

    lastIndex = match.index + raw.length
  }

  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex) })
  }

  if (segments.length === 0) {
    segments.push({ text })
  }

  return segments
}
