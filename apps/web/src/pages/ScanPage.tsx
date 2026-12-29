import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';

type ResolveResult = {
  entityType: string;
  entityId: string;
  resolvedBy: string;
  entity: Record<string, any>;
  actions: Array<{ label: string; route: string; permission: string }>;
};

export function ScanPage() {
  const { hasAnyPermission } = useAuth();
  const canScan = hasAnyPermission('products.read', 'warehouses.read', 'inventory.read');
  const [mode, setMode] = useState<'manual' | 'payload'>('manual');
  const [entityType, setEntityType] = useState<'product' | 'lot' | 'serial' | 'warehouse' | 'location'>('product');
  const [code, setCode] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [payload, setPayload] = useState('');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);

  const resolve = useMutation({
    mutationFn: (body: any) => api.post<ResolveResult>('/api/v1/scan/resolve', body),
  });

  async function startCameraScan() {
    setCameraError(null);
    const BD = (window as any).BarcodeDetector;
    if (!BD || !navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera barcode scanning is not supported in this browser. Use manual code entry or paste a scan payload.');
      return;
    }
    let stream: MediaStream | null = null;
    try {
      setScanning(true);
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } } });
      const video = document.createElement('video');
      video.srcObject = stream;
      video.setAttribute('playsinline', 'true');
      await video.play();
      const detector = new BD({ formats: ['qr_code'] });
      const started = Date.now();
      while (Date.now() - started < 20000) {
        const barcodes = await detector.detect(video);
        const value = barcodes?.[0]?.rawValue;
        if (value) {
          setPayload(value);
          setMode('payload');
          resolve.mutate({ payload: value });
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      if (Date.now() - started >= 20000 && !resolve.data) {
        setCameraError('No QR code detected. You can try again, paste the payload, or use manual entry.');
      }
    } catch (e: any) {
      setCameraError(e?.name === 'NotAllowedError' ? 'Camera permission denied. Use manual code entry or paste a scan payload.' : (e?.message || 'Camera scan failed. Use manual entry.'));
    } finally {
      setScanning(false);
      if (stream) stream.getTracks().forEach((t) => t.stop());
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (mode === 'payload') {
      resolve.mutate({ payload: payload.trim() });
    } else {
      const manual: any = { entityType, code: code.trim() };
      if (warehouseId.trim()) manual.warehouseId = warehouseId.trim();
      resolve.mutate({ manual });
    }
  }

  const err = resolve.error as ApiError | undefined;
  const ambiguous = (err?.details as any)?.code === 'AMBIGUOUS_CODE' ? (err?.details as any)?.candidates as any[] : null;

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Scan / Lookup</h1>
          <p className="page-subtitle">Resolve QR payloads or manual codes to existing StockFlow records. Read-only: scanning never executes stock movements.</p>
        </div>
        <span className="badge badge-amber">Read-only lookup</span>
      </div>

      {!canScan ? <div className="alert alert-warning" style={{ maxWidth: 960 }}>A relevant read permission (products.read or warehouses.read) is required.</div> : null}

      {canScan ? (
        <div className="card card-pad" style={{ maxWidth: 960, marginBottom: 16 }}>
          <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
            <button className={`btn ${mode === 'manual' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setMode('manual')} type="button">Manual code</button>
            <button className={`btn ${mode === 'payload' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setMode('payload')} type="button">QR payload</button>
            <button className="btn btn-secondary" type="button" onClick={() => void startCameraScan()} disabled={scanning}>{scanning ? 'Scanning camera...' : 'Scan with camera'}</button>
          </div>

          {cameraError ? <div className="alert alert-warning" style={{ marginBottom: 12 }}>{cameraError}</div> : null}

          <form onSubmit={submit} style={{ display: 'grid', gap: 12 }}>
            {mode === 'manual' ? (
              <>
                <label style={{ display: 'grid', gap: 4, fontSize: 12, color: 'var(--text-muted)' }}>
                  Entity type
                  <select className="input" value={entityType} onChange={(e) => setEntityType(e.target.value as any)}>
                    <option value="product">Product (SKU)</option>
                    <option value="lot">Lot (lot number)</option>
                    <option value="serial">Serial (serial number)</option>
                    <option value="warehouse">Warehouse (code)</option>
                    <option value="location">Location (code)</option>
                  </select>
                </label>
                <label style={{ display: 'grid', gap: 4, fontSize: 12, color: 'var(--text-muted)' }}>
                  Code
                  <input className="input" value={code} onChange={(e) => setCode(e.target.value)} placeholder={entityType === 'product' ? 'SKU' : entityType === 'warehouse' ? 'Warehouse code' : entityType === 'location' ? 'Location code' : 'Code'} required />
                </label>
                {entityType === 'location' ? (
                  <label style={{ display: 'grid', gap: 4, fontSize: 12, color: 'var(--text-muted)' }}>
                    Warehouse ID (optional; required if location code is ambiguous)
                    <input className="input" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} placeholder="Warehouse UUID" />
                  </label>
                ) : null}
              </>
            ) : (
              <label style={{ display: 'grid', gap: 4, fontSize: 12, color: 'var(--text-muted)' }}>
                QR payload
                <textarea className="input" value={payload} onChange={(e) => setPayload(e.target.value)} placeholder="stockflow://scan/v1/product/<uuid>" rows={3} required />
              </label>
            )}
            <div>
              <button className="btn btn-primary" type="submit" disabled={resolve.isPending}>{resolve.isPending ? 'Resolving...' : 'Resolve'}</button>
            </div>
          </form>
          <div style={{ marginTop: 12, fontSize: 12, color: 'var(--text-muted)' }}>
            Supported QR format: <span className="mono">stockflow://scan/v1/&lt;entityType&gt;/&lt;uuid&gt;</span>. Unsupported/invalid/unknown codes return safe errors. No stock mutation is performed.
          </div>
        </div>
      ) : null}

      {err ? (
        <div className="alert alert-danger" style={{ maxWidth: 960, marginBottom: 16 }}>
          <div style={{ fontWeight: 600 }}>{err.code || 'Error'}</div>
          <div>{err.message}</div>
          {ambiguous?.length ? (
            <div style={{ marginTop: 8 }}>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>Candidates (no automatic selection):</div>
              <ul style={{ paddingLeft: 18 }}>
                {ambiguous.map((c: any) => <li key={c.entityId}><span className="mono">{c.entityType}</span> {c.sku || c.lotNumber || c.serialNumber || c.code || c.entityId} <span className="mono" style={{ fontSize: 11 }}>{c.entityId}</span></li>)}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}

      {resolve.data ? (
        <div className="card card-pad" style={{ maxWidth: 960 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'start', marginBottom: 12 }}>
            <div>
              <div style={{ fontWeight: 600 }}>Resolved {resolve.data.entityType}</div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Resolved by {resolve.data.resolvedBy}. Read-only result.</div>
            </div>
            <span className="badge badge-green">FOUND</span>
          </div>
          <div className="table-wrap" style={{ marginBottom: 12 }}>
            <table className="table"><tbody>
              {Object.entries(resolve.data.entity).map(([k, v]) => (
                <tr key={k}><th style={{ width: 220 }}>{k}</th><td style={{ whiteSpace: 'pre-wrap' }}>{typeof v === 'object' ? JSON.stringify(v) : String(v ?? '')}</td></tr>
              ))}
            </tbody></table>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {resolve.data.actions.map((a) => <Link key={a.route + a.label} className="btn btn-secondary" to={a.route}>{a.label}</Link>)}
            {resolve.data.actions.length === 0 ? <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>No navigation actions available for your permissions.</span> : null}
          </div>
          <div style={{ marginTop: 12, fontSize: 12, color: 'var(--text-muted)' }}>To perform an operation, use the existing authorized workflow. This scan screen does not execute movements.</div>
        </div>
      ) : null}
    </div>
  );
}
