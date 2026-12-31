import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ROLE_TASK_GROUPS, taskAllowed, type RoleTask } from '../lib/roleTasks';

export type MatrixRole = {
  id: string;
  code?: string;
  name: string;
  isSystemRole?: boolean;
  permissions?: string[];
};

function roleLabel(role: MatrixRole): string {
  return role.code ? `${role.name} (${role.code})` : role.name;
}

export function RoleTaskMatrix({ roles }: { roles: MatrixRole[] }) {
  const [selectedRoleId, setSelectedRoleId] = useState('');
  const selectedRole = useMemo(
    () => roles.find((r) => r.id === selectedRoleId) ?? roles[0],
    [roles, selectedRoleId],
  );

  if (roles.length === 0) {
    return (
      <div className="card card-pad">
        <div style={{ fontWeight: 600, marginBottom: 8 }}>Matrice des tâches par rôle</div>
        <div className="muted">Aucun rôle disponible. Vérifie les permissions `roles.read` et le chargement de la liste.</div>
      </div>
    );
  }

  const selectedPermissions = selectedRole?.permissions ?? [];

  return (
    <div className="card card-pad" style={{ display: 'grid', gap: 16 }}>
      <div>
        <div style={{ fontWeight: 600, marginBottom: 4 }}>Matrice des tâches par rôle</div>
        <div className="field-hint">
          Chaque coche correspond à une permission réelle de l’API. Les tâches sans lien sont des actions de configuration ou des actions réalisées dans les formulaires des modules.
        </div>
      </div>

      <div className="table-wrap" style={{ maxHeight: 520, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 10 }}>
        <table className="table" style={{ minWidth: 760, borderCollapse: 'collapse' }}>
          <thead style={{ position: 'sticky', top: 0, background: 'var(--surface, #fff)', zIndex: 1 }}>
            <tr>
              <th style={{ minWidth: 280 }}>Tâche / module</th>
              {roles.map((role) => (
                <th key={role.id} style={{ textAlign: 'center', minWidth: 130 }} title={roleLabel(role)}>
                  <div style={{ fontWeight: 600, fontSize: 12 }}>{role.code || role.name}</div>
                  {role.isSystemRole ? <span className="badge badge-accent" style={{ marginTop: 4 }}>System</span> : null}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ROLE_TASK_GROUPS.map((group) => (
              <GroupRows key={group.module} groupModule={group.module} tasks={group.tasks} roles={roles} />
            ))}
          </tbody>
        </table>
      </div>

      {selectedRole ? (
        <div style={{ display: 'grid', gap: 10 }}>
          <div style={{ display: 'flex', gap: 12, alignItems: 'end', flexWrap: 'wrap' }}>
            <label className="field" style={{ minWidth: 280, margin: 0 }}>
              <span className="field-label">Détail des tâches du rôle</span>
              <select className="select" value={selectedRole.id} onChange={(e) => setSelectedRoleId(e.target.value)}>
                {roles.map((role) => (
                  <option key={role.id} value={role.id}>{roleLabel(role)}</option>
                ))}
              </select>
            </label>
            <div className="field-hint" style={{ margin: 0 }}>
              {selectedPermissions.length} permission(s) effective(s)
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', gap: 12 }}>
            {ROLE_TASK_GROUPS.map((group) => {
              const tasks = group.tasks.filter((task) => taskAllowed(selectedPermissions, task));
              if (tasks.length === 0) return null;
              return (
                <div key={group.module} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 12 }}>
                  <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 8 }}>{group.module}</div>
                  <div style={{ display: 'grid', gap: 6 }}>
                    {tasks.map((task) => (
                      <TaskLink key={task.id} task={task} />
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function GroupRows({ groupModule, tasks, roles }: { groupModule: string; tasks: readonly RoleTask[]; roles: MatrixRole[] }) {
  return (
    <>
      <tr>
        <td colSpan={roles.length + 1} style={{ background: 'var(--accent-soft)', fontWeight: 700, fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.03em' }}>
          {groupModule}
        </td>
      </tr>
      {tasks.map((task) => (
        <tr key={task.id}>
          <td style={{ fontSize: 13 }}>
            <div style={{ fontWeight: 500 }}>{task.label}</div>
            {task.anyOf?.length ? <div className="field-hint" style={{ marginTop: 2 }}>{task.anyOf.join(' · ')}</div> : null}
          </td>
          {roles.map((role) => {
            const allowed = taskAllowed(role.permissions ?? [], task);
            return (
              <td key={role.id} style={{ textAlign: 'center' }}>
                <span aria-label={allowed ? 'autorisé' : 'non autorisé'} title={allowed ? 'Autorisé' : 'Non autorisé'} style={{ color: allowed ? 'var(--success, #15803d)' : 'var(--text-muted)', fontWeight: 700 }}>
                  {allowed ? '✓' : '—'}
                </span>
              </td>
            );
          })}
        </tr>
      ))}
    </>
  );
}

function TaskLink({ task }: { task: RoleTask }) {
  const content = <>{task.label}</>;
  if (!task.route) return <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{content}</div>;
  return (
    <Link to={task.route} className="btn btn-secondary btn-sm" style={{ justifyContent: 'flex-start', whiteSpace: 'normal', textAlign: 'left' }}>
      {content}
    </Link>
  );
}
