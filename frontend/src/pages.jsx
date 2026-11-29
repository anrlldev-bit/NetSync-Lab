import { useState } from 'react';
import { BEATS } from './store';
import TrafficChart from './Chart';
import { Activity, ArrowRight, Cable, Copy, Download, Inbox, Laptop, LogOut, Monitor, Pause, Play, Send, Server } from 'lucide-react';

export const bytes = (n) =>
  n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(2)} MB` : `${(n / 1073741824).toFixed(2)} GB`;
const clock = (t) => {
  const d = new Date(t * 1000);
  return `${d.toLocaleTimeString('en-GB')}.${String(d.getMilliseconds()).padStart(3, '0')}`;
};
const ms = (v) => (v == null ? '–' : `${v} ms`);
const TYPES = {
  hello: 'Join request', welcome: 'Join accepted', reject: 'Refused', op: 'Board change', peers: 'Member list',
  beat: 'Heartbeat', beat_ack: 'Heartbeat reply', probe: 'UDP probe', probe_ack: 'Probe reply',
  echo: 'TCP test', echo_reply: 'TCP test reply', cursor: 'Cursor', files: 'File list', file_put: 'File upload',
  file_get: 'File request', file_go: 'Upload accepted', file_ok: 'File verified', file_data: 'File header',
  'file bytes': 'File contents',
};
const label = (info) => TYPES[info] || info;
const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

const Empty = ({ icon: Icon, title, text }) => (
  <div className="empty">
    <Icon size={24} />
    <b>{title}</b>
    <p>{text}</p>
  </div>
);

function Panel({ title, sub, action, children, className = '' }) {
  return (
    <section className={`panel ${className}`}>
      <div className="panel-head">
        <div>
          <h2>{title}</h2>
          {sub && <p>{sub}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

const Stat = ({ label, value, meta, tone = '' }) => (
  <div className={`stat ${tone}`}>
    <span>{label}</span>
    <strong>{value}</strong>
    <small>{meta}</small>
  </div>
);

const STEPS = [
  [Cable, 'Plug in the cable', 'Connect the laptops directly or through a switch.'],
  [Server, 'One laptop hosts', 'It shows its IP address and a six character room code.'],
  [Laptop, 'The others join', 'Type that IP and code, then work on the same board.'],
];

/** A hint at which adapter an address belongs to. The OS gives no names, so these are guesses. */
function addressHint(ip) {
  if (ip.startsWith('169.254.')) return 'cable without IP setup';
  if (ip.startsWith('192.168.56.')) return 'VirtualBox, skip';
  if (ip.endsWith('.1')) return 'probably virtual';
  return 'LAN or Wi-Fi';
}

export function Connect({ node }) {
  const [name, setName] = useState(localStorageGet('netsync.name'));
  const [host, setHost] = useState('');
  const [room, setRoom] = useState('');
  const [busy, setBusy] = useState(false);

  const go = async (body) => {
    setBusy(true);
    try {
      localStorage.setItem('netsync.name', name);
    } catch {
      /* private window */
    }
    await node.run({ ...body, name });
    setBusy(false);
  };

  return (
    <div className="connect">
      <div className="page-head">
        <span className="eyebrow">New session</span>
        <h1 className="hero">Who is on the other end of the cable?</h1>
      </div>
      <label className="composer">
        <span>You are</span>
        <input value={name} maxLength={32} placeholder="Type your display name" onChange={(e) => setName(e.target.value)} />
        <button type="button" className="btn btn-primary big" disabled={busy} onClick={() => go({ cmd: 'host' })}>
          <Server size={16} /> Host a room
        </button>
      </label>
      <p className="muted">Hosting listens on TCP 5000 and UDP 5001. To join someone else, enter their IP and room code.</p>
      <form
        className="composer join"
        onSubmit={(e) => {
          e.preventDefault();
          go({ cmd: 'join', host, room });
        }}
      >
        <input required aria-label="Host IP" value={host} placeholder="Host IP, e.g. 192.168.1.10" onChange={(e) => setHost(e.target.value)} />
        <input required aria-label="Room code" value={room} maxLength={6} placeholder="Room code" className="mono code" onChange={(e) => setRoom(e.target.value.toUpperCase())} />
        <button className="btn outline big" disabled={busy}>
          <Monitor size={16} /> {busy ? 'Connecting…' : 'Join'}
        </button>
      </form>
      <ol className="steps">
        {STEPS.map(([Icon, title, text], i) => (
          <li key={title}>
            <span>{i + 1}</span>
            <Icon size={20} />
            <b>{title}</b>
            <p>{text}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}

function localStorageGet(key) {
  try {
    return localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

function PeerMap({ peers }) {
  const [host, ...clients] = peers;
  if (!host) return null;
  const Card = ({ p, Icon }) => (
    <div className="peer">
      <Icon size={22} />
      <div>
        <b>{p.name}</b>
        <small>{p.ip}</small>
      </div>
      <em>{p.role === 'Host' ? 'Host' : p.rtt == null ? 'Measuring' : `${p.rtt} ms`}</em>
    </div>
  );
  return (
    <div className="peer-map">
      <Card p={host} Icon={Server} />
      <div className="peer-links">
        {clients.map((p) => (
          <div className="peer-link" key={p.id}>
            <i />
            <Card p={p} Icon={Laptop} />
          </div>
        ))}
        {!clients.length && <div className="peer-link waiting"><i /><p>Waiting for another laptop to join.</p></div>}
      </div>
    </div>
  );
}

/** Newest first, one row per message type over the latest 120 messages. */
function fold(packets) {
  const rows = [];
  for (let i = packets.length - 1; i >= 0 && i >= packets.length - 120; i--) {
    const p = packets[i];
    if (BEATS.includes(p.info)) continue;
    const same = rows.find((r) => r.info === p.info && r.proto === p.proto);
    if (same) {
      same.times += 1;
      same.size += p.size;
    } else rows.push({ ...p, times: 1 });
  }
  return rows;
}

export function Overview({ node, go }) {
  const [allIps, setAllIps] = useState(false);
  const { status, peers, totals, packets, doc } = node;
  if (status.mode === 'idle') return <Connect node={node} />;
  const recent = fold(packets);
  const rtts = peers.filter((p) => p.role === 'Client' && p.rtt != null).map((p) => p.rtt);
  const clientRtt = rtts.length ? Math.round((rtts.reduce((a, b) => a + b, 0) / rtts.length) * 100) / 100 : null;
  const total = totals.TCP.bytes + totals.UDP.bytes || 1;
  const join = `${status.mode === 'host' ? status.ip : status.hostAddr}`;
  const ips = join.split(' or ');
  // Once a laptop has connected, show the address it really used.
  const best = status.mode === 'host' && peers.length > 1 ? peers[0].ip : ips[0];
  const others = ips.filter((ip) => ip !== best);
  return (
    <>
      <div className="page-head">
        <span className="eyebrow">{status.mode === 'host' ? 'Hosting' : 'Connected'}</span>
        <h1 className="hero">
          Room <em>{status.room}</em>
        </h1>
      </div>
      <div className="composer">
        <span>{status.mode === 'host' ? 'Others join' : 'Host is at'}</span>
        <div className="addresses">
          <button title={`Copy ${best}`} onClick={() => navigator.clipboard.writeText(best)}>
            <b className="mono">{best}</b>
          </button>
          {others.length > 0 && (
            <button className="more" aria-expanded={allIps} onClick={() => setAllIps(!allIps)}>
              {allIps ? 'Hide' : 'Not connecting?'}
            </button>
          )}
          {allIps && others.map((ip) => (
            <button key={ip} title={`Copy ${ip}`} onClick={() => navigator.clipboard.writeText(ip)}>
              <b className="mono">{ip}</b>
              <small>{addressHint(ip)}</small>
            </button>
          ))}
        </div>
        <button className="btn" onClick={() => navigator.clipboard.writeText(`${best} ${status.room}`)}>
          <Copy size={15} /> Copy IP and code
        </button>
        <button className="btn danger" onClick={() => node.run({ cmd: 'leave' })}>
          <LogOut size={15} /> {status.mode === 'host' ? 'Stop hosting' : 'Leave'}
        </button>
      </div>
      {allIps && <p>Try the one on the same network or cable as the other laptop (check ipconfig).</p>}
      <div className="stats">
        <Stat label="Laptops in room" value={peers.length} meta="Including this one" />
        <Stat label="Messages" value={(totals.TCP.count + totals.UDP.count).toLocaleString()} meta="Since this node started" />
        <Stat label="UDP round trip" value={ms(status.mode === 'client' ? status.rtt : clientRtt)} meta={status.mode === 'client' ? 'Heartbeat to host' : 'Average across clients'} />
        <Stat label="Board items" value={Object.keys(doc.note).length} meta={plural(Object.keys(doc.link).length, 'link')} />
      </div>
      <div className="split wide-left">
        <Panel title="Room" sub="Laptops connected right now">
          <PeerMap peers={peers} />
        </Panel>
        <Panel title="Recent traffic" action={<button className="btn accent" onClick={() => go('Packet Inspector')}>Inspect all</button>}>
          <ul className="events">
            {recent.map((p) => (
              <li key={p.n}>
                <span className={`proto ${p.proto}`}>{p.proto}</span>
                <b>{label(p.info)}{p.times > 1 && <small> ×{p.times}</small>}</b>
                <small>{bytes(p.size)}</small>
                <time>{clock(p.time)}</time>
              </li>
            ))}
          </ul>
          {!recent.length && <Empty icon={Inbox} title="Quiet so far" text="Board changes, tests and files show up here. Heartbeats are hidden." />}
          <div className="bars">
            {['TCP', 'UDP'].map((proto) => (
              <div key={proto}>
                <span>{proto}</span>
                <div className="bar"><i className={proto} style={{ width: `${(totals[proto].bytes * 100) / total}%` }} /></div>
                <b>{bytes(totals[proto].bytes)}</b>
              </div>
            ))}
          </div>
        </Panel>
      </div>
    </>
  );
}

export function Lab({ node, proto }) {
  const tcp = proto === 'TCP';
  const [text, setText] = useState('Hello from NetSync Lab');
  const [count, setCount] = useState(50);
  const [size, setSize] = useState(64);
  const [gap, setGap] = useState(10);
  const [log, setLog] = useState([]);
  const [last, setLast] = useState(null);
  const [busy, setBusy] = useState(false);
  const client = node.status.mode === 'client';

  const test = async (e) => {
    e.preventDefault();
    setBusy(true);
    const result = await node.run(tcp ? { cmd: 'tcp_test', text } : { cmd: 'udp_test', count: +count, size: +size, gap: +gap });
    setBusy(false);
    if (!result) return;
    setLast(result);
    setLog((l) => [
      ...l.slice(-30),
      tcp
        ? `sent ${result.bytes} B, echo received in ${result.rtt} ms`
        : `${result.received}/${result.sent} returned (${size} B every ${gap} ms), ${result.loss}% loss, avg ${ms(result.avg)}`,
    ]);
  };

  const peak = last?.rtts?.length ? Math.max(...last.rtts) : 0;
  const port = tcp ? node.status.tcpPort ?? 5000 : node.status.udpPort ?? 5001;

  if (!client) {
    const hosting = node.status.mode === 'host';
    return (
      <section className="panel notice">
        <Laptop size={28} />
        <h2>{hosting ? 'Run this test from the other laptop' : 'Join a host to run this test'}</h2>
        <p>
          {hosting
            ? `This laptop is the host, so it answers ${proto} tests. On a second laptop, join ${node.status.ip} with room code ${node.status.room}, then open ${proto} Lab there.`
            : 'Open Overview, then enter the host IP and room code.'}
        </p>
      </section>
    );
  }

  return (
    <>
      <div className="path">
        <span><Laptop size={18} /> This laptop</span>
        <i className={busy ? 'busy' : ''} />
        <b className={`proto ${proto}`}>{proto} :{port}</b>
        <i className={busy ? 'busy' : ''} />
        <ArrowRight size={16} />
        <span><Server size={18} /> <code>{node.status.hostAddr}</code></span>
      </div>
    <div className="split">
      <Panel
        title={tcp ? 'Send over TCP' : 'Probe over UDP'}
        sub={tcp ? 'One length-prefixed message to the host, which echoes it back.' : 'Numbered datagrams to the host. Missing replies count as loss.'}
      >
        <form onSubmit={test}>
          {tcp ? (
            <label className="field">
              Message
              <textarea rows={5} value={text} maxLength={60000} onChange={(e) => setText(e.target.value)} />
            </label>
          ) : (
            <>
              <label className="field">
                Datagrams (1 to 500)
                <input type="number" min="1" max="500" value={count} onChange={(e) => setCount(e.target.value)} />
              </label>
              <label className="field">
                Padding bytes (0 to 8000)
                <input type="number" min="0" max="8000" value={size} onChange={(e) => setSize(e.target.value)} />
              </label>
              <label className="field">
                Gap between datagrams, ms (1 to 1000)
                <input type="number" min="1" max="1000" value={gap} onChange={(e) => setGap(e.target.value)} />
              </label>
              {+size > 1300 && <p>Above about 1300 bytes a datagram is split into IP fragments, and losing one loses all of it.</p>}
            </>
          )}
          <button className="btn btn-primary big" disabled={busy}>
            <Send size={15} /> {busy ? 'Running…' : tcp ? 'Send message' : 'Run probe'}
          </button>
        </form>
      </Panel>
      <Panel title="Result" sub={last ? 'Latest run' : 'Run the test to fill these in.'}>
        <div className="stats compact">
          {tcp ? (
            <>
              <Stat label="Round trip" value={ms(last?.rtt)} />
              <Stat label="Frame size" value={last ? bytes(last.bytes) : '–'} />
            </>
          ) : (
            <>
              <Stat label="Loss" value={last ? `${last.loss}%` : '–'} />
              <Stat label="Average RTT" value={ms(last?.avg)} />
              <Stat label="Min / max" value={last ? `${last.min ?? '–'} / ${last.max ?? '–'}` : '–'} meta="ms" />
              <Stat label="Jitter" value={ms(last?.jitter)} />
            </>
          )}
        </div>
        {!tcp && peak > 0 && (
          <div className="rtt-bars" role="img" aria-label={`Round trip of ${last.rtts.length} replies, peak ${peak} ms`}>
            {last.rtts.map((r, i) => <i key={i} title={`${r} ms`} style={{ height: `${(r / peak) * 100}%` }} />)}
          </div>
        )}
        <pre className="terminal" aria-live="polite">{log.length ? log.join('\n') : 'No test run yet.'}</pre>
      </Panel>
    </div>
    </>
  );
}

export function Inspector({ node }) {
  const [proto, setProto] = useState('All');
  const [query, setQuery] = useState('');
  const [beats, setBeats] = useState(false);
  const [frozen, setFrozen] = useState(null);
  const { totals } = node;
  const needle = query.trim().toLowerCase();
  const rows = (frozen || node.packets)
    .filter((p) => (proto === 'All' || p.proto === proto) && (beats || !BEATS.includes(p.info)))
    .filter((p) => !needle || `${label(p.info)} ${p.info} ${p.src} ${p.dst}`.toLowerCase().includes(needle))
    .slice()
    .reverse();

  const exportCsv = () => {
    const csv = ['time,protocol,source,destination,bytes,type']
      .concat(rows.map((p) => [clock(p.time), p.proto, p.src, p.dst, p.size, `"${String(p.info).replaceAll('"', '""')}"`].join(',')))
      .join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    Object.assign(document.createElement('a'), { href: url, download: 'netsync-messages.csv' }).click();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <div className="stats">
        {['TCP', 'UDP'].map((p) => (
          <Stat key={p} tone={p} label={`${p} messages`} value={totals[p].count.toLocaleString()} meta={bytes(totals[p].bytes)} />
        ))}
        <Stat label="In this view" value={rows.length.toLocaleString()} meta={frozen ? 'Paused' : 'Updating live'} />
      </div>
      <section className="panel">
        <div className="toolbar">
          <div className="segmented" role="group" aria-label="Protocol">
            {['All', 'TCP', 'UDP'].map((p) => (
              <button key={p} aria-pressed={proto === p} onClick={() => setProto(p)}>{p}</button>
            ))}
          </div>
          <input className="search" aria-label="Search messages" placeholder="Search type or address" value={query} onChange={(e) => setQuery(e.target.value)} />
          <label className="check">
            <input type="checkbox" checked={beats} onChange={(e) => setBeats(e.target.checked)} /> Heartbeats
          </label>
          <button className="btn outline" onClick={() => setFrozen(frozen ? null : node.packets)}>
            {frozen ? <Play size={15} /> : <Pause size={15} />} {frozen ? 'Resume' : 'Pause'}
          </button>
          <button className="btn outline" onClick={exportCsv} disabled={!rows.length}><Download size={15} /> CSV</button>
        </div>
        {rows.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Time</th><th>Protocol</th><th>Message</th><th>Source</th><th>Destination</th><th className="num">Bytes</th></tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.n}>
                    <td>{clock(p.time)}</td>
                    <td><span className={`proto ${p.proto}`}>{p.proto}</span></td>
                    <td className="message" title={p.info}>{label(p.info)}</td>
                    <td>{p.src}</td>
                    <td>{p.dst}</td>
                    <td className="num">{p.size.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={Inbox} title="No messages to show" text="Edit the board, run a lab test or tick Heartbeats." />
        )}
        <p className="muted">
          Application messages only; cursor datagrams are counted but not listed. For segments, handshakes and headers use Wireshark:{' '}
          <code>tcp.port == {node.status.tcpPort ?? 5000} || udp.port == {node.status.udpPort ?? 5001}</code>
        </p>
      </section>
    </>
  );
}

/** Next round number at or above the peak. The floor keeps idle heartbeats looking small. */
function ceiling(peak) {
  const unit = peak > 1024 * 1024 ? 1024 * 1024 : 1024;
  const value = Math.max(1, peak / unit);
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 5, 10].find((step) => step * power >= value) * power * unit;
}

export function Analytics({ node }) {
  const { series, totals, packets } = node;
  // Heartbeats arrive every 2 s, so 2 s buckets show a steady rate instead of a sawtooth.
  const buckets = [];
  for (let end = series.length; end > 0 && buckets.length < 30; end -= 2) {
    const part = series.slice(Math.max(0, end - 2), end);
    buckets.unshift({
      TCP: part.reduce((sum, p) => sum + p.TCP, 0) / part.length,
      UDP: part.reduce((sum, p) => sum + p.UDP, 0) / part.length,
    });
  }
  const peak = Math.max(0, ...buckets.flatMap((p) => [p.TCP, p.UDP]));
  const now = buckets.at(-1) || { TCP: 0, UDP: 0 };
  const scale = ceiling(peak);
  const share = totals.TCP.bytes + totals.UDP.bytes || 1;
  const kinds = Object.values(
    packets.reduce((all, p) => {
      const key = `${p.proto} ${p.info}`;
      all[key] ||= { key, proto: p.proto, info: p.info, size: 0, count: 0 };
      all[key].size += p.size;
      all[key].count += 1;
      return all;
    }, {}),
  ).sort((x, y) => y.size - x.size).slice(0, 7);

  return (
    <>
      <div className="stats">
        {['TCP', 'UDP'].map((proto) => (
          <Stat key={`${proto}-rate`} tone={proto} label={`${proto} right now`} value={`${bytes(Math.round(now[proto]))}/s`} meta="2 second average" />
        ))}
        {['TCP', 'UDP'].map((proto) => (
          <Stat key={proto} tone={proto} label={`${proto} total`} value={bytes(totals[proto].bytes)} meta={plural(totals[proto].count, 'message')} />
        ))}
      </div>
      <Panel
        title="Traffic over the last minute"
        sub={`Bytes per second, peak ${bytes(Math.round(peak))}/s. Excludes IP, TCP and UDP headers.`}
        action={<div className="legend"><span className="TCP">TCP</span><span className="UDP">UDP</span></div>}
      >
        <TrafficChart buckets={buckets} scale={scale} />
        {peak < 512 && <p className="muted">Only heartbeats right now. Run a lab test or send a file to see a spike.</p>}
      </Panel>
      <div className="split">
        <Panel title="Protocol share" sub="All bytes since this node started">
          <div className="share" role="img" aria-label={`TCP ${Math.round((totals.TCP.bytes * 100) / share)} percent`}>
            <i className="TCP" style={{ width: `${(totals.TCP.bytes * 100) / share}%` }} />
            <i className="UDP" style={{ width: `${(totals.UDP.bytes * 100) / share}%` }} />
          </div>
          <div className="share-key">
            {['TCP', 'UDP'].map((proto) => (
              <div key={proto}>
                <span className={`proto ${proto}`}>{proto}</span>
                <strong>{Math.round((totals[proto].bytes * 100) / share)}%</strong>
              </div>
            ))}
          </div>
        </Panel>
        <Panel title="Heaviest message types" sub="Among recent messages">
          {kinds.length ? (
            <div className="bars named">
              {kinds.map((k) => (
                <div key={k.key}>
                  <span>{label(k.info)} <small>×{k.count}</small></span>
                  <div className="bar"><i className={k.proto} style={{ width: `${(k.size * 100) / kinds[0].size}%` }} /></div>
                  <b>{bytes(k.size)}</b>
                </div>
              ))}
            </div>
          ) : (
            <Empty icon={Activity} title="Nothing measured yet" text="Join a room to start collecting traffic." />
          )}
        </Panel>
      </div>
    </>
  );
}
