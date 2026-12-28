// Notion-style sidebar: pages, new page, and agent setup.
import { Bot, FileInput, FilePlus2, LayoutDashboard, MoreHorizontal, Plus, Search, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPage, deletePage, openPage, setState, updatePage, useStore } from '../store';

export function Sidebar() {
  const pages = useStore((s) => s.pages);
  const pageId = useStore((s) => s.pageId);
  const connected = useStore((s) => s.connected);
  const agent = useStore((s) => s.agent);
  const [menu, setMenu] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [menu]);

  const shown = pages.filter((p) => !filter || p.title.toLowerCase().includes(filter.toLowerCase()));
  const agentRecent = agent.lastActivity && Date.now() - agent.lastActivity < 5 * 60_000;

  return (
    <aside className="sidebar">
      <div className="ws">
        <div className="ws-logo">◆</div>
        <div className="ws-name">AgentBoard</div>
        <span className={`conn-dot${connected ? ' on' : ''}`} title={connected ? 'Connected to the local server' : 'Reconnecting…'} />
      </div>

      <div className="side-actions">
        {searching ? (
          <input className="side-search" autoFocus placeholder="Filter pages" value={filter} onChange={(e) => setFilter(e.target.value)} onBlur={() => !filter && setSearching(false)} onKeyDown={(e) => e.key === 'Escape' && (setFilter(''), setSearching(false))} />
        ) : (
          <button className="side-item" onClick={() => setSearching(true)}><Search size={15} /> Search</button>
        )}
        <button className="side-item" onClick={() => createPage('doc')}><FilePlus2 size={15} /> New page</button>
        <button className="side-item" onClick={() => createPage('board')}><LayoutDashboard size={15} /> New board</button>
        <button className="side-item" onClick={() => setState({ openFileOpen: true })}><FileInput size={15} /> Open markdown file</button>
      </div>

      <div className="side-section">
        <div className="side-heading">
          <span>Pages</span>
          <button className="icon-btn sm" onClick={() => createPage('doc')} title="New page"><Plus size={14} /></button>
        </div>
        <div className="page-list">
          {shown.map((p) => (
            <div key={p.id} className={`page-item${p.id === pageId ? ' active' : ''}`} onClick={() => openPage(p.id)}>
              <span className="page-icon">{p.icon}</span>
              {renaming === p.id ? (
                <RenameInput value={p.title} onDone={(v) => { setRenaming(null); if (v.trim() && v !== p.title) updatePage(p.id, { title: v.trim() }); }} />
              ) : (
                <span className="page-title" onDoubleClick={() => setRenaming(p.id)}>{p.title || 'Untitled'}</span>
              )}
              {agent.waiting && agent.waitingPageId === p.id && <span className="waiting-dot" title="Your agent is waiting on this board" />}
              <button className="icon-btn sm page-more" onClick={(e) => { e.stopPropagation(); setMenu(menu === p.id ? null : p.id); }} onPointerDown={(e) => e.stopPropagation()}>
                <MoreHorizontal size={14} />
              </button>
              {menu === p.id && (
                <div className="menu" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
                  <button onClick={() => { setMenu(null); setRenaming(p.id); }}>Rename</button>
                  <button className="danger" onClick={() => { setMenu(null); if (p.file || confirm(`Delete “${p.title}”? This cannot be undone.`)) deletePage(p.id); }}>
                    {p.file ? <X size={14} /> : <Trash2 size={14} />} {p.file ? 'Close file' : 'Delete'}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      <div className="side-foot">
        <button className="side-item" onClick={() => setState({ connectOpen: true })}>
          <Bot size={15} /> Connect an agent
          <span className={`agent-badge${agent.waiting ? ' waiting' : agentRecent ? ' recent' : ''}`}>{agent.waiting ? 'waiting' : agentRecent ? 'active' : ''}</span>
        </button>
      </div>
    </aside>
  );
}

function RenameInput({ value, onDone }: { value: string; onDone: (v: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.select(); }, []);
  return (
    <input
      ref={ref}
      className="rename"
      defaultValue={value}
      onClick={(e) => e.stopPropagation()}
      onBlur={(e) => onDone(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') onDone(value);
      }}
    />
  );
}
