// Markdown and Mermaid blocks on the canvas.
import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { memo, useEffect, useState } from 'react';

marked.setOptions({ gfm: true, breaks: true });

export const MarkdownView = memo(function MarkdownView({ content }: { content: string }) {
  const html = DOMPurify.sanitize(marked.parse(content || '*Empty: double-click to write*', { async: false }) as string);
  return <div className="md" dangerouslySetInnerHTML={{ __html: html }} />;
});

type Rendered = { svg?: string; error?: string };
const cache = new Map<string, Rendered>();
let mermaidPromise: Promise<typeof import('mermaid').default> | null = null;
let counter = 0;

function loadMermaid() {
  mermaidPromise ??= import('mermaid').then((m) => {
    m.default.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'base',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif',
      themeVariables: {
        primaryColor: '#eef2ff', primaryBorderColor: '#6366f1', primaryTextColor: '#1f2937',
        lineColor: '#64748b', secondaryColor: '#f1f5f9', tertiaryColor: '#ffffff', fontSize: '14px',
      },
    });
    return m.default;
  });
  return mermaidPromise;
}

export async function renderMermaid(source: string): Promise<Rendered> {
  const hit = cache.get(source);
  if (hit) return hit;
  const mermaid = await loadMermaid();
  let out: Rendered;
  try {
    const { svg } = await mermaid.render(`mmd-${++counter}`, source);
    out = { svg };
  } catch (e) {
    out = { error: (e as Error).message?.split('\n').slice(0, 4).join('\n') || 'Invalid mermaid' };
    document.querySelectorAll(`[id^="dmmd-"]`).forEach((n) => n.remove());
  }
  cache.set(source, out);
  return out;
}

export const MermaidView = memo(function MermaidView({ source }: { source: string }) {
  const [r, setR] = useState<Rendered | undefined>(cache.get(source));
  useEffect(() => {
    let live = true;
    renderMermaid(source).then((x) => live && setR(x));
    return () => { live = false; };
  }, [source]);
  if (!r) return <div className="mmd-status">Rendering…</div>;
  if (r.error) return <pre className="mmd-error">{r.error}</pre>;
  return <div className="mmd" dangerouslySetInnerHTML={{ __html: r.svg! }} />;
});
