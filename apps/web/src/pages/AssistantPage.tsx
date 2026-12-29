import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';

type Citation = {
  invoiceId: string;
  invoiceNumber: string | null;
  supplierName: string | null;
  sourceType: string;
  pageNumber: number | null;
  fieldName: string | null;
  snippet: string;
  score: number;
};
type ChatResponse = {
  status: string;
  answer: string;
  sources?: Array<{ type: string; ref: string }>;
  citations?: Citation[];
  toolCalls?: Array<{ name: string; ok: boolean; args?: any; resultCount?: number; error?: string }>;
  model?: string;
  llm?: { used: boolean; reason?: string };
  limitations?: string[];
};

export function AssistantPage() {
  const { hasPermission } = useAuth();
  const canUse = hasPermission('reports.read');
  const [message, setMessage] = useState('');
  const [history, setHistory] = useState<Array<{ role: 'user' | 'assistant'; text: string; meta?: any }>>([]);
  const status = useQuery({ queryKey: ['assistant-status'], queryFn: () => api.get<any>('/api/v1/assistant/status'), enabled: canUse, retry: false });
  const ragStatus = useQuery({ queryKey: ['assistant-rag-status'], queryFn: () => api.get<any>('/api/v1/assistant/rag/status'), enabled: canUse && hasPermission('invoices.read'), retry: false });
  const chat = useMutation({
    mutationFn: (msg: string) => api.post<ChatResponse>('/api/v1/assistant/chat', { message: msg }),
    onSuccess: (data, msg) => setHistory((h) => [...h, { role: 'assistant', text: data.answer, meta: { ...data, question: msg } }]),
  });

  function sendText(msgRaw: string) {
    const msg = msgRaw.trim();
    if (!msg || chat.isPending) return;
    setHistory((h) => [...h, { role: 'user', text: msg }]);
    setMessage('');
    chat.mutate(msg);
  }

  function send(e: React.FormEvent) {
    e.preventDefault();
    sendText(message);
  }

  const lastUser = [...history].reverse().find((m) => m.role === 'user')?.text ?? '';
  const allowedTools = Array.isArray(status.data?.allowedTools) ? status.data.allowedTools : ['stock_risk_summary', 'reorder_summary', 'forecast_readiness_summary', 'product_lookup', 'open_purchase_orders_summary', 'sales_summary', 'manufacturing_summary', 'intelligence_signals_summary'];

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Local AI Assistant</h1>
          <p className="page-subtitle">Read-only assistant using local Ollama. Tenant-scoped, permission-checked tools only. No cloud, no mutations.</p>
        </div>
        <span className={`badge ${status.data?.available ? 'badge-green' : 'badge-amber'}`}>{status.data?.available ? 'Ollama available' : 'Ollama unavailable / degraded'}</span>
      </div>

      {!canUse ? <div className="alert alert-warning" style={{ maxWidth: 960 }}>The <span className="mono">reports.read</span> permission is required.</div> : null}

      {canUse ? (
        <>
          <div className="card card-pad" style={{ maxWidth: 960, marginBottom: 16 }}>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', display: 'grid', gap: 4 }}>
              <div><strong>Status:</strong> {status.isLoading ? 'Checking local Ollama...' : status.data?.available ? `Available (${status.data?.baseUrl}) model=${status.data?.configuredModel}` : `Unavailable (${status.data?.reason || (status.error as any)?.message || 'unknown'}). Degraded fallback will show tool evidence when possible.`}</div>
              <div><strong>Allowed read-only tools:</strong> {allowedTools.join(', ')}.</div>
              <div><strong>Safety:</strong> No direct DB access by model, no SQL/shell/filesystem tools, no write tools, bounded input/output, local Ollama only, tenant-scoped + permission-checked.</div>
              <div><strong>Invoice RAG (V1 local/test):</strong> {hasPermission('invoices.read') ? (ragStatus.isLoading ? 'Checking...' : ragStatus.data ? `Ready (validated invoices only). Indexed docs=${ragStatus.data.indexedDocuments ?? 0}, chunks=${ragStatus.data.indexedChunks ?? 0}, eligible validated=${ragStatus.data.eligibleValidatedInvoices ?? 0}. ${ragStatus.data.pgvectorAvailable ? 'pgvector enabled' : 'pgvector unavailable: app cosine fallback'}.` : `Unavailable (${(ragStatus.error as any)?.message || 'unknown'}).`) : 'Requires invoices.read permission.'}</div>
            </div>
          </div>

          <div className="card card-pad" style={{ maxWidth: 960, marginBottom: 16, minHeight: 240 }}>
            {history.length === 0 ? (
              <div className="empty-state">
                <div className="empty-state-title">Ask a read-only ERP question (FR/EN)</div>
                <div className="empty-state-desc">Examples: "Quels produits risquent la rupture ?" · "Which purchase orders are delayed?" · "Show recent shipments" · "Résume les anomalies inventaire" · "Find product SKU-001".</div>
              </div>
            ) : null}
            <div style={{ display: 'grid', gap: 12 }}>
              {history.map((m, i) => (
                <div key={i} style={{ padding: 12, border: '1px solid var(--border)', borderRadius: 8, background: m.role === 'user' ? 'var(--surface)' : 'var(--surface-2)' }}>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 6 }}>{m.role === 'user' ? 'You' : 'Assistant (advisory)'}</div>
                  <div style={{ whiteSpace: 'pre-wrap', fontSize: 13 }}>{m.text}</div>
                  {m.meta?.toolCalls?.length ? (
                    <div style={{ marginTop: 8, fontSize: 11, color: 'var(--text-muted)' }}>
                      <strong>Tools/evidence:</strong> {m.meta.toolCalls.map((t: any) => `${t.name}${t.ok ? ` (ok${typeof t.resultCount === 'number' ? `, ${t.resultCount} items` : ''})` : ` (failed${t.error ? `: ${t.error}` : ''})`}`).join(' · ')}
                    </div>
                  ) : null}
                  {m.meta?.status ? <div style={{ marginTop: 4, fontSize: 11, color: 'var(--text-muted)' }}><strong>Status:</strong> {m.meta.status}{m.meta.llm?.used === false ? ` (LLM: ${m.meta.llm.reason || 'unavailable'})` : ''}{m.meta.model ? ` · model: ${m.meta.model}` : ''}{typeof m.meta.durationMs === 'number' ? ` · ${m.meta.durationMs}ms` : ''}</div> : null}
                  {m.meta?.limitations?.length ? <div style={{ marginTop: 4, fontSize: 11, color: 'var(--text-muted)' }}><strong>Limits:</strong> {m.meta.limitations.join(' ')}</div> : null}
                </div>
              ))}
            </div>
          </div>

          <div className="card card-pad" style={{ maxWidth: 960 }}>
            <form onSubmit={send} style={{ display: 'grid', gap: 10 }}>
              <label style={{ display: 'grid', gap: 4, fontSize: 12, color: 'var(--text-muted)' }}>
                Message
                <textarea className="input" rows={3} value={message} onChange={(e) => setMessage(e.target.value)} maxLength={2000} placeholder="Ask about stock, reorder, shipments, POs, production, quality/returns, anomalies..." />
              </label>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <button className="btn btn-primary" type="submit" disabled={chat.isPending || !message.trim()}>{chat.isPending ? 'Working...' : 'Send'}</button>
                <button className="btn btn-secondary" type="button" disabled={chat.isPending || !lastUser} onClick={() => sendText(lastUser)}>Retry last</button>
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Advisory only. For actions, use existing authorized screens.</span>
              </div>
            </form>
            {chat.isError ? <div className="alert alert-danger" style={{ marginTop: 12 }}>{(chat.error as any)?.message || 'Assistant request failed.'} <button className="btn btn-secondary" type="button" style={{ marginLeft: 8 }} disabled={chat.isPending || !lastUser} onClick={() => sendText(lastUser)}>Retry</button></div> : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
