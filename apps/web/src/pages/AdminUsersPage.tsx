import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { LookupSelect } from '../components/LookupSelect';
import { RoleTaskMatrix } from '../components/RoleTaskMatrix';

type User = { id: string; email: string; firstName?: string | null; lastName?: string | null; status: string };
type Role = { id: string; code?: string; name: string; description?: string | null; isSystemRole?: boolean; permissions?: string[] };
type Invitation = { id: string; email: string; status: string; roleId?: string; expiresAt?: string };

export function AdminUsersPage() {
  const { hasPermission } = useAuth();
  const qc = useQueryClient();
  const [tab, setTab] = useState<'Users' | 'Roles' | 'Invitations'>('Users');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const ok = (m: string) => { setMsg(m); setErr(null); };
  const bad = (e: unknown) => { const er = e as ApiError; setErr(er?.status === 403 ? 'Permission denied.' : er?.message || 'Request failed.'); setMsg(null); };

  const usersQ = useQuery({ queryKey: ['admin-users'], queryFn: () => api.get<{ items: User[] } | User[]>('/api/v1/admin/users'), enabled: hasPermission('users.read') });
  const rolesQ = useQuery({ queryKey: ['admin-roles'], queryFn: () => api.get<{ items: Role[] } | Role[]>('/api/v1/admin/roles'), enabled: hasPermission('roles.read') || hasPermission('users.read') });
  const invQ = useQuery({ queryKey: ['admin-invitations'], queryFn: () => api.get<{ items: Invitation[] } | Invitation[]>('/api/v1/admin/invitations'), enabled: hasPermission('users.read') });
  const users: User[] = Array.isArray(usersQ.data) ? usersQ.data : (usersQ.data?.items || []);
  const roles: Role[] = Array.isArray(rolesQ.data) ? rolesQ.data : (rolesQ.data?.items || []);
  const invitations: Invitation[] = Array.isArray(invQ.data) ? invQ.data : (invQ.data?.items || []);

  const [invite, setInvite] = useState({ email: '', displayName: '', roleId: '' });
  const [assign, setAssign] = useState({ userId: '', roleId: '' });
  const [selectedUserId, setSelectedUserId] = useState('');
  const [roleForm, setRoleForm] = useState({ code: '', name: '', description: '' });
  const [permForm, setPermForm] = useState({ roleId: '', permissionCode: '' });
  const [revokeInvId, setRevokeInvId] = useState('');
  const [editRole, setEditRole] = useState({ roleId: '', name: '', description: '' });

  const mInvite = useMutation({ mutationFn: () => api.post('/api/v1/admin/users/invite', { email: invite.email.trim(), displayName: invite.displayName.trim(), roleId: invite.roleId }), onSuccess: () => { ok('Invitation created.'); setInvite({ email: '', displayName: '', roleId: '' }); qc.invalidateQueries({ queryKey: ['admin-invitations'] }); }, onError: bad });
  const mAssign = useMutation({ mutationFn: () => api.post(`/api/v1/admin/users/${assign.userId}/roles/assign`, { roleId: assign.roleId }), onSuccess: () => { ok('Role assigned.'); qc.invalidateQueries({ queryKey: ['admin-users'] }); }, onError: bad });
  const mRemove = useMutation({ mutationFn: () => api.post(`/api/v1/admin/users/${assign.userId}/roles/remove`, { roleId: assign.roleId }), onSuccess: () => { ok('Role removed.'); qc.invalidateQueries({ queryKey: ['admin-users'] }); }, onError: bad });
  const runUser = async (label: string, path: string) => { if (busy) return; setBusy(label); try { await api.post(path, {}); ok(label + ' succeeded.'); qc.invalidateQueries({ queryKey: ['admin-users'] }); } catch (e) { bad(e); } finally { setBusy(null);} };
  const refreshRoles = () => { qc.invalidateQueries({ queryKey: ['admin-roles'] }); qc.invalidateQueries({ queryKey: ['lookup', '/api/v1/admin/roles'] }); };
  const mCreateRole = useMutation({ mutationFn: () => api.post('/api/v1/admin/roles', { code: roleForm.code.trim(), name: roleForm.name.trim(), description: roleForm.description.trim() || undefined }), onSuccess: () => { ok('Role created.'); setRoleForm({ code: '', name: '', description: '' }); refreshRoles(); }, onError: bad });
  const mGrant = useMutation({ mutationFn: () => api.post(`/api/v1/admin/roles/${permForm.roleId}/permissions/grant`, { permissionCode: permForm.permissionCode.trim() }), onSuccess: () => { ok('Permission granted.'); qc.invalidateQueries({ queryKey: ['admin-roles'] }); }, onError: bad });
  const mRevoke = useMutation({ mutationFn: () => api.post(`/api/v1/admin/roles/${permForm.roleId}/permissions/revoke`, { permissionCode: permForm.permissionCode.trim() }), onSuccess: () => { ok('Permission revoked.'); qc.invalidateQueries({ queryKey: ['admin-roles'] }); }, onError: bad });
  const mRevokeInv = useMutation({ mutationFn: () => api.post(`/api/v1/admin/invitations/${revokeInvId}/revoke`, {}), onSuccess: () => { ok('Invitation revoked.'); setRevokeInvId(''); qc.invalidateQueries({ queryKey: ['admin-invitations'] }); }, onError: bad });
  const mUpdateRole = useMutation({ mutationFn: () => api.post(`/api/v1/admin/roles/${editRole.roleId}/update`, { ...(editRole.name.trim()?{name:editRole.name.trim()}:{}), ...(editRole.description.trim()?{description:editRole.description.trim()}:{}) }), onSuccess: () => { ok('Role updated.'); refreshRoles(); }, onError: bad });

  return (
    <div className="page">
      <div className="page-header"><div><h1 className="page-title">Users & Access</h1><p className="page-subtitle">Tenant users, roles, and invitations. Backend-authoritative; no platform org provisioning.</p></div></div>
      {msg && <div className="alert alert-success" style={{ marginBottom: 12 }}>{msg}</div>}
      {err && <div className="alert alert-danger" style={{ marginBottom: 12 }}>{err}</div>}
      <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
        {(['Users', 'Roles', 'Invitations'] as const).map(t => <button key={t} className={"btn " + (tab === t ? 'btn-primary' : 'btn-secondary')} onClick={() => setTab(t)}>{t}</button>)}
      </div>

      {tab === 'Users' && <div style={{ display: 'grid', gap: 16 }}>
        <div className="card card-pad">
          <div style={{ fontWeight: 600, marginBottom: 12 }}>Role assignment / user actions</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 12 }}>
            <LookupSelect label="User" required value={assign.userId} onChange={v => { setAssign({ ...assign, userId: v }); setSelectedUserId(v); }} path="/api/v1/admin/users" getOption={(u: any) => ({ value: u.id, label: u.email, hint: u.status })} />
            <LookupSelect label="Role" required value={assign.roleId} onChange={v => setAssign({ ...assign, roleId: v })} path="/api/v1/admin/roles" getOption={(r: any) => ({ value: r.id, label: r.name, hint: r.isSystemRole ? 'system' : undefined })} />
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
            <button className="btn btn-primary" disabled={mAssign.isPending || !assign.userId || !assign.roleId || !hasPermission('users.manage')} onClick={() => mAssign.mutate()}>Assign role</button>
            <button className="btn btn-secondary" disabled={mRemove.isPending || !assign.userId || !assign.roleId || !hasPermission('users.manage')} onClick={() => mRemove.mutate()}>Remove role</button>
            <button className="btn btn-secondary" disabled={!assign.userId || !hasPermission('users.manage') || !!busy} onClick={() => runUser('Deactivate user', `/api/v1/admin/users/${assign.userId}/deactivate`)}>Deactivate</button>
            <button className="btn btn-secondary" disabled={!assign.userId || !hasPermission('users.manage') || !!busy} onClick={() => runUser('Reactivate user', `/api/v1/admin/users/${assign.userId}/reactivate`)}>Reactivate</button>
          </div>
          <div className="field-hint" style={{ marginTop: 8 }}>Requires appropriate admin permissions; backend enforces tenant isolation and authorization.</div>
        </div>
        <div className="card">
          {usersQ.isLoading ? <div style={{ padding: 20 }}><div className="skeleton" style={{ height: 14, width: '40%' }} /></div> : null}
          {usersQ.isError ? <div style={{ padding: 16 }}><div className="alert alert-danger">Failed to load users. {(usersQ.error as ApiError)?.status === 403 ? 'You do not have permission to view users.' : (usersQ.error as ApiError)?.message}</div></div> : null}
          {!usersQ.isLoading && !usersQ.isError ? <div className="table-wrap"><table className="table"><thead><tr><th>Name</th><th>Email</th><th>Status</th><th>ID</th><th></th></tr></thead><tbody>
            {users.map(u => (<tr key={u.id} style={selectedUserId === u.id ? { background: 'var(--accent-soft)' } : undefined}><td style={{ fontWeight: 500 }}>{[u.firstName, u.lastName].filter(Boolean).join(' ') || '—'}</td><td>{u.email}</td><td><span className={"badge " + (u.status === 'ACTIVE' ? 'badge-green' : 'badge-neutral')}>{u.status}</span></td><td className="mono muted">{u.id}</td><td><button className="btn btn-ghost btn-sm" onClick={() => { setSelectedUserId(u.id); setAssign(a => ({ ...a, userId: u.id })); }}>Select</button></td></tr>))}
            {users.length === 0 ? <tr><td colSpan={5}><div className="empty-state"><div className="empty-state-title">No users</div></div></td></tr> : null}
          </tbody></table></div> : null}
        </div>
      </div>}

      {tab === 'Roles' && <div style={{ display: 'grid', gap: 16 }}>
        <RoleTaskMatrix roles={roles} />
        <div className="card card-pad">
          <div style={{ fontWeight: 600, marginBottom: 12 }}>Create / update role & permissions</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 12, marginBottom: 12 }}>
            <LookupSelect label="Role to edit" value={editRole.roleId} onChange={v => { const r=roles.find(x=>x.id===v); setEditRole({ roleId:v, name:r?.name||'', description:r?.description||'' }); }} path="/api/v1/admin/roles" getOption={(r: any) => ({ value: r.id, label: r.name })} />
            <label className="field"><span className="field-label">Name</span><input className="input" value={editRole.name} onChange={e => setEditRole({ ...editRole, name: e.target.value })} /></label>
            <label className="field"><span className="field-label">Description</span><input className="input" value={editRole.description} onChange={e => setEditRole({ ...editRole, description: e.target.value })} /></label>
            <div style={{ display: 'flex', alignItems: 'end' }}><button className="btn btn-secondary" disabled={mUpdateRole.isPending || !editRole.roleId || !hasPermission('roles.manage')} onClick={() => mUpdateRole.mutate()}>Update role</button></div>
          </div>
          <div style={{ fontWeight: 600, marginBottom: 12 }}>Create role / manage permissions</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 12 }}>
            <label className="field"><span className="field-label">Role code *</span><input className="input mono" value={roleForm.code} onChange={e => setRoleForm({ ...roleForm, code: e.target.value })} placeholder="e.g. STOCK_READER" /></label>
            <label className="field"><span className="field-label">Role name *</span><input className="input" value={roleForm.name} onChange={e => setRoleForm({ ...roleForm, name: e.target.value })} /></label>
            <label className="field"><span className="field-label">Description</span><input className="input" value={roleForm.description} onChange={e => setRoleForm({ ...roleForm, description: e.target.value })} /></label>
            <div style={{ display: 'flex', alignItems: 'end' }}><button className="btn btn-primary" disabled={mCreateRole.isPending || !roleForm.code.trim() || !roleForm.name.trim() || !hasPermission('roles.manage')} onClick={() => mCreateRole.mutate()}>Create role</button></div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 12, marginTop: 12 }}>
            <LookupSelect label="Role (permission action)" required value={permForm.roleId} onChange={v => setPermForm({ ...permForm, roleId: v })} path="/api/v1/admin/roles" getOption={(r: any) => ({ value: r.id, label: r.name })} />
            <label className="field"><span className="field-label">Permission code</span><input className="input mono" value={permForm.permissionCode} onChange={e => setPermForm({ ...permForm, permissionCode: e.target.value })} placeholder="e.g. inventory.read" /></label>
            <div style={{ display: 'flex', alignItems: 'end', gap: 8 }}>
              <button className="btn btn-secondary" disabled={mGrant.isPending || !permForm.roleId || !permForm.permissionCode.trim() || !hasPermission('roles.manage')} onClick={() => mGrant.mutate()}>Grant</button>
              <button className="btn btn-secondary" disabled={mRevoke.isPending || !permForm.roleId || !permForm.permissionCode.trim() || !hasPermission('roles.manage')} onClick={() => mRevoke.mutate()}>Revoke</button>
              <button className="btn btn-danger" disabled={!permForm.roleId || !hasPermission('roles.manage') || !!busy} onClick={async () => { if (!confirm('Delete this role?') || busy) return; setBusy('delete-role'); try { await api.post(`/api/v1/admin/roles/${permForm.roleId}/delete`, {}); ok('Role deleted.'); refreshRoles(); } catch (e) { bad(e); } finally { setBusy(null);} }}>Delete role</button>
            </div>
          </div>
          <div className="field-hint" style={{ marginTop: 8 }}>Role permission CRUD uses real backend endpoints. System roles may be restricted by backend rules.</div>
        </div>
        <div className="card">
          {rolesQ.isLoading ? <div style={{ padding: 20 }}><div className="skeleton" style={{ height: 14, width: '40%' }} /></div> : null}
          {rolesQ.isError ? <div style={{ padding: 16 }}><div className="alert alert-danger">Failed to load roles. {(rolesQ.error as ApiError)?.status === 403 ? 'Permission denied.' : (rolesQ.error as ApiError)?.message}</div></div> : null}
          {!rolesQ.isLoading && !rolesQ.isError ? <div className="table-wrap"><table className="table"><thead><tr><th>Name</th><th>System</th><th>Description</th><th>ID</th></tr></thead><tbody>
            {roles.map(r => (<tr key={r.id}><td style={{ fontWeight: 500 }}>{r.name}</td><td><span className={"badge " + (r.isSystemRole ? 'badge-accent' : 'badge-neutral')}>{r.isSystemRole ? 'System' : 'Custom'}</span></td><td className="secondary">{r.description || '—'}</td><td className="mono muted">{r.id}</td></tr>))}
            {roles.length === 0 ? <tr><td colSpan={4}><div className="empty-state"><div className="empty-state-title">No roles</div></div></td></tr> : null}
          </tbody></table></div> : null}
        </div>
      </div>}

      {tab === 'Invitations' && <div style={{ display: 'grid', gap: 16 }}>
        <div className="card card-pad">
          <div style={{ fontWeight: 600, marginBottom: 12 }}>Invite user</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 12 }}>
            <label className="field"><span className="field-label">Email *</span><input className="input" type="email" value={invite.email} onChange={e => setInvite({ ...invite, email: e.target.value })} /></label>
            <label className="field"><span className="field-label">Display name *</span><input className="input" value={invite.displayName} onChange={e => setInvite({ ...invite, displayName: e.target.value })} /></label>
            <LookupSelect label="Role" required value={invite.roleId} onChange={v => setInvite({ ...invite, roleId: v })} path="/api/v1/admin/roles" getOption={(r: any) => ({ value: r.id, label: r.name })} />
          </div>
          <div style={{ marginTop: 12, display:'flex', gap:8, flexWrap:'wrap', alignItems:'end' }}>
            <button className="btn btn-primary" disabled={mInvite.isPending || !invite.email || !invite.displayName.trim() || !invite.roleId || !hasPermission('users.manage')} onClick={() => mInvite.mutate()}>{mInvite.isPending ? 'Inviting…' : 'Create invitation'}</button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px,1fr) auto', gap: 12, marginTop: 12, alignItems:'end' }}>
            <LookupSelect label="Invitation to revoke" value={revokeInvId} onChange={setRevokeInvId} path="/api/v1/admin/invitations" getOption={(i: any) => ({ value: i.id, label: i.email, hint: i.status })} />
            <button className="btn btn-danger" disabled={mRevokeInv.isPending || !revokeInvId || !hasPermission('users.manage')} onClick={() => { if (confirm('Revoke this invitation?')) mRevokeInv.mutate(); }}>Revoke invitation</button>
          </div>
          <div className="field-hint" style={{ marginTop: 8 }}>Invitation acceptance uses the existing backend token flow; platform org provisioning remains out of scope.</div>
        </div>
        <div className="card">
          {invQ.isLoading ? <div style={{ padding: 20 }}><div className="skeleton" style={{ height: 14, width: '40%' }} /></div> : null}
          {invQ.isError ? <div style={{ padding: 16 }}><div className="alert alert-danger">Failed to load invitations. {(invQ.error as ApiError)?.status === 403 ? 'Permission denied.' : (invQ.error as ApiError)?.message}</div></div> : null}
          {!invQ.isLoading && !invQ.isError ? <div className="table-wrap"><table className="table"><thead><tr><th>Email</th><th>Status</th><th>Role ID</th><th>ID</th></tr></thead><tbody>
            {invitations.map(i => (<tr key={i.id}><td>{i.email}</td><td><span className="badge badge-neutral">{i.status}</span></td><td className="mono muted">{i.roleId || '—'}</td><td className="mono muted">{i.id}</td></tr>))}
            {invitations.length === 0 ? <tr><td colSpan={4}><div className="empty-state"><div className="empty-state-title">No invitations</div></div></td></tr> : null}
          </tbody></table></div> : null}
        </div>
      </div>}
    </div>
  );
}
