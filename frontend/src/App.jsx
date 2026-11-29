import { useEffect, useRef, useState } from 'react';
import {
  ArrowDownUp, FolderUp, ChartNoAxesCombined, Moon, PanelsTopLeft, RadioTower, ScanSearch,
  Search, Sun, Workflow, X,
} from 'lucide-react';
import { useNode } from './store';
import Mindmap from './Mindmap';
import { Analytics, Connect, Inspector, Lab, Overview } from './pages';
import Files from './Files';

const PAGES = {
  Overview: [PanelsTopLeft, 'Your room'],
  Workspace: [Workflow, 'Shared whiteboard'],
  Files: [FolderUp, 'Send files across the cable.'],
  'TCP Lab': [ArrowDownUp, 'Time one round trip.'],
  'UDP Lab': [RadioTower, 'See what gets lost.'],
  'Packet Inspector': [ScanSearch, 'Every message, as it moves.'],
  Analytics: [ChartNoAxesCombined, 'How much is on the wire.'],
};

function Logo() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
      <path d="M9 12h3M12 12V7.5h2M12 12v4.5h2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity=".55" />
      <rect x="2" y="8" width="8" height="8" rx="2.4" />
      <rect x="14" y="3" width="8" height="8" rx="2.4" opacity=".6" />
      <rect x="14" y="13" width="8" height="8" rx="2.4" opacity=".3" />
    </svg>
  );
}

function initialTheme() {
  try {
    return localStorage.getItem('netsync.theme') || 'dark';
  } catch {
    return 'dark';
  }
}

export default function App() {
  const node = useNode();
  const [page, setPage] = useState('Overview');
  const [theme, setTheme] = useState(initialTheme);
  const palette = useRef();
  const { status, peers, online, error, outdated } = node;
  const live = status.mode !== 'idle';

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('netsync.theme', theme);
    } catch {
      /* private window */
    }
  }, [theme]);

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (!palette.current.open) palette.current.showModal();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const toggleTheme = () => setTheme(theme === 'dark' ? 'light' : 'dark');
  const isBoard = page === 'Workspace';

  let body;
  if (page === 'Overview') body = <Overview node={node} go={setPage} />;
  else if (isBoard) body = live ? <Mindmap node={node} /> : <Connect node={node} />;
  else if (page === 'Files') body = live ? <Files node={node} /> : <Connect node={node} />;
  else if (page === 'TCP Lab') body = <Lab key="tcp" node={node} proto="TCP" />;
  else if (page === 'UDP Lab') body = <Lab key="udp" node={node} proto="UDP" />;
  else if (page === 'Packet Inspector') body = <Inspector node={node} />;
  else body = <Analytics node={node} />;

  return (
    <div className="app">
      <aside className="rail">
        <div className="rail-card">
          <button
            className={`rail-avatar ${online && live ? 'on' : ''}`}
            aria-label={live ? `${status.name}, ${peers.length} in room` : 'Not in a room'}
            data-tip={!online ? 'Node offline' : live ? `${status.name} · ${peers.length} in room` : 'Not in a room'}
            onClick={() => setPage('Overview')}
          >
            {live ? status.name.slice(0, 2).toUpperCase() : '–'}
            {live && <b>{peers.length}</b>}
          </button>
          <button className="rail-round" aria-label="Search commands" data-tip="Commands (Ctrl+K)" onClick={() => palette.current.showModal()}>
            <Search size={18} />
          </button>
          <hr />
          <nav aria-label="Pages">
            {Object.entries(PAGES).map(([name, [Icon]]) => (
              <button key={name} className="rail-link" aria-label={name} data-tip={name} aria-current={page === name ? 'page' : undefined} onClick={() => setPage(name)}>
                <Icon size={18} />
              </button>
            ))}
          </nav>
          <div className="rail-end">
            <button className="rail-link" aria-label="Toggle theme" data-tip="Light or dark" onClick={toggleTheme}>
              {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
            </button>
            <span className="rail-logo" title="NetSync Lab"><Logo /></span>
          </div>
        </div>
      </aside>

      <main>
        {outdated && online && (
          <div className="alert" role="alert">
            <span>The running node is older than this page. Stop it with Ctrl+C, start python backend/netsync.py again, then reload.</span>
          </div>
        )}
        {(error || status.error || !online) && (
          <div className="alert" role="alert">
            <span>{!online ? 'Cannot reach the local node. Start it with: python backend/netsync.py' : error || status.error}</span>
            {error && <button className="btn btn-icon" aria-label="Dismiss" onClick={() => node.setError('')}><X size={15} /></button>}
          </div>
        )}
        {isBoard && live ? (
          body
        ) : (
          <div className="scroll">
            <div className="content">
              {page !== 'Overview' && !isBoard && (
                <div className="page-head">
                  <span className="eyebrow">{page}</span>
                  <h1>{PAGES[page][1]}</h1>
                </div>
              )}
              {body}
            </div>
          </div>
        )}
      </main>

      <dialog ref={palette} className="command" onClick={(e) => e.target === palette.current && palette.current.close()}>
        <Commands
          go={(name) => {
            setPage(name);
            palette.current.close();
          }}
          toggleTheme={() => {
            toggleTheme();
            palette.current.close();
          }}
        />
      </dialog>
    </div>
  );
}

function Commands({ go, toggleTheme }) {
  const [query, setQuery] = useState('');
  const items = [...Object.keys(PAGES).map((p) => [`Go to ${p}`, () => go(p)]), ['Toggle theme', toggleTheme]]
    .filter(([label]) => label.toLowerCase().includes(query.toLowerCase()));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        items[0]?.[1]();
        setQuery('');
      }}
    >
      <input autoFocus aria-label="Search commands" placeholder="Type a page or command" value={query} onChange={(e) => setQuery(e.target.value)} />
      {items.map(([label, action]) => (
        <button type="button" key={label} onClick={action}>{label}</button>
      ))}
    </form>
  );
}
