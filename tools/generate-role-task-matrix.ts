/**
 * Generates docs/access/ROLE_TASK_MATRIX.md from the same task catalog and
 * role permission templates used by the application.
 *
 * Run from the repository root with Node 24+:
 *   node tools/generate-role-task-matrix.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROLE_TASK_GROUPS, taskAllowed, type RoleTask } from '../apps/web/src/lib/roleTasks.ts';
import { WORKSPACE_ROLE_TEMPLATES } from '../apps/api/src/access/workspace-roles.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const outFile = path.join(repoRoot, 'docs', 'access', 'ROLE_TASK_MATRIX.md');

type RoleView = {
  code: string;
  name: string;
  description: string;
  permissions: readonly string[] | '*';
};

const roles: RoleView[] = [
  {
    code: 'ORG_ADMIN',
    name: 'Administrateur organisation',
    description: 'Accès complet à tous les modules et à toutes les permissions du catalogue. Créé automatiquement avec une nouvelle organisation.',
    permissions: '*',
  },
  ...WORKSPACE_ROLE_TEMPLATES.map((role) => ({
    code: role.code,
    name: role.name,
    description: role.description,
    permissions: role.permissions,
  })),
];

function allowed(role: RoleView, task: RoleTask): boolean {
  return role.permissions === '*' || taskAllowed(role.permissions, task);
}

function taskCount(role: RoleView): number {
  return ROLE_TASK_GROUPS.reduce((sum, group) => sum + group.tasks.filter((task) => allowed(role, task)).length, 0);
}

function renderTask(task: RoleTask): string {
  const route = task.route ? ` → \`${task.route}\`` : '';
  const perms = task.anyOf?.length ? ` _(permission : ${task.anyOf.map((p) => `\`${p}\``).join(' ou ')})_` : '';
  return `- [x] ${task.label}${route}${perms}`;
}

const lines: string[] = [];
lines.push('# Matrice des tâches par rôle');
lines.push('');
lines.push('> Document généré automatiquement à partir de `apps/web/src/lib/roleTasks.ts` et `apps/api/src/access/workspace-roles.ts`.');
lines.push('> Ne pas éditer à la main : modifier le catalogue ou les permissions, puis lancer `node tools/generate-role-task-matrix.ts`.');
lines.push('');
lines.push('## Source de vérité');
lines.push('');
lines.push('- Les permissions sont appliquées par l’API (gardes `AuthGuard` + `PermissionsGuard` et fonctions SQL pour les opérations sensibles).');
lines.push('- L’interface filtre les menus, routes et actions avec ces mêmes permissions.');
lines.push('- Chaque nouvelle organisation reçoit `ORG_ADMIN` plus les 7 rôles métier ci-dessous.');
lines.push('- Le rôle historique `DEMO_ADMIN` de l’organisation de démonstration reste un rôle de démonstration large ; le modèle standard est `ORG_ADMIN` + les 7 rôles métier.');
lines.push('');
lines.push('## Affectation des rôles');
lines.push('');
lines.push('1. Ouvrir **Users & Access** (`/admin/users`), onglet **Users**.');
lines.push('2. Sélectionner un utilisateur dans le champ **User**.');
lines.push('3. Choisir un rôle dans **Role**, puis cliquer **Assign role**.');
lines.push('4. Pour inviter un nouveau collaborateur, utiliser l’onglet **Invitations** : email, nom, rôle, puis envoyer le lien d’acceptation.');
lines.push('5. Un utilisateur peut cumuler plusieurs rôles ; ses permissions sont alors l’union des permissions de ces rôles.');
lines.push('');
lines.push('Pour créer rapidement un compte de démonstration par rôle dans la base de test locale :');
lines.push('');
lines.push('```powershell');
lines.push('node apps/api/scripts/seed-role-demo-users.mjs --slug=<organization-slug>');
lines.push('```');
lines.push('');
lines.push('Le script refuse toute base autre que `localhost:5433/stockflow_test` et réinitialise le mot de passe temporaire des comptes de démonstration.');
lines.push('');
lines.push('## Vue d’ensemble');
lines.push('');
lines.push('| Rôle | Nom | Mission | Tâches autorisées |');
lines.push('|---|---|---|---:|');
for (const role of roles) {
  lines.push(`| \`${role.code}\` | ${role.name} | ${role.description} | ${taskCount(role)} |`);
}
lines.push('');
lines.push('## Matrice synthétique');
lines.push('');
lines.push('| Module / tâche | ' + roles.map((r) => r.code).join(' | ') + ' |');
lines.push('|---|' + roles.map(() => '---').join('|') + '|');
for (const group of ROLE_TASK_GROUPS) {
  lines.push(`| **${group.module}** | ${roles.map(() => '').join(' | ')} |`);
  for (const task of group.tasks) {
    const cells = roles.map((role) => (allowed(role, task) ? '✓' : '—'));
    lines.push(`| ${task.label} | ${cells.join(' | ')} |`);
  }
}
lines.push('');
lines.push('## Détail des tâches par rôle');
lines.push('');

for (const role of roles) {
  lines.push(`### ${role.code} — ${role.name}`);
  lines.push('');
  lines.push(role.description);
  lines.push('');
  lines.push(`**${taskCount(role)} tâche(s) autorisée(s).**`);
  lines.push('');
  for (const group of ROLE_TASK_GROUPS) {
    const tasks = group.tasks.filter((task) => allowed(role, task));
    if (tasks.length === 0) continue;
    lines.push(`#### ${group.module}`);
    lines.push('');
    for (const task of tasks) lines.push(renderTask(task));
    lines.push('');
  }
}

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, lines.join('\n'), 'utf8');
console.log(`Role task matrix written: ${path.relative(repoRoot, outFile)} (${roles.length} roles, ${ROLE_TASK_GROUPS.reduce((n, g) => n + g.tasks.length, 0)} tasks)`);
