// Markdown → Word con la librería `docx` (MIT). Se carga solo al exportar.
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  LevelFormat,
  Packer,
  Paragraph,
  TextRun,
  type IParagraphOptions,
  type IRunOptions,
  type ParagraphChild,
} from 'docx';
import type { BlockContent, DefinitionContent, PhrasingContent, RootContent } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';

type Block = RootContent | BlockContent | DefinitionContent;
const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];

function inline(nodes: PhrasingContent[], style: IRunOptions = {}): ParagraphChild[] {
  return nodes.flatMap((n): ParagraphChild[] => {
    switch (n.type) {
      case 'text':
        // Un Intro suelto se ve como otra línea al escribir: también en Word.
        return n.value.split('\n').map((t, i) => new TextRun({ ...style, text: t, ...(i ? { break: 1 } : {}) }));
      case 'strong':
        return inline(n.children, { ...style, bold: true });
      case 'emphasis':
        return inline(n.children, { ...style, italics: true });
      case 'inlineCode':
        return [new TextRun({ ...style, text: n.value, font: 'Consolas' })];
      case 'break':
        return [new TextRun({ ...style, break: 1 })];
      case 'link':
        return /^(https?:|mailto:)/i.test(n.url)
          ? [new ExternalHyperlink({ link: n.url, children: inline(n.children, { ...style, style: 'Hyperlink' }) })]
          : inline(n.children, style);
      case 'image':
        return n.alt ? [new TextRun({ ...style, text: `[${n.alt}]` })] : [];
      // Lo que no se sabe convertir (HTML suelto) sale tal cual: nada del texto se pierde.
      default:
        return 'value' in n ? [new TextRun({ ...style, text: n.value })] : 'children' in n ? inline(n.children as PhrasingContent[], style) : [];
    }
  });
}

/** Texto con sus direcciones web como enlaces (las referencias las llevan sueltas). */
function linkify(nodes: PhrasingContent[]): PhrasingContent[] {
  return nodes.flatMap((n): PhrasingContent[] =>
    n.type !== 'text'
      ? [n]
      : n.value.split(/(https?:\/\/[^\s)]+[^\s).,;])/).flatMap((t, i): PhrasingContent[] =>
          !t ? [] : i % 2 ? [{ type: 'link', url: t, children: [{ type: 'text', value: t }] }] : [{ type: 'text', value: t }],
        ),
  );
}

export async function toDocx(markdown: string, { title, lang }: { title: string; lang: string }): Promise<Blob> {
  let lists = 0;
  let inRefs = false;

  const block = (n: Block, base: IParagraphOptions = {}, depth = 0): Paragraph[] => {
    switch (n.type) {
      case 'heading': {
        const plain = n.children.map((c) => ('value' in c ? c.value : '')).join('');
        inRefs = /^(Referencias|References)$/.test(plain);
        // El primer «#» es el título del documento.
        return [new Paragraph({ heading: n.depth === 1 ? HeadingLevel.TITLE : HEADINGS[n.depth - 2], children: inline(n.children) })];
      }
      case 'paragraph':
        return [
          new Paragraph({
            ...base,
            // Sangría francesa en la lista de referencias, como pide APA.
            ...(inRefs ? { indent: { left: 720, hanging: 720 }, alignment: AlignmentType.LEFT } : {}),
            children: inline(linkify(n.children)),
          }),
        ];
      case 'blockquote':
        return n.children.flatMap((c) => block(c, { indent: { left: 720, right: 720 }, border: { left: { style: BorderStyle.SINGLE, size: 6, space: 12, color: '999999' } } }, depth));
      case 'list': {
        const instance = ++lists; // cada lista numerada vuelve a empezar en 1
        return n.children.flatMap((item) =>
          item.children.flatMap((c, i) =>
            block(c, i === 0 ? { numbering: { reference: n.ordered ? 'num' : 'dot', level: Math.min(depth, 2), instance } } : { indent: { left: 720 * (depth + 1) } }, depth + 1),
          ),
        );
      }
      case 'code':
        return n.value.split('\n').map((l) => new Paragraph({ ...base, children: [new TextRun({ text: l, font: 'Consolas', size: 20 })] }));
      case 'thematicBreak':
        return [new Paragraph({ thematicBreak: true, children: [] })];
      default:
        return 'value' in n ? [new Paragraph({ ...base, children: [new TextRun(n.value)] })] : [];
    }
  };

  const levels = (format: (typeof LevelFormat)[keyof typeof LevelFormat], text: (l: number) => string) =>
    [0, 1, 2].map((level) => ({
      level,
      format,
      text: text(level),
      alignment: AlignmentType.LEFT,
      style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
    }));
  const doc = new Document({
    title,
    creator: 'PERFACT',
    styles: {
      default: {
        document: { run: { font: 'Times New Roman', size: 24, language: { value: lang === 'en' ? 'en-US' : 'es-ES' } }, paragraph: { spacing: { after: 160, line: 360 } } },
        title: { run: { size: 36, bold: true }, paragraph: { spacing: { after: 320 } } },
        heading1: { run: { size: 28, bold: true, color: '000000' }, paragraph: { spacing: { before: 320, after: 120 } } },
        heading2: { run: { size: 26, bold: true, color: '000000' }, paragraph: { spacing: { before: 240, after: 120 } } },
        heading3: { run: { size: 24, bold: true, italics: true, color: '000000' }, paragraph: { spacing: { before: 200, after: 80 } } },
      },
    },
    numbering: {
      config: [
        { reference: 'dot', levels: levels(LevelFormat.BULLET, () => '•') },
        { reference: 'num', levels: levels(LevelFormat.DECIMAL, (l) => `%${l + 1}.`) },
      ],
    },
    sections: [{ children: fromMarkdown(markdown).children.flatMap((n) => block(n)) }],
  });
  return Packer.toBlob(doc);
}
