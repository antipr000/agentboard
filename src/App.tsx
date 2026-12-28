import { useEffect } from 'react';
import { Canvas } from './canvas/Canvas';
import { PageView } from './page/PageView';
import { ConnectModal } from './panels/ConnectModal';
import { OpenFileModal } from './panels/OpenFileModal';
import { Header } from './panels/Header';
import { Sidebar } from './panels/Sidebar';
import { Toolbar } from './panels/Toolbar';
import { connect, useStore } from './store';

export function App() {
  const connectOpen = useStore((s) => s.connectOpen);
  const openFileOpen = useStore((s) => s.openFileOpen);
  const kind = useStore((s) => s.kind);
  const pageId = useStore((s) => s.pageId);
  const toast = useStore((s) => s.toast);
  useEffect(() => connect(), []);

  return (
    <div className="app">
      <Sidebar />
      <main className="main">
        <Header />
        <div className="stage">
          {pageId && (kind === 'doc' ? <PageView key={pageId} /> : <Canvas />)}
          <Toolbar />
          {toast && <div key={toast.id} className={`toast${toast.agent ? ' agent' : ''}`}>{toast.agent && <span className="toast-tag">Agent</span>}{toast.text}</div>}
        </div>
      </main>
      {connectOpen && <ConnectModal />}
      {openFileOpen && <OpenFileModal />}
    </div>
  );
}
