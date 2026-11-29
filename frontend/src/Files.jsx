import { useState } from 'react';
import { Download, FileText, Upload } from 'lucide-react';
import { bytes } from './pages';

const describe = (verb, r) =>
  `${verb} ${r.name} (${bytes(r.size)})${r.seconds == null ? '' : ` in ${r.seconds} s, ${r.mbps} Mbps`}, SHA-256 verified`;

export default function Files({ node }) {
  const [busy, setBusy] = useState('');
  const [log, setLog] = useState([]);
  const [over, setOver] = useState(false);
  const { files, status, transfer } = node;
  const percent = busy && transfer ? Math.floor((transfer.done * 100) / (transfer.size || 1)) : 0;
  const add = (line) => setLog((l) => [...l.slice(-30), line]);

  const upload = async (list) => {
    for (const file of [...list]) {
      setBusy(`Sending ${file.name}…`);
      node.setError('');
      try {
        const res = await fetch(`/upload?name=${encodeURIComponent(file.name)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: file,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Node returned ${res.status}`);
        add(describe(status.mode === 'host' ? 'Shared' : 'Sent', data));
      } catch (e) {
        node.setError(`${file.name}: ${e.message}`);
      }
    }
    setBusy('');
  };

  const save = async (file) => {
    setBusy(`Receiving ${file.name}…`);
    const result = await node.run({ cmd: 'fetch_file', id: file.id });
    setBusy('');
    if (!result) return;
    if (result.seconds != null) add(describe('Received', result));
    Object.assign(document.createElement('a'), { href: `/file/${file.id}`, download: file.name }).click();
  };

  return (
    <>
      <label
        className={`drop ${over ? 'over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          if (!busy) upload(e.dataTransfer.files);
        }}
      >
        <Upload size={26} />
        <h2>{busy || 'Drop files here, or click to choose'}</h2>
        <p>Any file type, up to 1 GB each. Sent over TCP port {status.tcpPort}.</p>
        {busy && transfer && (
          <div className="progress">
            <div className="bar"><i className="TCP" style={{ width: `${percent}%` }} /></div>
            <small>{transfer.phase} {percent}%, {bytes(transfer.done)} of {bytes(transfer.size)}</small>
          </div>
        )}
        <input
          type="file"
          multiple
          disabled={!!busy}
          onChange={(e) => {
            upload(e.target.files).then(() => (e.target.value = ''));
          }}
        />
      </label>
      <div className="split">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Shared in this room</h2>
              <p>{files.length ? `${files.length} file${files.length > 1 ? 's' : ''}` : 'Nothing shared yet.'}</p>
            </div>
          </div>
          <ul className="files">
            {files.map((file) => (
              <li key={file.id}>
                <FileText size={18} />
                <div>
                  <b title={file.name}>{file.name}</b>
                  <small title={`SHA-256 ${file.sha256}`}>
                    {bytes(file.size)} from {file.from} · SHA-256 {file.sha256.slice(0, 12)}
                  </small>
                </div>
                <button className="btn outline" disabled={!!busy} onClick={() => save(file)}>
                  <Download size={14} /> Save
                </button>
              </li>
            ))}
          </ul>
        </section>
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Transfer log</h2>
              <p>Time and speed of transfers made from this laptop.</p>
            </div>
          </div>
          <pre className="terminal" aria-live="polite">{log.length ? log.join('\n') : 'No transfer yet.'}</pre>
        </section>
      </div>
    </>
  );
}
