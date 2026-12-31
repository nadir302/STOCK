import { Link } from 'react-router-dom';
import { countTasksForPermissions, tasksForPermissions } from '../lib/roleTasks';

export function MyTasks({ permissions }: { permissions: readonly string[] }) {
  const groups = tasksForPermissions(permissions);
  const total = countTasksForPermissions(permissions);
  if (groups.length === 0) return null;

  return (
    <section className="card card-pad" style={{ marginBottom: 20 }} aria-label="Tâches disponibles pour votre rôle">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'baseline', marginBottom: 14, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontWeight: 700, fontSize: 16 }}>Vos tâches par rôle</div>
          <div className="field-hint" style={{ marginTop: 2 }}>
            {total} action(s) et accès disponibles selon vos permissions.
          </div>
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', gap: 12 }}>
        {groups.map((group) => (
          <div key={group.module} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 12, background: 'var(--bg, transparent)' }}>
            <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 10 }}>{group.module}</div>
            <div style={{ display: 'grid', gap: 6 }}>
              {group.tasks.slice(0, 8).map((task) =>
                task.route ? (
                  <Link key={task.id} to={task.route} className="btn btn-secondary btn-sm" style={{ justifyContent: 'flex-start', whiteSpace: 'normal', textAlign: 'left' }}>
                    {task.label}
                  </Link>
                ) : (
                  <div key={task.id} style={{ fontSize: 13, color: 'var(--text-secondary)', padding: '4px 2px' }}>{task.label}</div>
                ),
              )}
              {group.tasks.length > 8 ? (
                <div className="field-hint" style={{ paddingTop: 2 }}>+ {group.tasks.length - 8} autre(s) action(s) dans les modules correspondants.</div>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
