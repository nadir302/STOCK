import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';

type Props = {
  label: string;
  value: string;
  onChange: (v: string) => void;
  path: string;
  enabled?: boolean;
  placeholder?: string;
  getOption: (item: any) => { value: string; label: string; hint?: string };
  required?: boolean;
  allowEmpty?: boolean;
  emptyLabel?: string;
};

export function LookupSelect({ label, value, onChange, path, enabled = true, placeholder, getOption, required, allowEmpty = true, emptyLabel = 'Select…' }: Props) {
  const q = useQuery({ queryKey: ['lookup', path], queryFn: () => api.get<any>(path), enabled });
  const rows: any[] = Array.isArray(q.data) ? q.data : (q.data?.items || []);
  const options = rows.map(getOption).filter(o => o.value);
  const missingSelected = value && !options.some(o => o.value === value);

  return (
    <label className="field">
      <span className="field-label">{label}{required ? ' *' : ''}</span>
      <select className="select" value={value} onChange={e => onChange(e.target.value)} disabled={!enabled || q.isLoading}>
        {allowEmpty && <option value="">{q.isLoading ? 'Loading…' : (placeholder || emptyLabel)}</option>}
        {missingSelected && <option value={value}>{value} (current)</option>}
        {options.map(o => <option key={o.value} value={o.value}>{o.label}{o.hint ? ` — ${o.hint}` : ''}</option>)}
      </select>
      {q.isError && <span className="field-error">Could not load options (permission or network). You can still use a known ID.</span>}
      {!q.isLoading && !q.isError && options.length === 0 && <span className="field-hint">No records available.</span>}
    </label>
  );
}
