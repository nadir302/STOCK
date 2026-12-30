import dotenv from 'dotenv';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import pg from 'pg';
import { randomUUID } from 'node:crypto';

const root = resolve(process.cwd());
const envPath = existsSync(resolve(root, '.env')) ? resolve(root, '.env') : resolve(root, '../../.env');
dotenv.config({ path: envPath });

const url = process.env.TEST_MIGRATION_DATABASE_URL || process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL / TEST_MIGRATION_DATABASE_URL missing');
const u = new URL(url);
const db = decodeURIComponent(u.pathname.replace(/^\//, ''));
if ((u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') || u.port !== '5433' || db !== 'stockflow_test') {
  throw new Error('Refusing: target must be localhost:5433/stockflow_test');
}
const ROLES = [
  {
    code: 'MANAGER',
    name: 'Admin / Manager',
    description: 'Administration and approvals (no creator/validate-invoice duties).',
    permissions: [
      'audit.read','organization.read','organization.manage_settings','users.read','users.manage','roles.read','roles.manage','reports.read',
      'departments.read','departments.manage','sites.read','sites.manage','warehouses.read','products.read','inventory.read','purchasing.read','sales.read','transportation.read','manufacturing.read','quality.read','returns.read','invoices.read',
      'purchasing.approve_po','inventory.approve_adjustment','sales.approve_order','quality.approve'
    ]
  },
  {
    code: 'MAGASINIER',
    name: 'Magasinier',
    description: 'Warehouse/stock operations.',
    permissions: [
      'products.read','warehouses.read','sites.read','departments.read','inventory.read','purchasing.read','returns.read',
      'products.manage','warehouses.manage','inventory.create_movement','inventory.adjust','inventory.count','inventory.manage_reservations','purchasing.receive_po'
    ]
  },
  {
    code: 'ACHETEUR',
    name: 'Acheteur',
    description: 'Purchasing and supplier invoice preparation (no approval/validation).',
    permissions: [
      'products.read','inventory.read','purchasing.read','invoices.read','reports.read',
      'purchasing.manage_supplier','purchasing.create_po','purchasing.cancel_po','invoices.manage'
    ]
  },
  {
    code: 'COMMERCIAL',
    name: 'Commercial',
    description: 'Sales and delivery operations (no sales approval).',
    permissions: [
      'products.read','inventory.read','sales.read','transportation.read','returns.read','reports.read',
      'sales.manage_customer','sales.create_order','sales.cancel_order','sales.ship','transportation.manage_shipment','transportation.confirm_delivery'
    ]
  },
  {
    code: 'PRODUCTION_QUALITE',
    name: 'Production & Qualité',
    description: 'Manufacturing and quality execution (quality approval reserved to Manager).',
    permissions: [
      'products.read','inventory.read','manufacturing.read','quality.read','returns.read','transportation.read',
      'manufacturing.manage_bom','manufacturing.manage_production','quality.inspect','returns.manage_customer_return','returns.manage_supplier_return'
    ]
  },
  {
    code: 'VIEWER',
    name: 'Viewer',
    description: 'Read-only access.',
    permissions: [
      'audit.read','organization.read','users.read','roles.read','reports.read','departments.read','sites.read','warehouses.read','products.read','inventory.read','purchasing.read','sales.read','transportation.read','manufacturing.read','quality.read','returns.read','invoices.read'
    ]
  },
  {
    code: 'INVOICE_APPROVER',
    name: 'Invoice Approver',
    description: 'Invoice validation only (no invoice management).',
    permissions: ['invoices.read','purchasing.read','invoices.validate']
  }
];

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const orgs = (await client.query(`SELECT id, slug FROM "Organization" ORDER BY "createdAt" ASC`)).rows;
  if (orgs.length === 0) throw new Error('No organizations found');
  const permRows = (await client.query(`SELECT code FROM "Permission"`)).rows;
  const known = new Set(permRows.map(r => r.code));
  for (const role of ROLES) {
    for (const p of role.permissions) if (!known.has(p)) throw new Error('Unknown permission code: ' + p);
  }
  for (const org of orgs) {
    await client.query('BEGIN');
    try {
      for (const role of ROLES) {
        const existing = (await client.query(`SELECT id FROM "Role" WHERE "organizationId"=$1 AND code=$2`, [org.id, role.code])).rows[0];
        let roleId = existing?.id;
        if (!roleId) {
          roleId = randomUUID();
          await client.query(`INSERT INTO "Role" (id,"organizationId",code,name,description,"isSystemRole") VALUES ($1,$2,$3,$4,$5,false)`, [roleId, org.id, role.code, role.name, role.description]);
        } else {
          await client.query(`UPDATE "Role" SET name=$1, description=$2 WHERE id=$3 AND "organizationId"=$4`, [role.name, role.description, roleId, org.id]);
        }
        await client.query(`DELETE FROM "RolePermission" WHERE "organizationId"=$1 AND "roleId"=$2`, [org.id, roleId]);
        for (const p of role.permissions) {
          await client.query(`INSERT INTO "RolePermission" ("organizationId","roleId","permissionCode") VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [org.id, roleId, p]);
        }
        console.log('ok', org.slug, role.code, role.permissions.length);
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    }
  }
  console.log('DONE orgs=' + orgs.length);
} finally {
  await client.end();
}
