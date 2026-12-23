// Texto de Claude: Markdown con fórmulas en LaTeX ($…$ y $$…$$) pintadas con KaTeX.
import ReactMarkdown from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkMath from 'remark-math'

const REMARK = [remarkMath]
const REHYPE = [[rehypeKatex, { throwOnError: false, strict: false }]] as never

export default function Markdown({ children, className = 'prose-read' }: { children: string; className?: string }) {
  return (
    <div className={className}>
      <ReactMarkdown remarkPlugins={REMARK} rehypePlugins={REHYPE}>
        {children}
      </ReactMarkdown>
    </div>
  )
}

/** Una fórmula suelta, en grande. */
export function Formula({ latex }: { latex: string }) {
  return <Markdown>{`$$\n${latex}\n$$`}</Markdown>
}
