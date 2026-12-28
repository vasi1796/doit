/**
 * Lightweight inline markdown renderer for task titles.
 * Supports: **bold**, *italic*, ~~strikethrough~~, `inline code`.
 * No block-level elements — titles are single-line.
 */

import { memo } from 'react'
import { UI } from '../../constants'
import { parseInlineMarkdown } from './parseInlineMarkdown'

interface InlineMarkdownProps {
  text: string
  className?: string
}

export const InlineMarkdown = memo(function InlineMarkdown({ text, className }: InlineMarkdownProps) {
  const segments = parseInlineMarkdown(text)

  if (segments.length === 1 && !segments[0].bold && !segments[0].italic && !segments[0].strike && !segments[0].code) {
    return <span className={className}>{text}</span>
  }

  return (
    <span className={className}>
      {segments.map((seg, i) => {
        let el: React.ReactNode = seg.text
        if (seg.code) el = <code key={i} className="text-[0.9em] rounded px-1 font-mono" style={{ backgroundColor: UI.codeBg }}>{seg.text}</code>
        else {
          if (seg.bold) el = <strong key={`b${i}`}>{el}</strong>
          if (seg.italic) el = <em key={`i${i}`}>{el}</em>
          if (seg.strike) el = <s key={`s${i}`}>{el}</s>
        }
        return <span key={i}>{el}</span>
      })}
    </span>
  )
})
