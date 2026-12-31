import { describe, expect, it } from 'vitest';
import {
  ROLE_TASK_GROUPS,
  countTasksForPermissions,
  taskAllowed,
  tasksForPermissions,
} from './roleTasks';

describe('role task catalog', () => {
  it('has unique task ids and valid routes', () => {
    const ids = ROLE_TASK_GROUPS.flatMap((g) => g.tasks.map((t) => t.id));
    expect(new Set(ids).size).toBe(ids.length);
    for (const group of ROLE_TASK_GROUPS) {
      for (const task of group.tasks) {
        if (task.route) expect(task.route.startsWith('/')).toBe(true);
      }
    }
  });

  it('always exposes the dashboard task and filters permission-gated tasks', () => {
    const dashboard = ROLE_TASK_GROUPS.flatMap((g) => g.tasks).find((t) => t.id === 'dashboard.view');
    expect(dashboard).toBeDefined();
    expect(taskAllowed([], dashboard!)).toBe(true);

    const productsView = ROLE_TASK_GROUPS.flatMap((g) => g.tasks).find((t) => t.id === 'products.view')!;
    expect(taskAllowed([], productsView)).toBe(false);
    expect(taskAllowed(['products.read'], productsView)).toBe(true);
  });

  it('returns grouped tasks for a read-only role', () => {
    const groups = tasksForPermissions(['products.read', 'inventory.read', 'reports.read']);
    const labels = groups.flatMap((g) => g.tasks.map((t) => t.id));
    expect(labels).toContain('products.view');
    expect(labels).toContain('inventory.view');
    expect(labels).toContain('reports.view');
    expect(labels).not.toContain('products.manage');
    expect(labels).not.toContain('po.approve');
  });

  it('counts every task when all referenced permissions are granted', () => {
    const allPermissions = new Set<string>();
    for (const group of ROLE_TASK_GROUPS) {
      for (const task of group.tasks) {
        task.anyOf?.forEach((p) => allPermissions.add(p));
        task.allOf?.forEach((p) => allPermissions.add(p));
      }
    }
    const total = ROLE_TASK_GROUPS.reduce((sum, g) => sum + g.tasks.length, 0);
    expect(countTasksForPermissions([...allPermissions])).toBe(total);
  });
});
