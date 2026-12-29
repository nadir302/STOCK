import { NavLink, useLocation } from 'react-router-dom';
import { LayoutDashboard, Package, Warehouse, ArrowLeftRight, ShoppingCart, Factory, ShieldCheck, Truck, BarChart3, Users, ScrollText, Sparkles, Menu, X, LogOut, Sun, Moon, QrCode } from 'lucide-react';
import { useState } from 'react';
import { useAuth } from '../lib/auth';
import { useTheme } from '../lib/theme';

type NavItem = { to: string; label: string; icon: any; perm?: string; anyPerm?: string[]; section?: string };

const NAV: NavItem[] = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, section: 'WORKSPACE' },
  { to: '/products', label: 'Products', icon: Package, perm: 'products.read' },
  { to: '/catalog', label: 'Catalog / Units', icon: Package, perm: 'products.read' },
  { to: '/inventory', label: 'Inventory', icon: Warehouse, perm: 'inventory.read' },
  { to: '/inventory/movements', label: 'Movements', icon: ArrowLeftRight, perm: 'inventory.read' },
  { to: '/inventory/ops', label: 'Inventory Ops', icon: ArrowLeftRight, anyPerm: ['inventory.read', 'inventory.create_movement'] },
  { to: '/warehouses', label: 'Warehouses', icon: Warehouse, perm: 'warehouses.read' },
  { to: '/warehouses/admin', label: 'Warehouse Admin', icon: Warehouse, perm: 'warehouses.read' },
  { to: '/procurement', label: 'Procurement', icon: ShoppingCart, anyPerm: ['purchasing.read'] },
  { to: '/sales', label: 'Sales', icon: Truck, perm: 'sales.read' },
  { to: '/transportation', label: 'Transportation', icon: Truck, anyPerm: ['transportation.read'] },
  { to: '/manufacturing', label: 'Manufacturing', icon: Factory, perm: 'manufacturing.read' },
  { to: '/quality', label: 'Quality & Returns', icon: ShieldCheck, anyPerm: ['quality.read', 'sales.read'] },
  { to: '/transfers', label: 'Transfers', icon: ArrowLeftRight, anyPerm: ['inventory.read', 'inventory.create_movement'] },
  { to: '/ai', label: 'AI Intelligence', icon: Sparkles, section: 'INTELLIGENCE', perm: 'reports.read' },
  { to: '/scan', label: 'Scan / Lookup', icon: QrCode, anyPerm: ['products.read', 'warehouses.read'] },
  { to: '/assistant', label: 'AI Assistant', icon: Sparkles, perm: 'reports.read' },
  { to: '/invoices', label: 'Invoice Intelligence', icon: ScrollText, perm: 'invoices.read' },
  { to: '/reports', label: 'Reports', icon: BarChart3, section: 'ADMINISTRATION', perm: 'reports.read' },
  { to: '/admin/users', label: 'Users & Access', icon: Users, anyPerm: ['admin.read_users', 'admin.read_roles'] },
  { to: '/admin/audit', label: 'Audit History', icon: ScrollText, perm: 'admin.read_audit_logs' },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const { user, logout, hasPermission, hasAnyPermission } = useAuth();
  const { theme, toggle } = useTheme();
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();
  const visible = NAV.filter((n) => !n.perm && !n.anyPerm ? true : n.perm ? hasPermission(n.perm) : hasAnyPermission(...(n.anyPerm || [])));
  const title = visible.find((n) => n.to === location.pathname)?.label
    || (location.pathname.startsWith('/products/') ? 'Product detail' : 'StockFlow 360');

  const nav = (
    <nav className="shell-nav">
      {visible.map((item, idx) => {
        const prev = visible[idx - 1];
        const showSection = item.section && item.section !== prev?.section;
        const Icon = item.icon;
        return (
          <div key={item.to}>
            {showSection ? <div className="nav-section">{item.section}</div> : null}
            <NavLink to={item.to} end={item.to === '/'} className={({ isActive }) => 'nav-item' + (isActive ? ' active' : '')} onClick={() => setMobileOpen(false)}>
              <Icon size={16} strokeWidth={1.8} />
              <span>{item.label}</span>
            </NavLink>
          </div>
        );
      })}
    </nav>
  );

  return (
    <div className="shell">
      <aside className={"shell-sidebar" + (mobileOpen ? ' open' : '')}>
        <div className="shell-brand">
          <div className="brand-mark">SF</div>
          <div>
            <div className="brand-name">StockFlow 360</div>
            <div className="brand-sub">Industrial ERP</div>
          </div>
        </div>
        {nav}
        <div className="shell-sidebar-foot">
          <div className="sidebar-org" title={user?.organizationId || ''}>{user?.email}</div>
        </div>
      </aside>
      {mobileOpen ? <div className="shell-backdrop" onClick={() => setMobileOpen(false)} /> : null}
      <div className="shell-main">
        <header className="shell-header">
          <div className="shell-header-left">
            <button className="btn btn-ghost btn-icon mobile-menu" onClick={() => setMobileOpen((v) => !v)} aria-label="Toggle menu">
              {mobileOpen ? <X size={18} /> : <Menu size={18} />}
            </button>
            <div>
              <div className="shell-page-title">{title}</div>
              <div className="shell-breadcrumb">StockFlow 360 / {title}</div>
            </div>
          </div>
          <div className="shell-header-right">
            <button className="btn btn-ghost btn-icon" onClick={toggle} aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'} title={theme === 'dark' ? 'Light theme' : 'Dark theme'}>
              {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
            </button>
            <div className="user-chip" title={user?.organizationId || ''}>
              <div className="user-avatar">{(user?.email || 'U').slice(0, 1).toUpperCase()}</div>
              <div className="user-meta">
                <div className="user-name">{user?.firstName ? `${user.firstName} ${user.lastName || ''}`.trim() : user?.email}</div>
                <div className="user-org">{user?.organizationId?.slice(0, 8)}…</div>
              </div>
            </div>
            <button className="btn btn-secondary btn-sm" onClick={() => void logout()}><LogOut size={14} /> Sign out</button>
          </div>
        </header>
        <main className="shell-content">{children}</main>
      </div>
      <style>{`
        .shell { display:flex; min-height:100%; background:var(--bg); }
        .shell-sidebar { width:252px; flex:0 0 252px; background:var(--surface); border-right:1px solid var(--border); display:flex; flex-direction:column; position:sticky; top:0; height:100vh; }
        .shell-brand { display:flex; align-items:center; gap:12px; padding:20px 20px 16px; border-bottom:1px solid var(--border); }
        .brand-mark { width:34px; height:34px; border-radius:8px; background:var(--accent); color:#fff; display:flex; align-items:center; justify-content:center; font-weight:700; font-size:13px; letter-spacing:0.02em; }
        .brand-name { font-size:15px; font-weight:700; color:var(--text); letter-spacing:-0.01em; }
        .brand-sub { font-size:11px; color:var(--text-muted); margin-top:1px; }
        .shell-nav { padding:12px 12px; overflow:auto; flex:1; }
        .nav-section { font-size:10px; font-weight:700; letter-spacing:0.08em; color:var(--text-muted); padding:14px 10px 6px; }
        .nav-item { display:flex; align-items:center; gap:10px; padding:9px 10px; border-radius:6px; color:var(--text-secondary); font-size:13px; font-weight:500; text-decoration:none; margin-bottom:2px; }
        .nav-item:hover { background:var(--surface-2); color:var(--text); text-decoration:none; }
        .nav-item.active { background:var(--accent-soft); color:var(--accent); }
        .shell-sidebar-foot { padding:14px 16px; border-top:1px solid var(--border); }
        .sidebar-org { font-size:12px; color:var(--text-muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .shell-main { flex:1; min-width:0; display:flex; flex-direction:column; }
        .shell-header { height:64px; border-bottom:1px solid var(--border); background:var(--surface); display:flex; align-items:center; justify-content:space-between; gap:16px; padding:0 24px; position:sticky; top:0; z-index:10; }
        .shell-header-left { display:flex; align-items:center; gap:12px; }
        .shell-page-title { font-size:15px; font-weight:600; color:var(--text); }
        .shell-breadcrumb { font-size:11px; color:var(--text-muted); margin-top:2px; }
        .shell-header-right { display:flex; align-items:center; gap:10px; }
        .user-chip { display:flex; align-items:center; gap:10px; padding-left:10px; border-left:1px solid var(--border); margin-left:4px; }
        .user-avatar { width:30px; height:30px; border-radius:999px; background:var(--accent-soft); color:var(--accent); display:flex; align-items:center; justify-content:center; font-size:12px; font-weight:700; }
        .user-name { font-size:13px; font-weight:500; color:var(--text); }
        .user-org { font-size:11px; color:var(--text-muted); font-family:var(--mono); }
        .shell-content { flex:1; }
        .mobile-menu { display:none; }
        .shell-backdrop { display:none; }
        @media (max-width: 980px) {
          .shell-sidebar { position:fixed; left:0; top:0; bottom:0; z-index:40; transform:translateX(-105%); transition:transform var(--transition); box-shadow:var(--shadow-2); }
          .shell-sidebar.open { transform:translateX(0); }
          .shell-backdrop { display:block; position:fixed; inset:0; background:rgba(0,0,0,0.25); z-index:30; }
          .mobile-menu { display:inline-flex; }
          .user-meta { display:none; }
          .shell-header { padding:0 16px; }
        }
      `}</style>
    </div>
  );
}
