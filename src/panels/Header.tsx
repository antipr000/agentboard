// Page header: icon and title, agent status, hand-off to the agent, export.
import { Download, Send, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { handoff, toast, updatePage, useStore } from '../store';

const ICONS = ['📄', '👋', '🧭', '🗺️', '🧩', '⚙️', '🚀', '🧠', '🔐', '💳', '📦', '🛒', '📬', '🗄️', '🤖', '🎯', '📈', '🧪', '🐛', '💡', '🏗️', '🔁', '📱', '🌐'];

export function Header() {
  const pages = useStore((s) => s.pages);
  const pageId = useStore((s) => s.pageId);
  const agent = useStore((s) => s.agent);
  const page = pages.find((p) => p.id === pageId);
  const [iconOpen, setIconOpen] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [note, setNote] = useState('');
  const [, tick] = useState(0);

  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 15_000); return () => clearInterval(t); }, []);

  if (!page) return <header className="header" />;

  const waitingHere = agent.waiting && (!agent.waitingPageId || agent.waitingPageId === page.id);
  const recent = agent.lastActivity && Date.now() - agent.lastActivity < 2 * 60_000;
  const status = waitingHere ? 'Your agent is waiting for you' : agent.waiting ? 'Agent waiting on another board' : recent ? agent.lastMessage || 'Agent active' : 'No agent activity';

  const send = async () => {
    await handoff(note.trim());
    setNote('');
    setSendOpen(false);
  };

  return (
    <header className="header">
      <div className="title-wrap">
        <button className="page-icon-btn" onClick={() => setIconOpen(!iconOpen)}>{page.icon}</button>
        {iconOpen && (
          <Popover onClose={() => setIconOpen(false)} className="icon-pop">
            {ICONS.map((i) => (
              <button key={i} onClick={() => { updatePage(page.id, { icon: i }); setIconOpen(false); }}>{i}</button>
            ))}
          </Popover>
        )}
        <TitleInput key={page.id} value={page.title} onSave={(t) => updatePage(page.id, { title: t })} />
      </div>

      <div className="header-right">
        <div className={`agent-pill${waitingHere ? ' waiting' : recent ? ' active' : ''}`} title={status}>
          <Sparkles size={13} />
          <span>{status}</span>
        </div>

        <div className="pop-anchor">
          <button className={`btn primary${waitingHere ? ' glow' : ''}`} onClick={() => setSendOpen(!sendOpen)}>
            <Send size={14} /> Hand to agent
          </button>
          {sendOpen && (
            <Popover onClose={() => setSendOpen(false)} className="send-pop">
              <div className="pop-title">Hand this board to your agent</div>
              <div className="pop-sub">
                {waitingHere ? 'Your agent is waiting and will pick this up right away.' : 'Your agent gets this the next time it checks the board (its wait_for_user tool).'}
              </div>
              <textarea
                autoFocus
                placeholder="What should it do? e.g. “Build this flow. Ask me about any branch that isn't clear.”"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(); }}
              />
              <div className="pop-actions">
                <button className="btn" onClick={() => setSendOpen(false)}>Cancel</button>
                <button className="btn primary" onClick={send}>Send <kbd>⌘↵</kbd></button>
              </div>
            </Popover>
          )}
        </div>

        <div className="pop-anchor">
          <button className="btn" onClick={() => setExportOpen(!exportOpen)}><Download size={14} /> Export</button>
          {exportOpen && (
            <Popover onClose={() => setExportOpen(false)} className="menu export-pop">
              <a href={`/api/pages/${page.id}/png`} download={`${page.title}.png`} onClick={() => setExportOpen(false)}>PNG image</a>
              <a href={`/api/pages/${page.id}/svg`} download={`${page.title}.svg`} onClick={() => setExportOpen(false)}>SVG image</a>
              <button onClick={async () => {
                const text = await (await fetch(`/api/pages/${page.id}/describe`)).text();
                await navigator.clipboard.writeText(text);
                toast('Copied the board as text for an agent prompt');
                setExportOpen(false);
              }}>Copy as agent-readable text</button>
            </Popover>
          )}
        </div>
      </div>
    </header>
  );
}

function TitleInput({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <input
      className="title-input"
      value={v}
      placeholder="Untitled"
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v.trim() !== value && onSave(v.trim() || 'Untitled')}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') (e.target as HTMLInputElement).blur(); }}
    />
  );
}

function Popover({ children, onClose, className }: { children: React.ReactNode; onClose: () => void; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest('.pop-anchor, .title-wrap')) onClose(); };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('pointerdown', onDown); window.removeEventListener('keydown', onKey); };
  }, [onClose]);
  return <div ref={ref} className={`popover ${className ?? ''}`}>{children}</div>;
}
