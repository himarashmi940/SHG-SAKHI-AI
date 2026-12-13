import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { ClipboardCheck, UsersRound } from 'lucide-react'
import { Link, useOutletContext } from 'react-router-dom'
import { apiRequest } from '../auth/api.js'
import MemberActivity from './MemberActivity.jsx'
import MetricCard from './MetricCard.jsx'
import RecentOrders from './RecentOrders.jsx'

const DashboardCharts = lazy(() => import('./DashboardCharts.jsx'))

const metricDefinitions = [
  { label: 'Total Orders', key: 'totalOrders', icon: 'ClipboardList', tone: 'terracotta', to: '/dashboard/orders' },
  { label: 'Active Members', key: 'activeMembers', icon: 'UsersRound', tone: 'blue' },
  { label: 'Orders in Production', key: 'ordersInProduction', icon: 'Factory', tone: 'terracotta' },
]

function pendingPaymentValue(payments) {
  if (!payments.length) return '₹0'
  return payments.map(({ currency, amountMinor }) => (
    new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 2 }).format(amountMinor / 100)
  )).join(' · ')
}

export default function Dashboard() {
  const { searchTerm } = useOutletContext()
  const [summary, setSummary] = useState(null)
  const [shg, setShg] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let active = true
    Promise.all([apiRequest('/dashboard/summary'), apiRequest('/shgs/me')])
      .then(([dashboard, profile]) => {
        if (!active) return
        setSummary(dashboard)
        setShg(profile.shg)
        setError('')
      })
      .catch((requestError) => {
        if (active) setError(requestError.message)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  const metrics = useMemo(() => {
    if (!summary) return []
    return [
      ...metricDefinitions.map((definition) => ({
        ...definition,
        value: summary.metrics[definition.key],
        note: definition.key === 'activeMembers' && summary.metrics.activeMembers === 0
          ? 'Invite your first SHG member'
          : definition.key === 'totalOrders' && summary.metrics.totalOrders === 0
            ? 'No orders have been received'
            : 'From records in your SHG',
      })),
      {
        label: 'Pending Payments',
        value: pendingPaymentValue(summary.metrics.pendingPayments),
        note: summary.metrics.paymentRecordCount === 0
          ? 'No payment records available'
          : `${summary.metrics.pendingPayments.reduce((total, payment) => total + payment.count, 0)} pending records`,
        icon: 'Wallet',
        tone: 'blue',
      },
    ]
  }, [summary])

  if (loading) {
    return <div className="dashboard-loading" aria-live="polite">Loading your SHG workspace…</div>
  }
  if (error) {
    return <div className="dashboard-error" role="alert"><strong>Dashboard unavailable</strong><span>{error}</span></div>
  }

  return (
    <>
      <div className="dashboard-intro">
        <div>
          <h2>{shg?.name ?? 'Your SHG overview'}</h2>
          {shg?.location && <p className="shg-location">{shg.location}</p>}
        </div>
        <span className="live-data-badge"><ClipboardCheck size={13} aria-hidden="true" />Live records for your SHG</span>
      </div>
      {summary.metrics.totalOrders === 0 && summary.metrics.activeMembers === 0 && (
        <section className="onboarding-banner">
          <div>
            <h2>Welcome! Let&apos;s set up your SHG.</h2>
            <p>Your workspace is ready. Invite members to get started; orders and activity will appear here as your group uses the platform.</p>
          </div>
          <Link to="/dashboard/members" className="onboarding-action"><UsersRound size={16} />Invite your first SHG member</Link>
        </section>
      )}
      <section className="metrics-grid" aria-label="Dashboard summary" aria-busy={loading}>
        {metrics.map((metric) => <MetricCard key={metric.label} {...metric} />)}
      </section>
      <Suspense fallback={<div className="analytics-loading" aria-label="Loading analytics charts" />}>
        <DashboardCharts orderStatuses={summary.orderStatuses} productionProgress={summary.productionProgress} />
      </Suspense>
      <RecentOrders searchTerm={searchTerm} orders={summary.recentOrders} />
      <MemberActivity tasks={summary.memberActivity} />
      <p className="dashboard-footnote">Dashboard figures are read from your authenticated SHG records.</p>
    </>
  )
}
