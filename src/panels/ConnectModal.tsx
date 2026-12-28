// How to connect Claude Code, Cursor or Codex to this board.
import { Check, Copy, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { setState } from '../store';

export function ConnectModal() {
  const [command, setCommand] = useState(['npx', '-y', '@antipr000/agentboard', 'mcp']);
  const [tab, setTab] = useState<'claude' | 'cursor' | 'codex'>('claude');
  useEffect(() => { fetch('/api/health').then((r) => r.json()).then((h) => h.mcpCommand && setCommand(h.mcpCommand)); }, []);

  const [cmd, ...args] = command;
  const shell = command.map((c) => (/^[\w@/.:-]+$/.test(c) ? c : `"${c}"`)).join(' ');
  const snippets = {
    claude: { file: 'Run in your terminal', code: `claude mcp add agentboard --scope user -- ${shell}` },
    cursor: { file: '~/.cursor/mcp.json (or .cursor/mcp.json in a project)', code: JSON.stringify({ mcpServers: { agentboard: { command: cmd, args } } }, null, 2) },
    codex: { file: '~/.codex/config.toml', code: `[mcp_servers.agentboard]\ncommand = "${cmd}"\nargs = ${JSON.stringify(args)}` },
  };

  return (
    <div className="modal-back" onPointerDown={() => setState({ connectOpen: false })}>
      <div className="modal" onPointerDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Connect an agent</h2>
          <button className="icon-btn" onClick={() => setState({ connectOpen: false })}><X size={16} /></button>
        </div>
        <p>Your agent gets tools to read this board (including a picture of it), draw on it, and wait for you to hand it back. Boards and the server stay on this computer.</p>
        <div className="tabs">
          {(['claude', 'cursor', 'codex'] as const).map((t) => (
            <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t === 'claude' ? 'Claude Code' : t === 'cursor' ? 'Cursor' : 'Codex'}</button>
          ))}
        </div>
        <div className="snippet-file">{snippets[tab].file}</div>
        <CodeBlock code={snippets[tab].code} />
        <h3>Then try</h3>
        <ul className="tips">
          <li>“Look at my board <b>Checkout flow</b>, list every case it implies, and ask me about the gaps on the board.”</li>
          <li>“Sketch the architecture of this repo on a new board.”</li>
          <li>“Wait for me to hand you the board, then build what I drew.”</li>
        </ul>
      </div>
    </div>
  );
}

function CodeBlock({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="code">
      <pre>{code}</pre>
      <button className="icon-btn" onClick={async () => { await navigator.clipboard.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
        {copied ? <Check size={15} /> : <Copy size={15} />}
      </button>
    </div>
  );
}
