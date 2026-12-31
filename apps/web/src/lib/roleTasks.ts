export type RoleTask = {
  id: string;
  label: string;
  description?: string;
  route?: string;
  /** Task is visible when the user has at least one of these permissions. */
  anyOf?: string[];
  /** Task is visible only when the user has every one of these permissions. */
  allOf?: string[];
};

export type RoleTaskGroup = {
  module: string;
  tasks: RoleTask[];
};

/**
 * Human task catalog used by the role matrix and the role-based dashboard.
 * It is derived from the real permission codes enforced by the API and the
 * routes exposed in the web application.
 */
export const ROLE_TASK_GROUPS: readonly RoleTaskGroup[] = [
  {
    module: 'Pilotage & rapports',
    tasks: [
      { id: 'dashboard.view', label: 'Consulter le tableau de bord', route: '/' },
      { id: 'reports.view', label: 'Consulter les rapports et indicateurs', route: '/reports', anyOf: ['reports.read'] },
      { id: 'assistant.use', label: 'Utiliser l’assistant StockFlow', route: '/assistant', anyOf: ['reports.read'] },
      { id: 'audit.view', label: 'Consulter l’historique d’audit', route: '/admin/audit', anyOf: ['audit.read'] },
      { id: 'org.settings', label: 'Consulter les paramètres de l’organisation', anyOf: ['organization.read'] },
      { id: 'org.settings.manage', label: 'Gérer les paramètres de l’organisation', anyOf: ['organization.manage_settings'] },
    ],
  },
  {
    module: 'Produits & catalogue',
    tasks: [
      { id: 'products.view', label: 'Consulter produits, unités et catégories', route: '/products', anyOf: ['products.read'] },
      { id: 'catalog.view', label: 'Ouvrir le catalogue', route: '/catalog', anyOf: ['products.read'] },
      { id: 'products.manage', label: 'Créer, modifier et archiver produits/unités/catégories', route: '/catalog', anyOf: ['products.manage'] },
      { id: 'product.detail', label: 'Consulter la fiche détaillée d’un produit', route: '/products', anyOf: ['products.read'] },
    ],
  },
  {
    module: 'Entrepôts, stock & transferts',
    tasks: [
      { id: 'warehouses.view', label: 'Consulter entrepôts, zones et emplacements', route: '/warehouses', anyOf: ['warehouses.read'] },
      { id: 'warehouses.admin', label: 'Administrer entrepôts, zones et emplacements', route: '/warehouses/admin', anyOf: ['warehouses.manage'] },
      { id: 'inventory.view', label: 'Consulter les stocks et les mouvements', route: '/inventory', anyOf: ['inventory.read'] },
      { id: 'movements.view', label: 'Consulter le journal des mouvements', route: '/inventory/movements', anyOf: ['inventory.read'] },
      { id: 'inventory.ops', label: 'Enregistrer des opérations de stock', route: '/inventory/ops', anyOf: ['inventory.create_movement', 'inventory.adjust', 'inventory.count'] },
      { id: 'inventory.movement.create', label: 'Créer des mouvements de stock', route: '/inventory/ops', anyOf: ['inventory.create_movement'] },
      { id: 'inventory.adjust', label: 'Ajuster les écarts de stock', route: '/inventory/ops', anyOf: ['inventory.adjust'] },
      { id: 'inventory.count', label: 'Réaliser les inventaires tournants', route: '/inventory/ops', anyOf: ['inventory.count'] },
      { id: 'inventory.reservations', label: 'Gérer les réservations de stock', anyOf: ['inventory.manage_reservations'] },
      { id: 'transfers.view', label: 'Consulter les transferts inter-entrepôts', route: '/transfers', anyOf: ['inventory.read'] },
      { id: 'transfers.create', label: 'Créer et suivre les transferts', route: '/transfers', anyOf: ['inventory.create_movement'] },
      { id: 'scan.use', label: 'Scanner produits/emplacements', route: '/scan', anyOf: ['products.read', 'warehouses.read', 'inventory.read'] },
    ],
  },
  {
    module: 'Achats & fournisseurs',
    tasks: [
      { id: 'purchasing.view', label: 'Consulter achats, fournisseurs et réceptions', route: '/procurement', anyOf: ['purchasing.read'] },
      { id: 'suppliers.manage', label: 'Gérer les fournisseurs', route: '/procurement', anyOf: ['purchasing.manage_supplier'] },
      { id: 'po.create', label: 'Créer des commandes d’achat', route: '/procurement', anyOf: ['purchasing.create_po'] },
      { id: 'po.cancel', label: 'Annuler des commandes d’achat', route: '/procurement', anyOf: ['purchasing.cancel_po'] },
      { id: 'po.approve', label: 'Approuver les commandes d’achat', route: '/procurement', anyOf: ['purchasing.approve_po'] },
      { id: 'grn.receive', label: 'Réceptionner les marchandises (GRN)', route: '/procurement', anyOf: ['purchasing.receive_po'] },
    ],
  },
  {
    module: 'Ventes, expéditions & transport',
    tasks: [
      { id: 'sales.view', label: 'Consulter clients et commandes de vente', route: '/sales', anyOf: ['sales.read'] },
      { id: 'customers.manage', label: 'Gérer les clients', route: '/sales', anyOf: ['sales.manage_customer'] },
      { id: 'so.create', label: 'Créer des commandes de vente', route: '/sales', anyOf: ['sales.create_order'] },
      { id: 'so.cancel', label: 'Annuler des commandes de vente', route: '/sales', anyOf: ['sales.cancel_order'] },
      { id: 'so.approve', label: 'Approuver les commandes de vente', route: '/sales', anyOf: ['sales.approve_order'] },
      { id: 'sales.ship', label: 'Expédier les commandes de vente', route: '/sales', anyOf: ['sales.ship'] },
      { id: 'transport.view', label: 'Consulter véhicules, chauffeurs et livraisons', route: '/transportation', anyOf: ['transportation.read'] },
      { id: 'fleet.manage', label: 'Gérer la flotte (véhicules/chauffeurs)', route: '/transportation', anyOf: ['transportation.manage_fleet'] },
      { id: 'shipments.manage', label: 'Planifier les expéditions transport', route: '/transportation', anyOf: ['transportation.manage_shipment'] },
      { id: 'delivery.confirm', label: 'Confirmer les livraisons', route: '/transportation', anyOf: ['transportation.confirm_delivery'] },
    ],
  },
  {
    module: 'Production, qualité & retours',
    tasks: [
      { id: 'manufacturing.view', label: 'Consulter BOM et ordres de production', route: '/manufacturing', anyOf: ['manufacturing.read'] },
      { id: 'bom.manage', label: 'Gérer les nomenclatures (BOM)', route: '/manufacturing', anyOf: ['manufacturing.manage_bom'] },
      { id: 'production.manage', label: 'Gérer les ordres de production', route: '/manufacturing', anyOf: ['manufacturing.manage_production'] },
      { id: 'quality.view', label: 'Consulter les inspections qualité', route: '/quality', anyOf: ['quality.read'] },
      { id: 'quality.inspect', label: 'Réaliser les inspections qualité', route: '/quality', anyOf: ['quality.inspect'] },
      { id: 'quality.approve', label: 'Approuver les inspections qualité', route: '/quality', anyOf: ['quality.approve'] },
      { id: 'returns.view', label: 'Consulter les retours', route: '/quality', anyOf: ['returns.read', 'sales.read'] },
      { id: 'returns.customer.manage', label: 'Traiter les retours clients', route: '/quality', anyOf: ['returns.manage_customer_return'] },
      { id: 'returns.supplier.manage', label: 'Traiter les retours fournisseurs', route: '/quality', anyOf: ['returns.manage_supplier_return'] },
    ],
  },
  {
    module: 'Factures fournisseurs',
    tasks: [
      { id: 'invoices.view', label: 'Consulter les factures fournisseurs', route: '/invoices', anyOf: ['invoices.read'] },
      { id: 'invoices.manage', label: 'Préparer et modifier les factures', route: '/invoices', anyOf: ['invoices.manage'] },
      { id: 'invoices.validate', label: 'Valider les factures', route: '/invoices', anyOf: ['invoices.validate'] },
    ],
  },
  {
    module: 'Administration & sécurité',
    tasks: [
      { id: 'admin.users.view', label: 'Consulter utilisateurs, rôles et invitations', route: '/admin/users', anyOf: ['users.read', 'roles.read'] },
      { id: 'admin.users.manage', label: 'Inviter, activer/désactiver et assigner les rôles', route: '/admin/users', anyOf: ['users.manage'] },
      { id: 'admin.roles.manage', label: 'Créer les rôles et gérer leurs permissions', route: '/admin/users', anyOf: ['roles.manage'] },
      { id: 'departments.manage', label: 'Gérer les départements', anyOf: ['departments.manage'] },
      { id: 'sites.manage', label: 'Gérer les sites', anyOf: ['sites.manage'] },
    ],
  },
];

export function taskAllowed(permissions: readonly string[], task: RoleTask): boolean {
  if (task.allOf?.length && !task.allOf.every((code) => permissions.includes(code))) return false;
  if (task.anyOf?.length && !task.anyOf.some((code) => permissions.includes(code))) return false;
  return true;
}

export function tasksForPermissions(permissions: readonly string[]): RoleTaskGroup[] {
  return ROLE_TASK_GROUPS
    .map((group) => ({ ...group, tasks: group.tasks.filter((task) => taskAllowed(permissions, task)) }))
    .filter((group) => group.tasks.length > 0);
}

export function countTasksForPermissions(permissions: readonly string[]): number {
  return ROLE_TASK_GROUPS.reduce((total, group) => total + group.tasks.filter((task) => taskAllowed(permissions, task)).length, 0);
}
