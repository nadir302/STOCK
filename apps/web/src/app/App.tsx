import type { ReactElement } from 'react';
import { Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { AppShell } from '../layouts/AppShell';
import { LoginPage } from '../pages/LoginPage';
import { RegisterPage } from '../pages/RegisterPage';
import { DashboardPage } from '../pages/DashboardPage';
import { ProductsPage } from '../pages/ProductsPage';
import { ProductDetailPage } from '../pages/ProductDetailPage';
import { InventoryPage } from '../pages/InventoryPage';
import { WarehousesPage } from '../pages/WarehousesPage';
import { MovementsPage } from '../pages/MovementsPage';
import { ReportsPage } from '../pages/ReportsPage';
import { IntelligencePage } from '../pages/IntelligencePage';
import { ScanPage } from '../pages/ScanPage';
import { AssistantPage } from '../pages/AssistantPage';
import { InvoicesPage } from '../pages/InvoicesPage';
import { InvoiceDetailPage } from '../pages/InvoiceDetailPage';
import { AdminUsersPage } from '../pages/AdminUsersPage';
import { AuditPage } from '../pages/AuditPage';
import { ProcurementPage } from '../pages/ProcurementPage';
import { ManufacturingPage } from '../pages/ManufacturingPage';
import { QualityReturnsPage } from '../pages/QualityReturnsPage';
import { TransportationPage } from '../pages/TransportationPage';
import { SalesPage } from '../pages/SalesPage';
import { CatalogPage } from '../pages/CatalogPage';
import { WarehouseAdminPage } from '../pages/WarehouseAdminPage';
import { InventoryOpsPage } from '../pages/InventoryOpsPage';
import { TransfersPage } from '../pages/TransfersPage';
import { DesignPage } from '../pages/DesignPage';
import { NotFoundPage } from '../pages/NotFoundPage';

function AccessDenied() {
  return <div className="card" style={{ padding: 24 }}><h2 style={{ marginTop: 0 }}>Access denied</h2><p className="muted">You do not have permission to view this page.</p></div>;
}

function RequirePermission({ anyOf, children }: { anyOf: string[]; children: ReactElement }) {
  const { hasAnyPermission } = useAuth();
  return hasAnyPermission(...anyOf) ? children : <AccessDenied />;
}

function Protected() {
  const { user, loading } = useAuth();
  if (loading) return <div className="page"><div className="card card-pad">Loading session…</div></div>;
  if (!user) return <Navigate to="/login" replace />;
  return <AppShell><Outlet /></AppShell>;
}

function PublicOnly() {
  const { user, loading } = useAuth();
  if (loading) return <div className="page"><div className="card card-pad">Loading…</div></div>;
  if (user) return <Navigate to="/" replace />;
  return <Outlet />;
}

export function App() {
  return (
    <Routes>
      <Route element={<PublicOnly />}>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
      </Route>
      <Route element={<Protected />}>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/products" element={<RequirePermission anyOf={['products.read']}><ProductsPage /></RequirePermission>} />
        <Route path="/products/:id" element={<RequirePermission anyOf={['products.read']}><ProductDetailPage /></RequirePermission>} />
        <Route path="/inventory" element={<RequirePermission anyOf={['inventory.read']}><InventoryPage /></RequirePermission>} />
        <Route path="/inventory/movements" element={<RequirePermission anyOf={['inventory.read']}><MovementsPage /></RequirePermission>} />
        <Route path="/warehouses" element={<RequirePermission anyOf={['warehouses.read']}><WarehousesPage /></RequirePermission>} />
        <Route path="/procurement" element={<RequirePermission anyOf={['purchasing.read']}><ProcurementPage /></RequirePermission>} />
        <Route path="/manufacturing" element={<RequirePermission anyOf={['manufacturing.read']}><ManufacturingPage /></RequirePermission>} />
        <Route path="/quality" element={<RequirePermission anyOf={['quality.read']}><QualityReturnsPage /></RequirePermission>} />
        <Route path="/transfers" element={<RequirePermission anyOf={['inventory.read']}><TransfersPage /></RequirePermission>} />
        <Route path="/sales" element={<RequirePermission anyOf={['sales.read']}><SalesPage /></RequirePermission>} />
        <Route path="/transportation" element={<RequirePermission anyOf={['transportation.read']}><TransportationPage /></RequirePermission>} />
        <Route path="/catalog" element={<RequirePermission anyOf={['products.read']}><CatalogPage /></RequirePermission>} />
        <Route path="/warehouses/admin" element={<RequirePermission anyOf={['warehouses.manage']}><WarehouseAdminPage /></RequirePermission>} />
        <Route path="/inventory/ops" element={<RequirePermission anyOf={['inventory.read', 'inventory.create_movement']}><InventoryOpsPage /></RequirePermission>} />
        <Route path="/reports" element={<RequirePermission anyOf={['reports.read']}><ReportsPage /></RequirePermission>} />
        <Route path="/admin/users" element={<RequirePermission anyOf={['users.read', 'roles.read']}><AdminUsersPage /></RequirePermission>} />
        <Route path="/admin/audit" element={<RequirePermission anyOf={['audit.read']}><AuditPage /></RequirePermission>} />
        <Route path="/ai" element={<RequirePermission anyOf={['reports.read']}><IntelligencePage /></RequirePermission>} />
        <Route path="/scan" element={<RequirePermission anyOf={['products.read', 'warehouses.read']}><ScanPage /></RequirePermission>} />
        <Route path="/assistant" element={<RequirePermission anyOf={['reports.read']}><AssistantPage /></RequirePermission>} />
        <Route path="/invoices" element={<RequirePermission anyOf={['invoices.read']}><InvoicesPage /></RequirePermission>} />
        <Route path="/invoices/:id" element={<RequirePermission anyOf={['invoices.read']}><InvoiceDetailPage /></RequirePermission>} />
        {import.meta.env.DEV ? <Route path="/design" element={<DesignPage />} /> : null}
      </Route>
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
