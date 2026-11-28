import * as React from 'react';

// Paragraph policy, not language detection. Ignore technical tokens before
// counting strong letters so an English brand/URL cannot dominate RTL prose.
export function proseDirection(text: string): 'rtl' | 'ltr' | 'auto' {
  const prose = text.replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+|`[^`]*`/g, '');
  const letters = Array.from(prose).filter(c => /\p{L}/u.test(c));
  const rtl = letters.filter(c => /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/u.test(c)).length;
  if (!letters.length) return 'auto';
  return rtl > letters.length - rtl ? 'rtl' : 'ltr';
}

// Only presentation is isolated. Logical source, clipboard and provider input
// retain every character, including legitimate direction marks.
const token = /(?:https?:\/\/[^\s<>]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+|[A-Za-z0-9][A-Za-z0-9_./:@+%#?=&~\\-]*(?:[ \t]+[A-Za-z0-9][A-Za-z0-9_./:@+%#?=&~\\-]*)*)/g;
// CommonMark inline code span: N opening backticks, content, N closing
// backticks (backreference enforces the same-length closer). Unclosed spans
// stay literal — that is correct Markdown semantics, not a fallback.
const CODE_SPAN = /(`+)([\s\S]*?)\1/g;
function isolatedRuns(text: string, keyPrefix: string): React.ReactNode[] {
  const parts: React.ReactNode[] = []; let at = 0;
  for (const match of text.matchAll(token)) {
    const i = match.index!; parts.push(text.slice(at, i));
    parts.push(<bdi dir="ltr" key={`${keyPrefix}${i}`}>{match[0]}</bdi>); at = i + match[0].length;
  }
  parts.push(text.slice(at)); return parts;
}
export function isolatedText(text: string): React.ReactNode {
  const parts: React.ReactNode[] = []; let at = 0;
  for (const match of text.matchAll(CODE_SPAN)) {
    const i = match.index!;
    parts.push(...isolatedRuns(text.slice(at, i), `t${i}-`));
    // The code content is literal — no token splitting inside the span.
    parts.push(<code dir="ltr" className="bidi-code" key={`c${i}`}>{match[2]}</code>);
    at = i + match[0].length;
  }
  parts.push(...isolatedRuns(text.slice(at), `t${at}-`)); return parts;
}
export function BidiText({text}: {text: string}): React.ReactElement {
  return <div className="chat-plain">{text.split('\n').map((line,i) => <div key={i} dir={proseDirection(line)}>{isolatedText(line)}{line === '' && <br/>}</div>)}</div>;
}

interface Node { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: Node[] }
function prose(node: Node): string {
  if (node.tagName === 'code' || node.tagName === 'pre') return '';
  return node.value ?? node.children?.map(prose).join('') ?? '';
}
export function bidiMarkdown() {
  return (tree: Node): void => {
    function visit(n: Node, code = false): void {
      const literal = code || n.tagName === 'pre' || n.tagName === 'code';
      if (n.tagName && /^(p|h[1-6]|li|blockquote|ul|ol|th|td)$/.test(n.tagName)) {
        n.properties = {...n.properties, dir: proseDirection(prose(n))};
      }
      if (n.tagName === 'code' || n.tagName === 'pre') n.properties = {...n.properties, dir: 'ltr'};
      if (n.tagName === 'a') n.properties = {...n.properties, dir: proseDirection(prose(n))};
      if (!n.children) return;
      for (const c of n.children) visit(c, literal);
      if (literal) return;
      n.children = n.children.flatMap(c => {
        if (c.type !== 'text' || !c.value) return [c];
        const parts: Node[] = []; let at = 0;
        for (const m of c.value.matchAll(token)) {
          parts.push({type:'text',value:c.value.slice(at,m.index)});
          parts.push({type:'element',tagName:'bdi',properties:{dir:'ltr'},children:[{type:'text',value:m[0]}]});
          at = m.index! + m[0].length;
        }
        parts.push({type:'text',value:c.value.slice(at)}); return parts;
      });
    }
    visit(tree);
  };
}
