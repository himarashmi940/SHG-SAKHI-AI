import { lazy, Suspense, useState } from 'react'
import {
  ArrowUpRight,
  Boxes,
  Calculator,
  ClipboardCheck,
  ClipboardList,
  Factory,
  FileBarChart,
  LayoutDashboard,
  LogOut,
  Menu,
  PackageCheck,
  Search,
  Settings,
  UsersRound,
  Wallet,
  X,
} from 'lucide-react'
import { BrowserRouter, Link, Navigate, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { AuthProvider } from './auth/AuthContext.jsx'
import { useAuth } from './auth/useAuth.js'
import { PublicOnly, RequireAuth } from './auth/ProtectedRoute.jsx'
import { LoginPage, RegisterChoicePage, RegisterPage } from './components/AuthPages.jsx'
import Dashboard from './components/Dashboard.jsx'
import MemberDashboard from './components/MemberDashboard.jsx'
import MembersPage from './components/MembersPage.jsx'
import OrdersPage from './components/OrdersPage.jsx'
import OrderFormPage from './components/OrderFormPage.jsx'
import OrderDetailPage from './components/OrderDetailPage.jsx'
import OrderEditPage from './components/OrderEditPage.jsx'
import WorkAllocationPage from './components/WorkAllocationPage.jsx'
import ProductionPage from './components/ProductionPage.jsx'
import CostPricingPage from './components/CostPricingPage.jsx'
import QualityMonitoringPage from './components/QualityMonitoringPage.jsx'
import ShgSettingsPage from './components/ShgSettingsPage.jsx'
import { navItems } from './data/dashboardData.js'
import './App.css'

const PaymentSettlementPage = lazy(() => import('./components/PaymentSettlementPage.jsx'))
const ReportsPage = lazy(() => import('./components/ReportsPage.jsx'))

const iconByName = {
  LayoutDashboard,
  Calculator,
  ClipboardList,
  UsersRound,
  Boxes,
  Factory,
  ClipboardCheck,
  Wallet,
  FileBarChart,
  Settings,
}

function Sidebar({ isOpen, onClose }) {
  const location = useLocation()

  return (
    <>
      <button
        className={`sidebar-scrim${isOpen ? ' is-visible' : ''}`}
        type="button"
        aria-label="Close navigation menu"
        onClick={onClose}
      />
      <aside className={`sidebar${isOpen ? ' is-open' : ''}`} aria-label="Main navigation">
        <div className="brand">
          <Link className="brand-link" to="/" onClick={onClose}>
            <span className="brand-mark" aria-hidden="true">
              <Boxes size={22} strokeWidth={2} />
            </span>
            <span className="brand-copy">
              <strong>SHG SAKHI AI</strong>
              <small>Enterprise workspace</small>
            </span>
          </Link>
          <button
            type="button"
            className="sidebar-close icon-button"
            aria-label="Close navigation menu"
            onClick={onClose}
          >
            <X size={19} />
          </button>
        </div>

        <div className="nav-caption">WORKSPACE</div>
        <nav className="side-nav">
          {navItems.map(({ label, href, icon }) => {
            const Icon = iconByName[icon]
            const isActive = href === '/dashboard'
              ? location.pathname === href
              : location.pathname === href || location.pathname.startsWith(`${href}/`)

            return (
              <Link
                key={href}
                className={`nav-link${isActive ? ' active' : ''}`}
                to={href}
                aria-current={isActive ? 'page' : undefined}
                onClick={onClose}
              >
                <Icon size={18} strokeWidth={1.9} aria-hidden="true" />
                <span>{label}</span>
                {isActive && <span className="active-indicator" aria-hidden="true" />}
              </Link>
            )
          })}
        </nav>

        <div className="sidebar-footer">
          <div className="support-card">
            <div className="support-icon"><PackageCheck size={18} /></div>
            <div>
              <strong>Growing together</strong>
              <p>Every order supports a maker.</p>
            </div>
          </div>
          <div className="sidebar-version">SAKHI WORKSPACE <span>v1.0</span></div>
        </div>
      </aside>
    </>
  )
}

function WorkspaceLayout() {
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [searchTerm, setSearchTerm] = useState('')
  const [logoutError, setLogoutError] = useState('')
  const location = useLocation()
  const navigate = useNavigate()
  const { user, logout } = useAuth()
  const currentPage = navItems.find((item) => (
    item.href === location.pathname
    || (item.href !== '/dashboard' && location.pathname.startsWith(`${item.href}/`))
  ))?.label ?? 'Dashboard'

  async function handleLogout() {
    setLogoutError('')
    try {
      await logout()
      navigate('/login', { replace: true })
    } catch (error) {
      setLogoutError(error.message)
    }
  }

  return (
    <div className="workspace">
      <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />
      <main className="main-panel">
        <header className="topbar">
          <div className="page-heading">
            <button
              type="button"
              className="menu-toggle icon-button"
              aria-label="Open navigation menu"
              aria-expanded={sidebarOpen}
              onClick={() => setSidebarOpen(true)}
            >
              <Menu size={21} />
            </button>
            <div>
              <p className="eyebrow">Welcome back, Sakhi</p>
              <h1>{currentPage}</h1>
              <p className="welcome-copy">Here&apos;s what&apos;s happening across your enterprise today.</p>
            </div>
          </div>

          <div className="topbar-actions">
            <label className="search-box">
              <Search size={17} aria-hidden="true" />
              <input
                type="search"
                placeholder="Search orders, products..."
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
                aria-label="Search orders and products"
              />
              <kbd>/</kbd>
            </label>
            <div className="profile">
              <div className="avatar" aria-hidden="true">
                {user.name.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase()}
              </div>
              <div className="profile-copy">
                <strong>{user.name}</strong>
                <span>SHG Leader</span>
              </div>
            </div>
            <button type="button" className="icon-button signout-button" aria-label="Sign out" title="Sign out" onClick={handleLogout}>
              <LogOut size={18} />
            </button>
          </div>
        </header>

        <div className="content-area">
          {logoutError && <p className="inline-error" role="alert">{logoutError}</p>}
          <Outlet context={{ searchTerm }} />
        </div>
      </main>
    </div>
  )
}

function ComingSoon({ title }) {
  return (
    <section className="coming-soon-card">
      <div className="coming-soon-icon"><Boxes size={25} /></div>
      <p className="eyebrow">WORKSPACE SECTION</p>
      <h2>{title}</h2>
      <p>There are no records here yet. This feature is not available until its business workflow is implemented.</p>
      {title === 'Orders' && <p className="coming-soon-action">Create your first order when order management becomes available.</p>}
      <Link to="/dashboard" className="back-link">Back to dashboard <ArrowUpRight size={16} /></Link>
    </section>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<PublicOnly><LoginPage /></PublicOnly>} />
          <Route path="/register" element={<PublicOnly><RegisterChoicePage /></PublicOnly>} />
          <Route path="/register/:role" element={<PublicOnly><RegisterRoleRoute /></PublicOnly>} />
          <Route element={<RequireAuth />}>
            <Route path="/" element={<RoleRedirect />} />
            <Route path="/account-unavailable" element={<AccountUnavailable />} />
            <Route element={<RequireAuth roles={['leader']} />}>
              <Route path="/dashboard" element={<WorkspaceLayout />}>
                <Route index element={<Dashboard />} />
                <Route path="members" element={<MembersPage />} />
                <Route path="orders" element={<OrdersPage />} />
                <Route path="orders/new" element={<OrderFormPage />} />
                <Route path="orders/:orderId/edit" element={<OrderEditPage />} />
                <Route path="orders/:orderId" element={<OrderDetailPage />} />
                <Route path="work-allocation" element={<WorkAllocationPage />} />
                <Route path="production" element={<ProductionPage />} />
                <Route path="cost-pricing" element={<CostPricingPage />} />
                <Route path="quality-checks" element={<QualityMonitoringPage />} />
                <Route path="payments" element={<Suspense fallback={<p className="panel-message">Loading payment workspace…</p>}><PaymentSettlementPage /></Suspense>} />
                <Route path="reports" element={<Suspense fallback={<p className="panel-message">Loading reports…</p>}><ReportsPage /></Suspense>} />
                <Route path="settings" element={<ShgSettingsPage />} />
                {navItems.filter((item) => !['/dashboard', '/dashboard/orders', '/dashboard/members', '/dashboard/work-allocation', '/dashboard/production', '/dashboard/cost-pricing', '/dashboard/quality-checks', '/dashboard/payments', '/dashboard/reports', '/dashboard/settings'].includes(item.href)).map((item) => (
                  <Route key={item.href} path={item.href.slice('/dashboard/'.length)} element={<ComingSoon title={item.label} />} />
                ))}
              </Route>
            </Route>
            <Route element={<RequireAuth roles={['member']} />}>
              <Route path="/member" element={<MemberDashboard />} />
            </Route>
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  )
}

function RegisterRoleRoute() {
  const location = useLocation()
  const role = location.pathname.split('/').filter(Boolean).at(-1)
  return <RegisterPage role={role} />
}

function RoleRedirect() {
  const { user } = useAuth()
  if (user.role === 'leader') return <Navigate to="/dashboard" replace />
  if (user.role === 'member') return <Navigate to="/member" replace />
  return <Navigate to="/account-unavailable" replace />
}

function AccountUnavailable() {
  const { logout } = useAuth()
  const navigate = useNavigate()
  const [error, setError] = useState('')

  async function handleLogout() {
    try {
      await logout()
      navigate('/login', { replace: true })
    } catch (logoutError) {
      setError(logoutError.message)
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-card auth-status-card">
        <div className="auth-mark" aria-hidden="true">S</div>
        <h1>Workspace access is not available</h1>
        <p>This account role does not have a workspace yet. Contact your platform administrator for help.</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button type="button" className="primary-button" onClick={handleLogout}>Sign out</button>
      </section>
    </main>
  )
}
