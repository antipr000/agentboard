// Pick a markdown file on this computer to open as a page. Browsers can't hand over real file
// paths, so the local server lists the folders.
import { CornerLeftUp, FileText, Folder, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { openFile, setState } from '../store';

interface Listing { dir: string; parent: string | null; folders: string[]; files: string[] }
const LAST = 'agentboard:last-folder';

export function OpenFileModal() {
  const [list, setList] = useState<Listing | null>(null);
  const [path, setPath] = useState('');
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const close = () => setState({ openFileOpen: false });

  const go = async (dir?: string) => {
    const res = await fetch(`/api/files${dir ? `?dir=${encodeURIComponent(dir)}` : ''}`);
    const r = await res.json();
    if (!res.ok) { if (dir) setError(r.error); return false; }
    setError('');
    setList(r);
    setPath(r.dir);
    try { localStorage.setItem(LAST, r.dir); } catch { /* storage blocked */ }
    return true;
  };
  useEffect(() => { (async () => { const last = localStorage.getItem(LAST); if (!last || !(await go(last))) await go(); requestAnimationFrame(() => input.current?.select()); })(); }, []);

  const open = async (p: string) => {
    const err = await openFile(p);
    if (err) setError(err); else close();
  };
  const join = (name: string) => `${list!.dir.replace(/\/$/, '')}/${name}`;
  const submit = () => (/\.(md|markdown|mdx)$/i.test(path.trim()) ? open(path) : go(path.trim()));

  return (
    <div className="modal-back" onPointerDown={close}>
      <div className="modal open-file" onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === 'Escape' && close()}>
        <div className="modal-head">
          <h2>Open a markdown file</h2>
          <button className="icon-btn" onClick={close}><X size={16} /></button>
        </div>
        <p>Mark it up like a printed page. Text you edit is saved to the file. Your ink is saved next to it, in <code>.agentboard</code>.</p>
        <div className="open-path">
          <input ref={input} autoFocus value={path} spellCheck={false} placeholder="Paste a path, or browse below" onChange={(e) => setPath(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
          <button className="btn primary" onClick={submit}>{/\.(md|markdown|mdx)$/i.test(path.trim()) ? 'Open' : 'Go'}</button>
        </div>
        {error && <div className="open-error">{error}</div>}
        <div className="open-list">
          {list?.parent && <button className="open-row" onClick={() => go(list.parent!)}><CornerLeftUp size={15} /> Up a folder</button>}
          {list?.files.map((f) => <button key={f} className="open-row file" onClick={() => open(join(f))}><FileText size={15} /> {f}</button>)}
          {list?.folders.map((f) => <button key={f} className="open-row" onClick={() => go(join(f))}><Folder size={15} /> {f}</button>)}
          {list && !list.files.length && !list.folders.length && <div className="open-empty">No markdown files here.</div>}
        </div>
      </div>
    </div>
  );
}
