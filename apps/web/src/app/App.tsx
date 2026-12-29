import { Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { AppShell } from '../layouts/AppShell';
import { LoginPage } from '../pages/LoginPage';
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
      </Route>
      <Route element={<Protected />}>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/products" element={<ProductsPage />} />
        <Route path="/products/:id" element={<ProductDetailPage />} />
        <Route path="/inventory" element={<InventoryPage />} />
        <Route path="/inventory/movements" element={<MovementsPage />} />
        <Route path="/warehouses" element={<WarehousesPage />} />
        <Route path="/procurement" element={<ProcurementPage />} />
        <Route path="/manufacturing" element={<ManufacturingPage />} />
        <Route path="/quality" element={<QualityReturnsPage />} />
        <Route path="/transfers" element={<TransfersPage />} />
        <Route path="/sales" element={<SalesPage />} />
        <Route path="/transportation" element={<TransportationPage />} />
        <Route path="/catalog" element={<CatalogPage />} />
        <Route path="/warehouses/admin" element={<WarehouseAdminPage />} />
        <Route path="/inventory/ops" element={<InventoryOpsPage />} />
        <Route path="/reports" element={<ReportsPage />} />
        <Route path="/admin/users" element={<AdminUsersPage />} />
        <Route path="/admin/audit" element={<AuditPage />} />
        <Route path="/ai" element={<IntelligencePage />} />
        <Route path="/scan" element={<ScanPage />} />
        <Route path="/assistant" element={<AssistantPage />} />
        <Route path="/invoices" element={<InvoicesPage />} />
        <Route path="/invoices/:id" element={<InvoiceDetailPage />} />
        {import.meta.env.DEV ? <Route path="/design" element={<DesignPage />} /> : null}
      </Route>
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
