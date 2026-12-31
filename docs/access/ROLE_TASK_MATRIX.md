# Matrice des tâches par rôle

> Document généré automatiquement à partir de `apps/web/src/lib/roleTasks.ts` et `apps/api/src/access/workspace-roles.ts`.
> Ne pas éditer à la main : modifier le catalogue ou les permissions, puis lancer `node tools/generate-role-task-matrix.ts`.

## Source de vérité

- Les permissions sont appliquées par l’API (gardes `AuthGuard` + `PermissionsGuard` et fonctions SQL pour les opérations sensibles).
- L’interface filtre les menus, routes et actions avec ces mêmes permissions.
- Chaque nouvelle organisation reçoit `ORG_ADMIN` plus les 7 rôles métier ci-dessous.
- Le rôle historique `DEMO_ADMIN` de l’organisation de démonstration reste un rôle de démonstration large ; le modèle standard est `ORG_ADMIN` + les 7 rôles métier.

## Affectation des rôles

1. Ouvrir **Users & Access** (`/admin/users`), onglet **Users**.
2. Sélectionner un utilisateur dans le champ **User**.
3. Choisir un rôle dans **Role**, puis cliquer **Assign role**.
4. Pour inviter un nouveau collaborateur, utiliser l’onglet **Invitations** : email, nom, rôle, puis envoyer le lien d’acceptation.
5. Un utilisateur peut cumuler plusieurs rôles ; ses permissions sont alors l’union des permissions de ces rôles.

Pour créer rapidement un compte de démonstration par rôle dans la base de test locale :

```powershell
node apps/api/scripts/seed-role-demo-users.mjs --slug=<organization-slug>
```

Le script refuse toute base autre que `localhost:5433/stockflow_test` et réinitialise le mot de passe temporaire des comptes de démonstration.

## Vue d’ensemble

| Rôle | Nom | Mission | Tâches autorisées |
|---|---|---|---:|
| `ORG_ADMIN` | Administrateur organisation | Accès complet à tous les modules et à toutes les permissions du catalogue. Créé automatiquement avec une nouvelle organisation. | 55 |
| `MANAGER` | Admin / Manager | Administration and approvals (no creator/validate-invoice duties). | 29 |
| `MAGASINIER` | Magasinier | Warehouse/stock operations. | 20 |
| `ACHETEUR` | Acheteur | Purchasing and supplier invoice preparation (no approval/validation). | 16 |
| `COMMERCIAL` | Commercial | Sales and delivery operations (no sales approval). | 19 |
| `PRODUCTION_QUALITE` | Production & Qualité | Manufacturing and quality execution (quality approval reserved to Manager). | 17 |
| `VIEWER` | Viewer | Read-only access. | 21 |
| `INVOICE_APPROVER` | Invoice Approver | Invoice validation only (no invoice management). | 4 |

## Matrice synthétique

| Module / tâche | ORG_ADMIN | MANAGER | MAGASINIER | ACHETEUR | COMMERCIAL | PRODUCTION_QUALITE | VIEWER | INVOICE_APPROVER |
|---|---|---|---|---|---|---|---|---|
| **Pilotage & rapports** |  |  |  |  |  |  |  |  |
| Consulter le tableau de bord | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Consulter les rapports et indicateurs | ✓ | ✓ | — | ✓ | ✓ | — | ✓ | — |
| Utiliser l’assistant StockFlow | ✓ | ✓ | — | ✓ | ✓ | — | ✓ | — |
| Consulter l’historique d’audit | ✓ | ✓ | — | — | — | — | ✓ | — |
| Consulter les paramètres de l’organisation | ✓ | ✓ | — | — | — | — | ✓ | — |
| Gérer les paramètres de l’organisation | ✓ | ✓ | — | — | — | — | — | — |
| **Produits & catalogue** |  |  |  |  |  |  |  |  |
| Consulter produits, unités et catégories | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| Ouvrir le catalogue | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| Créer, modifier et archiver produits/unités/catégories | ✓ | — | ✓ | — | — | — | — | — |
| Consulter la fiche détaillée d’un produit | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| **Entrepôts, stock & transferts** |  |  |  |  |  |  |  |  |
| Consulter entrepôts, zones et emplacements | ✓ | ✓ | ✓ | — | — | — | ✓ | — |
| Administrer entrepôts, zones et emplacements | ✓ | — | ✓ | — | — | — | — | — |
| Consulter les stocks et les mouvements | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| Consulter le journal des mouvements | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| Enregistrer des opérations de stock | ✓ | — | ✓ | — | — | — | — | — |
| Créer des mouvements de stock | ✓ | — | ✓ | — | — | — | — | — |
| Ajuster les écarts de stock | ✓ | — | ✓ | — | — | — | — | — |
| Réaliser les inventaires tournants | ✓ | — | ✓ | — | — | — | — | — |
| Gérer les réservations de stock | ✓ | — | ✓ | — | — | — | — | — |
| Consulter les transferts inter-entrepôts | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| Créer et suivre les transferts | ✓ | — | ✓ | — | — | — | — | — |
| Scanner produits/emplacements | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| **Achats & fournisseurs** |  |  |  |  |  |  |  |  |
| Consulter achats, fournisseurs et réceptions | ✓ | ✓ | ✓ | ✓ | — | — | ✓ | ✓ |
| Gérer les fournisseurs | ✓ | — | — | ✓ | — | — | — | — |
| Créer des commandes d’achat | ✓ | — | — | ✓ | — | — | — | — |
| Annuler des commandes d’achat | ✓ | — | — | ✓ | — | — | — | — |
| Approuver les commandes d’achat | ✓ | ✓ | — | — | — | — | — | — |
| Réceptionner les marchandises (GRN) | ✓ | — | ✓ | — | — | — | — | — |
| **Ventes, expéditions & transport** |  |  |  |  |  |  |  |  |
| Consulter clients et commandes de vente | ✓ | ✓ | — | — | ✓ | — | ✓ | — |
| Gérer les clients | ✓ | — | — | — | ✓ | — | — | — |
| Créer des commandes de vente | ✓ | — | — | — | ✓ | — | — | — |
| Annuler des commandes de vente | ✓ | — | — | — | ✓ | — | — | — |
| Approuver les commandes de vente | ✓ | ✓ | — | — | — | — | — | — |
| Expédier les commandes de vente | ✓ | — | — | — | ✓ | — | — | — |
| Consulter véhicules, chauffeurs et livraisons | ✓ | ✓ | — | — | ✓ | ✓ | ✓ | — |
| Gérer la flotte (véhicules/chauffeurs) | ✓ | — | — | — | — | — | — | — |
| Planifier les expéditions transport | ✓ | — | — | — | ✓ | — | — | — |
| Confirmer les livraisons | ✓ | — | — | — | ✓ | — | — | — |
| **Production, qualité & retours** |  |  |  |  |  |  |  |  |
| Consulter BOM et ordres de production | ✓ | ✓ | — | — | — | ✓ | ✓ | — |
| Gérer les nomenclatures (BOM) | ✓ | — | — | — | — | ✓ | — | — |
| Gérer les ordres de production | ✓ | — | — | — | — | ✓ | — | — |
| Consulter les inspections qualité | ✓ | ✓ | — | — | — | ✓ | ✓ | — |
| Réaliser les inspections qualité | ✓ | — | — | — | — | ✓ | — | — |
| Approuver les inspections qualité | ✓ | ✓ | — | — | — | — | — | — |
| Consulter les retours | ✓ | ✓ | ✓ | — | ✓ | ✓ | ✓ | — |
| Traiter les retours clients | ✓ | — | — | — | — | ✓ | — | — |
| Traiter les retours fournisseurs | ✓ | — | — | — | — | ✓ | — | — |
| **Factures fournisseurs** |  |  |  |  |  |  |  |  |
| Consulter les factures fournisseurs | ✓ | ✓ | — | ✓ | — | — | ✓ | ✓ |
| Préparer et modifier les factures | ✓ | — | — | ✓ | — | — | — | — |
| Valider les factures | ✓ | — | — | — | — | — | — | ✓ |
| **Administration & sécurité** |  |  |  |  |  |  |  |  |
| Consulter utilisateurs, rôles et invitations | ✓ | ✓ | — | — | — | — | ✓ | — |
| Inviter, activer/désactiver et assigner les rôles | ✓ | ✓ | — | — | — | — | — | — |
| Créer les rôles et gérer leurs permissions | ✓ | ✓ | — | — | — | — | — | — |
| Gérer les départements | ✓ | ✓ | — | — | — | — | — | — |
| Gérer les sites | ✓ | ✓ | — | — | — | — | — | — |

## Détail des tâches par rôle

### ORG_ADMIN — Administrateur organisation

Accès complet à tous les modules et à toutes les permissions du catalogue. Créé automatiquement avec une nouvelle organisation.

**55 tâche(s) autorisée(s).**

#### Pilotage & rapports

- [x] Consulter le tableau de bord → `/`
- [x] Consulter les rapports et indicateurs → `/reports` _(permission : `reports.read`)_
- [x] Utiliser l’assistant StockFlow → `/assistant` _(permission : `reports.read`)_
- [x] Consulter l’historique d’audit → `/admin/audit` _(permission : `audit.read`)_
- [x] Consulter les paramètres de l’organisation _(permission : `organization.read`)_
- [x] Gérer les paramètres de l’organisation _(permission : `organization.manage_settings`)_

#### Produits & catalogue

- [x] Consulter produits, unités et catégories → `/products` _(permission : `products.read`)_
- [x] Ouvrir le catalogue → `/catalog` _(permission : `products.read`)_
- [x] Créer, modifier et archiver produits/unités/catégories → `/catalog` _(permission : `products.manage`)_
- [x] Consulter la fiche détaillée d’un produit → `/products` _(permission : `products.read`)_

#### Entrepôts, stock & transferts

- [x] Consulter entrepôts, zones et emplacements → `/warehouses` _(permission : `warehouses.read`)_
- [x] Administrer entrepôts, zones et emplacements → `/warehouses/admin` _(permission : `warehouses.manage`)_
- [x] Consulter les stocks et les mouvements → `/inventory` _(permission : `inventory.read`)_
- [x] Consulter le journal des mouvements → `/inventory/movements` _(permission : `inventory.read`)_
- [x] Enregistrer des opérations de stock → `/inventory/ops` _(permission : `inventory.create_movement` ou `inventory.adjust` ou `inventory.count`)_
- [x] Créer des mouvements de stock → `/inventory/ops` _(permission : `inventory.create_movement`)_
- [x] Ajuster les écarts de stock → `/inventory/ops` _(permission : `inventory.adjust`)_
- [x] Réaliser les inventaires tournants → `/inventory/ops` _(permission : `inventory.count`)_
- [x] Gérer les réservations de stock _(permission : `inventory.manage_reservations`)_
- [x] Consulter les transferts inter-entrepôts → `/transfers` _(permission : `inventory.read`)_
- [x] Créer et suivre les transferts → `/transfers` _(permission : `inventory.create_movement`)_
- [x] Scanner produits/emplacements → `/scan` _(permission : `products.read` ou `warehouses.read` ou `inventory.read`)_

#### Achats & fournisseurs

- [x] Consulter achats, fournisseurs et réceptions → `/procurement` _(permission : `purchasing.read`)_
- [x] Gérer les fournisseurs → `/procurement` _(permission : `purchasing.manage_supplier`)_
- [x] Créer des commandes d’achat → `/procurement` _(permission : `purchasing.create_po`)_
- [x] Annuler des commandes d’achat → `/procurement` _(permission : `purchasing.cancel_po`)_
- [x] Approuver les commandes d’achat → `/procurement` _(permission : `purchasing.approve_po`)_
- [x] Réceptionner les marchandises (GRN) → `/procurement` _(permission : `purchasing.receive_po`)_

#### Ventes, expéditions & transport

- [x] Consulter clients et commandes de vente → `/sales` _(permission : `sales.read`)_
- [x] Gérer les clients → `/sales` _(permission : `sales.manage_customer`)_
- [x] Créer des commandes de vente → `/sales` _(permission : `sales.create_order`)_
- [x] Annuler des commandes de vente → `/sales` _(permission : `sales.cancel_order`)_
- [x] Approuver les commandes de vente → `/sales` _(permission : `sales.approve_order`)_
- [x] Expédier les commandes de vente → `/sales` _(permission : `sales.ship`)_
- [x] Consulter véhicules, chauffeurs et livraisons → `/transportation` _(permission : `transportation.read`)_
- [x] Gérer la flotte (véhicules/chauffeurs) → `/transportation` _(permission : `transportation.manage_fleet`)_
- [x] Planifier les expéditions transport → `/transportation` _(permission : `transportation.manage_shipment`)_
- [x] Confirmer les livraisons → `/transportation` _(permission : `transportation.confirm_delivery`)_

#### Production, qualité & retours

- [x] Consulter BOM et ordres de production → `/manufacturing` _(permission : `manufacturing.read`)_
- [x] Gérer les nomenclatures (BOM) → `/manufacturing` _(permission : `manufacturing.manage_bom`)_
- [x] Gérer les ordres de production → `/manufacturing` _(permission : `manufacturing.manage_production`)_
- [x] Consulter les inspections qualité → `/quality` _(permission : `quality.read`)_
- [x] Réaliser les inspections qualité → `/quality` _(permission : `quality.inspect`)_
- [x] Approuver les inspections qualité → `/quality` _(permission : `quality.approve`)_
- [x] Consulter les retours → `/quality` _(permission : `returns.read` ou `sales.read`)_
- [x] Traiter les retours clients → `/quality` _(permission : `returns.manage_customer_return`)_
- [x] Traiter les retours fournisseurs → `/quality` _(permission : `returns.manage_supplier_return`)_

#### Factures fournisseurs

- [x] Consulter les factures fournisseurs → `/invoices` _(permission : `invoices.read`)_
- [x] Préparer et modifier les factures → `/invoices` _(permission : `invoices.manage`)_
- [x] Valider les factures → `/invoices` _(permission : `invoices.validate`)_

#### Administration & sécurité

- [x] Consulter utilisateurs, rôles et invitations → `/admin/users` _(permission : `users.read` ou `roles.read`)_
- [x] Inviter, activer/désactiver et assigner les rôles → `/admin/users` _(permission : `users.manage`)_
- [x] Créer les rôles et gérer leurs permissions → `/admin/users` _(permission : `roles.manage`)_
- [x] Gérer les départements _(permission : `departments.manage`)_
- [x] Gérer les sites _(permission : `sites.manage`)_

### MANAGER — Admin / Manager

Administration and approvals (no creator/validate-invoice duties).

**29 tâche(s) autorisée(s).**

#### Pilotage & rapports

- [x] Consulter le tableau de bord → `/`
- [x] Consulter les rapports et indicateurs → `/reports` _(permission : `reports.read`)_
- [x] Utiliser l’assistant StockFlow → `/assistant` _(permission : `reports.read`)_
- [x] Consulter l’historique d’audit → `/admin/audit` _(permission : `audit.read`)_
- [x] Consulter les paramètres de l’organisation _(permission : `organization.read`)_
- [x] Gérer les paramètres de l’organisation _(permission : `organization.manage_settings`)_

#### Produits & catalogue

- [x] Consulter produits, unités et catégories → `/products` _(permission : `products.read`)_
- [x] Ouvrir le catalogue → `/catalog` _(permission : `products.read`)_
- [x] Consulter la fiche détaillée d’un produit → `/products` _(permission : `products.read`)_

#### Entrepôts, stock & transferts

- [x] Consulter entrepôts, zones et emplacements → `/warehouses` _(permission : `warehouses.read`)_
- [x] Consulter les stocks et les mouvements → `/inventory` _(permission : `inventory.read`)_
- [x] Consulter le journal des mouvements → `/inventory/movements` _(permission : `inventory.read`)_
- [x] Consulter les transferts inter-entrepôts → `/transfers` _(permission : `inventory.read`)_
- [x] Scanner produits/emplacements → `/scan` _(permission : `products.read` ou `warehouses.read` ou `inventory.read`)_

#### Achats & fournisseurs

- [x] Consulter achats, fournisseurs et réceptions → `/procurement` _(permission : `purchasing.read`)_
- [x] Approuver les commandes d’achat → `/procurement` _(permission : `purchasing.approve_po`)_

#### Ventes, expéditions & transport

- [x] Consulter clients et commandes de vente → `/sales` _(permission : `sales.read`)_
- [x] Approuver les commandes de vente → `/sales` _(permission : `sales.approve_order`)_
- [x] Consulter véhicules, chauffeurs et livraisons → `/transportation` _(permission : `transportation.read`)_

#### Production, qualité & retours

- [x] Consulter BOM et ordres de production → `/manufacturing` _(permission : `manufacturing.read`)_
- [x] Consulter les inspections qualité → `/quality` _(permission : `quality.read`)_
- [x] Approuver les inspections qualité → `/quality` _(permission : `quality.approve`)_
- [x] Consulter les retours → `/quality` _(permission : `returns.read` ou `sales.read`)_

#### Factures fournisseurs

- [x] Consulter les factures fournisseurs → `/invoices` _(permission : `invoices.read`)_

#### Administration & sécurité

- [x] Consulter utilisateurs, rôles et invitations → `/admin/users` _(permission : `users.read` ou `roles.read`)_
- [x] Inviter, activer/désactiver et assigner les rôles → `/admin/users` _(permission : `users.manage`)_
- [x] Créer les rôles et gérer leurs permissions → `/admin/users` _(permission : `roles.manage`)_
- [x] Gérer les départements _(permission : `departments.manage`)_
- [x] Gérer les sites _(permission : `sites.manage`)_

### MAGASINIER — Magasinier

Warehouse/stock operations.

**20 tâche(s) autorisée(s).**

#### Pilotage & rapports

- [x] Consulter le tableau de bord → `/`

#### Produits & catalogue

- [x] Consulter produits, unités et catégories → `/products` _(permission : `products.read`)_
- [x] Ouvrir le catalogue → `/catalog` _(permission : `products.read`)_
- [x] Créer, modifier et archiver produits/unités/catégories → `/catalog` _(permission : `products.manage`)_
- [x] Consulter la fiche détaillée d’un produit → `/products` _(permission : `products.read`)_

#### Entrepôts, stock & transferts

- [x] Consulter entrepôts, zones et emplacements → `/warehouses` _(permission : `warehouses.read`)_
- [x] Administrer entrepôts, zones et emplacements → `/warehouses/admin` _(permission : `warehouses.manage`)_
- [x] Consulter les stocks et les mouvements → `/inventory` _(permission : `inventory.read`)_
- [x] Consulter le journal des mouvements → `/inventory/movements` _(permission : `inventory.read`)_
- [x] Enregistrer des opérations de stock → `/inventory/ops` _(permission : `inventory.create_movement` ou `inventory.adjust` ou `inventory.count`)_
- [x] Créer des mouvements de stock → `/inventory/ops` _(permission : `inventory.create_movement`)_
- [x] Ajuster les écarts de stock → `/inventory/ops` _(permission : `inventory.adjust`)_
- [x] Réaliser les inventaires tournants → `/inventory/ops` _(permission : `inventory.count`)_
- [x] Gérer les réservations de stock _(permission : `inventory.manage_reservations`)_
- [x] Consulter les transferts inter-entrepôts → `/transfers` _(permission : `inventory.read`)_
- [x] Créer et suivre les transferts → `/transfers` _(permission : `inventory.create_movement`)_
- [x] Scanner produits/emplacements → `/scan` _(permission : `products.read` ou `warehouses.read` ou `inventory.read`)_

#### Achats & fournisseurs

- [x] Consulter achats, fournisseurs et réceptions → `/procurement` _(permission : `purchasing.read`)_
- [x] Réceptionner les marchandises (GRN) → `/procurement` _(permission : `purchasing.receive_po`)_

#### Production, qualité & retours

- [x] Consulter les retours → `/quality` _(permission : `returns.read` ou `sales.read`)_

### ACHETEUR — Acheteur

Purchasing and supplier invoice preparation (no approval/validation).

**16 tâche(s) autorisée(s).**

#### Pilotage & rapports

- [x] Consulter le tableau de bord → `/`
- [x] Consulter les rapports et indicateurs → `/reports` _(permission : `reports.read`)_
- [x] Utiliser l’assistant StockFlow → `/assistant` _(permission : `reports.read`)_

#### Produits & catalogue

- [x] Consulter produits, unités et catégories → `/products` _(permission : `products.read`)_
- [x] Ouvrir le catalogue → `/catalog` _(permission : `products.read`)_
- [x] Consulter la fiche détaillée d’un produit → `/products` _(permission : `products.read`)_

#### Entrepôts, stock & transferts

- [x] Consulter les stocks et les mouvements → `/inventory` _(permission : `inventory.read`)_
- [x] Consulter le journal des mouvements → `/inventory/movements` _(permission : `inventory.read`)_
- [x] Consulter les transferts inter-entrepôts → `/transfers` _(permission : `inventory.read`)_
- [x] Scanner produits/emplacements → `/scan` _(permission : `products.read` ou `warehouses.read` ou `inventory.read`)_

#### Achats & fournisseurs

- [x] Consulter achats, fournisseurs et réceptions → `/procurement` _(permission : `purchasing.read`)_
- [x] Gérer les fournisseurs → `/procurement` _(permission : `purchasing.manage_supplier`)_
- [x] Créer des commandes d’achat → `/procurement` _(permission : `purchasing.create_po`)_
- [x] Annuler des commandes d’achat → `/procurement` _(permission : `purchasing.cancel_po`)_

#### Factures fournisseurs

- [x] Consulter les factures fournisseurs → `/invoices` _(permission : `invoices.read`)_
- [x] Préparer et modifier les factures → `/invoices` _(permission : `invoices.manage`)_

### COMMERCIAL — Commercial

Sales and delivery operations (no sales approval).

**19 tâche(s) autorisée(s).**

#### Pilotage & rapports

- [x] Consulter le tableau de bord → `/`
- [x] Consulter les rapports et indicateurs → `/reports` _(permission : `reports.read`)_
- [x] Utiliser l’assistant StockFlow → `/assistant` _(permission : `reports.read`)_

#### Produits & catalogue

- [x] Consulter produits, unités et catégories → `/products` _(permission : `products.read`)_
- [x] Ouvrir le catalogue → `/catalog` _(permission : `products.read`)_
- [x] Consulter la fiche détaillée d’un produit → `/products` _(permission : `products.read`)_

#### Entrepôts, stock & transferts

- [x] Consulter les stocks et les mouvements → `/inventory` _(permission : `inventory.read`)_
- [x] Consulter le journal des mouvements → `/inventory/movements` _(permission : `inventory.read`)_
- [x] Consulter les transferts inter-entrepôts → `/transfers` _(permission : `inventory.read`)_
- [x] Scanner produits/emplacements → `/scan` _(permission : `products.read` ou `warehouses.read` ou `inventory.read`)_

#### Ventes, expéditions & transport

- [x] Consulter clients et commandes de vente → `/sales` _(permission : `sales.read`)_
- [x] Gérer les clients → `/sales` _(permission : `sales.manage_customer`)_
- [x] Créer des commandes de vente → `/sales` _(permission : `sales.create_order`)_
- [x] Annuler des commandes de vente → `/sales` _(permission : `sales.cancel_order`)_
- [x] Expédier les commandes de vente → `/sales` _(permission : `sales.ship`)_
- [x] Consulter véhicules, chauffeurs et livraisons → `/transportation` _(permission : `transportation.read`)_
- [x] Planifier les expéditions transport → `/transportation` _(permission : `transportation.manage_shipment`)_
- [x] Confirmer les livraisons → `/transportation` _(permission : `transportation.confirm_delivery`)_

#### Production, qualité & retours

- [x] Consulter les retours → `/quality` _(permission : `returns.read` ou `sales.read`)_

### PRODUCTION_QUALITE — Production & Qualité

Manufacturing and quality execution (quality approval reserved to Manager).

**17 tâche(s) autorisée(s).**

#### Pilotage & rapports

- [x] Consulter le tableau de bord → `/`

#### Produits & catalogue

- [x] Consulter produits, unités et catégories → `/products` _(permission : `products.read`)_
- [x] Ouvrir le catalogue → `/catalog` _(permission : `products.read`)_
- [x] Consulter la fiche détaillée d’un produit → `/products` _(permission : `products.read`)_

#### Entrepôts, stock & transferts

- [x] Consulter les stocks et les mouvements → `/inventory` _(permission : `inventory.read`)_
- [x] Consulter le journal des mouvements → `/inventory/movements` _(permission : `inventory.read`)_
- [x] Consulter les transferts inter-entrepôts → `/transfers` _(permission : `inventory.read`)_
- [x] Scanner produits/emplacements → `/scan` _(permission : `products.read` ou `warehouses.read` ou `inventory.read`)_

#### Ventes, expéditions & transport

- [x] Consulter véhicules, chauffeurs et livraisons → `/transportation` _(permission : `transportation.read`)_

#### Production, qualité & retours

- [x] Consulter BOM et ordres de production → `/manufacturing` _(permission : `manufacturing.read`)_
- [x] Gérer les nomenclatures (BOM) → `/manufacturing` _(permission : `manufacturing.manage_bom`)_
- [x] Gérer les ordres de production → `/manufacturing` _(permission : `manufacturing.manage_production`)_
- [x] Consulter les inspections qualité → `/quality` _(permission : `quality.read`)_
- [x] Réaliser les inspections qualité → `/quality` _(permission : `quality.inspect`)_
- [x] Consulter les retours → `/quality` _(permission : `returns.read` ou `sales.read`)_
- [x] Traiter les retours clients → `/quality` _(permission : `returns.manage_customer_return`)_
- [x] Traiter les retours fournisseurs → `/quality` _(permission : `returns.manage_supplier_return`)_

### VIEWER — Viewer

Read-only access.

**21 tâche(s) autorisée(s).**

#### Pilotage & rapports

- [x] Consulter le tableau de bord → `/`
- [x] Consulter les rapports et indicateurs → `/reports` _(permission : `reports.read`)_
- [x] Utiliser l’assistant StockFlow → `/assistant` _(permission : `reports.read`)_
- [x] Consulter l’historique d’audit → `/admin/audit` _(permission : `audit.read`)_
- [x] Consulter les paramètres de l’organisation _(permission : `organization.read`)_

#### Produits & catalogue

- [x] Consulter produits, unités et catégories → `/products` _(permission : `products.read`)_
- [x] Ouvrir le catalogue → `/catalog` _(permission : `products.read`)_
- [x] Consulter la fiche détaillée d’un produit → `/products` _(permission : `products.read`)_

#### Entrepôts, stock & transferts

- [x] Consulter entrepôts, zones et emplacements → `/warehouses` _(permission : `warehouses.read`)_
- [x] Consulter les stocks et les mouvements → `/inventory` _(permission : `inventory.read`)_
- [x] Consulter le journal des mouvements → `/inventory/movements` _(permission : `inventory.read`)_
- [x] Consulter les transferts inter-entrepôts → `/transfers` _(permission : `inventory.read`)_
- [x] Scanner produits/emplacements → `/scan` _(permission : `products.read` ou `warehouses.read` ou `inventory.read`)_

#### Achats & fournisseurs

- [x] Consulter achats, fournisseurs et réceptions → `/procurement` _(permission : `purchasing.read`)_

#### Ventes, expéditions & transport

- [x] Consulter clients et commandes de vente → `/sales` _(permission : `sales.read`)_
- [x] Consulter véhicules, chauffeurs et livraisons → `/transportation` _(permission : `transportation.read`)_

#### Production, qualité & retours

- [x] Consulter BOM et ordres de production → `/manufacturing` _(permission : `manufacturing.read`)_
- [x] Consulter les inspections qualité → `/quality` _(permission : `quality.read`)_
- [x] Consulter les retours → `/quality` _(permission : `returns.read` ou `sales.read`)_

#### Factures fournisseurs

- [x] Consulter les factures fournisseurs → `/invoices` _(permission : `invoices.read`)_

#### Administration & sécurité

- [x] Consulter utilisateurs, rôles et invitations → `/admin/users` _(permission : `users.read` ou `roles.read`)_

### INVOICE_APPROVER — Invoice Approver

Invoice validation only (no invoice management).

**4 tâche(s) autorisée(s).**

#### Pilotage & rapports

- [x] Consulter le tableau de bord → `/`

#### Achats & fournisseurs

- [x] Consulter achats, fournisseurs et réceptions → `/procurement` _(permission : `purchasing.read`)_

#### Factures fournisseurs

- [x] Consulter les factures fournisseurs → `/invoices` _(permission : `invoices.read`)_
- [x] Valider les factures → `/invoices` _(permission : `invoices.validate`)_
