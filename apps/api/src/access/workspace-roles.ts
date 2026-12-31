export interface WorkspaceRoleTemplate {
  code: string;
  name: string;
  description: string;
  permissions: readonly string[];
}

/**
 * Default workspace roles provisioned for every newly registered organization.
 * Keep in sync with tools/seed-workspace-roles.mjs.
 */
export const WORKSPACE_ROLE_TEMPLATES: readonly WorkspaceRoleTemplate[] = [
  {
    code: 'MANAGER',
    name: 'Admin / Manager',
    description: 'Administration and approvals (no creator/validate-invoice duties).',
    permissions: [
      'audit.read', 'organization.read', 'organization.manage_settings', 'users.read', 'users.manage', 'roles.read', 'roles.manage', 'reports.read',
      'departments.read', 'departments.manage', 'sites.read', 'sites.manage', 'warehouses.read', 'products.read', 'inventory.read', 'purchasing.read', 'sales.read', 'transportation.read', 'manufacturing.read', 'quality.read', 'returns.read', 'invoices.read',
      'purchasing.approve_po', 'inventory.approve_adjustment', 'sales.approve_order', 'quality.approve',
    ],
  },
  {
    code: 'MAGASINIER',
    name: 'Magasinier',
    description: 'Warehouse/stock operations.',
    permissions: [
      'products.read', 'warehouses.read', 'sites.read', 'departments.read', 'inventory.read', 'purchasing.read', 'returns.read',
      'products.manage', 'warehouses.manage', 'inventory.create_movement', 'inventory.adjust', 'inventory.count', 'inventory.manage_reservations', 'purchasing.receive_po',
    ],
  },
  {
    code: 'ACHETEUR',
    name: 'Acheteur',
    description: 'Purchasing and supplier invoice preparation (no approval/validation).',
    permissions: [
      'products.read', 'inventory.read', 'purchasing.read', 'invoices.read', 'reports.read',
      'purchasing.manage_supplier', 'purchasing.create_po', 'purchasing.cancel_po', 'invoices.manage',
    ],
  },
  {
    code: 'COMMERCIAL',
    name: 'Commercial',
    description: 'Sales and delivery operations (no sales approval).',
    permissions: [
      'products.read', 'inventory.read', 'sales.read', 'transportation.read', 'returns.read', 'reports.read',
      'sales.manage_customer', 'sales.create_order', 'sales.cancel_order', 'sales.ship', 'transportation.manage_shipment', 'transportation.confirm_delivery',
    ],
  },
  {
    code: 'PRODUCTION_QUALITE',
    name: 'Production & Qualité',
    description: 'Manufacturing and quality execution (quality approval reserved to Manager).',
    permissions: [
      'products.read', 'inventory.read', 'manufacturing.read', 'quality.read', 'returns.read', 'transportation.read',
      'manufacturing.manage_bom', 'manufacturing.manage_production', 'quality.inspect', 'returns.manage_customer_return', 'returns.manage_supplier_return',
    ],
  },
  {
    code: 'VIEWER',
    name: 'Viewer',
    description: 'Read-only access.',
    permissions: [
      'audit.read', 'organization.read', 'users.read', 'roles.read', 'reports.read', 'departments.read', 'sites.read', 'warehouses.read', 'products.read', 'inventory.read', 'purchasing.read', 'sales.read', 'transportation.read', 'manufacturing.read', 'quality.read', 'returns.read', 'invoices.read',
    ],
  },
  {
    code: 'INVOICE_APPROVER',
    name: 'Invoice Approver',
    description: 'Invoice validation only (no invoice management).',
    permissions: ['invoices.read', 'purchasing.read', 'invoices.validate'],
  },
];
