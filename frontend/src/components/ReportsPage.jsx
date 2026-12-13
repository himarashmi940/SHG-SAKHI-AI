import { useEffect, useMemo, useState } from 'react'
import { Download, FileBarChart, RefreshCw } from 'lucide-react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { apiRequest } from '../auth/api.js'

const pageLimit = 100
const chartColors = ['#24344d', '#c87556', '#7c91a5', '#a8b7c5', '#526d87', '#d89b82', '#9d7567']
const moneyFormatter = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 })

function formatRupees(minor) {
  if (!Number.isSafeInteger(minor) || minor < 0) return 'Unavailable'
  return moneyFormatter.format(minor / 100)
}

async function loadOptions() {
  const firstPage = await apiRequest(`/orders?page=1&limit=${pageLimit}`)
  const orders = [...firstPage.orders]
  for (let page = 2; page <= firstPage.pagination.totalPages; page += 1) {
    const response = await apiRequest(`/orders?page=${page}&limit=${pageLimit}`)
    orders.push(...response.orders)
  }
  const members = await apiRequest('/shgs/me/members')
  return { orders, members: members.members }
}

function downloadCsv(filename, rows) {
  const escape = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`
  const csv = rows.map((row) => row.map(escape).join(',')).join('\r\n')
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  link.download = filename
  link.click()
  URL.revokeObjectURL(link.href)
}

function DataTable({ columns, rows, emptyMessage }) {
  if (!rows.length) return <p className="reports-empty">{emptyMessage}</p>
  return (
    <div className="table-wrap">
      <table className="orders-table">
        <thead><tr>{columns.map((column) => <th key={column.label} scope="col">{column.label}</th>)}</tr></thead>
        <tbody>{rows.map((row, index) => (
          <tr key={row.id ?? row.orderId ?? row.memberId ?? row.status ?? index}>
            {columns.map((column) => <td key={column.label}>{column.render ? column.render(row) : row[column.key] ?? '—'}</td>)}
          </tr>
        ))}</tbody>
      </table>
    </div>
  )
}

function ChartPanel({ title, children }) {
  return <section className="panel reports-chart-panel"><h3 className="panel-title">{title}</h3>{children}</section>
}

export default function ReportsPage() {
  const [options, setOptions] = useState({ orders: [], members: [] })
  const [filters, setFilters] = useState({ startDate: '', endDate: '', orderId: '', memberId: '', orderStatus: '', paymentStatus: '', settlementStatus: '' })
  const [reports, setReports] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  async function fetchReports(nextFilters = filters) {
    const params = new URLSearchParams()
    Object.entries(nextFilters).forEach(([key, value]) => { if (value) params.set(key, value) })
    const result = await apiRequest(`/dashboard/reports${params.size ? `?${params.toString()}` : ''}`)
    setReports(result)
  }

  useEffect(() => {
    let active = true
    Promise.all([loadOptions(), apiRequest('/dashboard/reports')])
      .then(([loadedOptions, reportData]) => {
        if (!active) return
        setOptions(loadedOptions)
        setReports(reportData)
      })
      .catch((requestError) => { if (active) setError(requestError.message) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  const orderStatusRows = useMemo(() => reports?.orders.byStatus ?? [], [reports])
  const productionRows = useMemo(() => reports?.production.tasksByStatus ?? [], [reports])
  const qualityRows = useMemo(() => reports ? [
    { status: 'Accepted', quantity: reports.quality.acceptedQuantity },
    { status: 'Rejected', quantity: reports.quality.rejectedQuantity },
  ] : [], [reports])
  const paymentRows = useMemo(() => reports ? [
    { status: 'Received', amountMinor: reports.financial.customer.receivedMinor },
    { status: 'Outstanding', amountMinor: reports.financial.customer.outstandingMinor },
  ] : [], [reports])
  const settlementRows = reports?.financial.settlements.byMember ?? []

  async function applyFilters(event) {
    event.preventDefault()
    setLoading(true)
    setError('')
    try {
      await fetchReports(filters)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setLoading(false)
    }
  }

  function exportOrders() {
    downloadCsv('shg-orders-report.csv', [
      ['Order ID', 'Product', 'Quantity', 'Deadline', 'Status'],
      ...reports.orders.items.map((order) => [order.orderNumber, order.product, order.quantity, order.deadline ? new Date(order.deadline).toLocaleDateString() : '', order.status]),
    ])
  }

  function exportSettlements() {
    downloadCsv('shg-member-settlement-summary.csv', [
      ['Member', 'Proposed INR', 'Approved INR', 'Actually paid INR', 'Pending approval INR', 'Approved outstanding INR'],
      ...settlementRows.map((member) => [
        member.memberName,
        formatRupees(member.proposedMinor),
        formatRupees(member.approvedMinor),
        formatRupees(member.paidMinor),
        formatRupees(member.pendingApprovalMinor),
        formatRupees(member.approvedOutstandingMinor),
      ]),
    ])
  }

  if (loading && !reports) return <p className="panel-message" aria-live="polite">Loading saved SHG reports…</p>
  if (error && !reports) return <div className="dashboard-error" role="alert"><strong>Reports unavailable</strong><span>{error}</span></div>
  if (!reports) return null

  return (
    <div className="management-page reports-page">
      <div className="orders-page-heading">
        <div><h2><FileBarChart size={21} /> Reports Dashboard</h2><p className="shg-location">Summaries are computed from saved records for your authenticated SHG only.</p></div>
        <button type="button" className="secondary-button" disabled={loading} onClick={() => {
          setLoading(true)
          setError('')
          fetchReports().catch((requestError) => setError(requestError.message)).finally(() => setLoading(false))
        }}><RefreshCw size={15} />Refresh</button>
      </div>
      {error && <p className="form-error allocation-alert" role="alert">{error}</p>}
      <form className="panel reports-filters" onSubmit={applyFilters}>
        <label className="form-field"><span>From</span><input type="date" value={filters.startDate} onChange={(event) => setFilters({ ...filters, startDate: event.target.value })} /></label>
        <label className="form-field"><span>To</span><input type="date" value={filters.endDate} onChange={(event) => setFilters({ ...filters, endDate: event.target.value })} /></label>
        <label className="form-field"><span>Order</span><select value={filters.orderId} onChange={(event) => setFilters({ ...filters, orderId: event.target.value })}><option value="">All orders</option>{options.orders.map((order) => <option key={order.id} value={order.id}>{order.orderNumber} · {order.product}</option>)}</select></label>
        <label className="form-field"><span>Member</span><select value={filters.memberId} onChange={(event) => setFilters({ ...filters, memberId: event.target.value })}><option value="">All members</option>{options.members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}</select></label>
        <label className="form-field"><span>Order status</span><select value={filters.orderStatus} onChange={(event) => setFilters({ ...filters, orderStatus: event.target.value })}><option value="">All statuses</option>{['received', 'accepted', 'in_production', 'quality_check', 'ready', 'completed', 'cancelled'].map((status) => <option key={status} value={status}>{status.replaceAll('_', ' ')}</option>)}</select></label>
        <label className="form-field"><span>Invoice status</span><select value={filters.paymentStatus} onChange={(event) => setFilters({ ...filters, paymentStatus: event.target.value })}><option value="">All invoice statuses</option>{['pending', 'partially_paid', 'paid', 'voided'].map((status) => <option key={status} value={status}>{status.replaceAll('_', ' ')}</option>)}</select></label>
        <label className="form-field"><span>Settlement status</span><select value={filters.settlementStatus} onChange={(event) => setFilters({ ...filters, settlementStatus: event.target.value })}><option value="">All settlement statuses</option>{['pending', 'approved', 'partially_settled', 'settled', 'rejected', 'expired'].map((status) => <option key={status} value={status}>{status.replaceAll('_', ' ')}</option>)}</select></label>
        <button type="submit" className="primary-button" disabled={loading}>Apply filters</button>
      </form>

      <section className="reports-metrics" aria-label="Report totals">
        <article className="metric-card"><span>Total orders</span><strong>{reports.orders.total}</strong><small>{reports.orders.completed} completed · {reports.orders.pending} pending</small></article>
        <article className="metric-card"><span>Production tasks</span><strong>{reports.production.tasks.length}</strong><small>{reports.production.memberProgress.reduce((sum, member) => sum + member.completedTasks, 0)} completed</small></article>
        <article className="metric-card"><span>Accepted / rejected</span><strong>{reports.quality.acceptedQuantity} / {reports.quality.rejectedQuantity}</strong><small>{reports.quality.totalInspections} approved inspections</small></article>
        <article className="metric-card"><span>Customer outstanding</span><strong>{formatRupees(reports.financial.customer.outstandingMinor)}</strong><small>{formatRupees(reports.financial.customer.receivedMinor)} received</small></article>
        <article className="metric-card"><span>Actually settled to members</span><strong>{formatRupees(reports.financial.settlements.paidMinor)}</strong><small>Approval and proposed values are reported separately below</small></article>
      </section>

      <section className="reports-chart-grid">
        <ChartPanel title="Orders by status">
          {orderStatusRows.length ? <ResponsiveContainer width="100%" height={260}><PieChart><Pie data={orderStatusRows} dataKey="count" nameKey="status" outerRadius={85} label={({ status, count }) => `${status.replaceAll('_', ' ')}: ${count}`}>{orderStatusRows.map((entry, index) => <Cell key={entry.status} fill={chartColors[index % chartColors.length]} />)}</Pie><Tooltip /><Legend /></PieChart></ResponsiveContainer> : <p className="reports-empty">No order records match these filters.</p>}
        </ChartPanel>
        <ChartPanel title="Production tasks by status">
          {productionRows.length ? <ResponsiveContainer width="100%" height={260}><BarChart data={productionRows}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="status" /><YAxis allowDecimals={false} /><Tooltip /><Bar dataKey="count" name="Tasks" fill="#24344d" /></BarChart></ResponsiveContainer> : <p className="reports-empty">No task records match these filters.</p>}
        </ChartPanel>
        <ChartPanel title="Approved inspection quantities">
          <ResponsiveContainer width="100%" height={260}><BarChart data={qualityRows}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="status" /><YAxis allowDecimals={false} /><Tooltip /><Bar dataKey="quantity" name="Units"><Cell fill="#24344d" /><Cell fill="#c87556" /></Bar></BarChart></ResponsiveContainer>
        </ChartPanel>
        <ChartPanel title="Customer receivables (INR)">
          <ResponsiveContainer width="100%" height={260}><BarChart data={paymentRows}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="status" /><YAxis tickFormatter={(value) => `₹${Math.round(value / 100)}`} /><Tooltip formatter={(value) => formatRupees(value)} /><Bar dataKey="amountMinor" name="Amount" fill="#c87556" /></BarChart></ResponsiveContainer>
        </ChartPanel>
        <ChartPanel title="Member settlements (INR)">
          {settlementRows.length ? <ResponsiveContainer width="100%" height={280}><BarChart data={settlementRows}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="memberName" /><YAxis tickFormatter={(value) => `₹${Math.round(value / 100)}`} /><Tooltip formatter={(value) => formatRupees(value)} /><Legend /><Bar dataKey="proposedMinor" name="Proposed" fill="#a8b7c5" /><Bar dataKey="approvedMinor" name="Approved" fill="#24344d" /><Bar dataKey="paidMinor" name="Actually paid" fill="#c87556" /></BarChart></ResponsiveContainer> : <p className="reports-empty">No member settlement records match these filters.</p>}
        </ChartPanel>
      </section>

      <section className="panel reports-table-panel">
        <div className="panel-header"><div><h2 className="panel-title">Order report</h2><p className="panel-subtitle">Orders and deadlines saved for the selected scope.</p></div><button type="button" className="secondary-button" onClick={exportOrders}><Download size={15} />Export CSV</button></div>
        <DataTable columns={[
          { label: 'Order ID', key: 'orderNumber' },
          { label: 'Product', key: 'product' },
          { label: 'Quantity', key: 'quantity' },
          { label: 'Deadline', render: (row) => row.deadline ? new Date(row.deadline).toLocaleDateString() : 'Not set' },
          { label: 'Status', key: 'status' },
        ]} rows={reports.orders.items} emptyMessage="No orders match the selected filters." />
      </section>

      <section className="panel reports-table-panel">
        <div className="panel-header"><div><h2 className="panel-title">Member contribution and settlements</h2><p className="panel-subtitle">Contribution counts and actual financial states; no productivity ranking is inferred.</p></div><button type="button" className="secondary-button" onClick={exportSettlements}><Download size={15} />Export settlements</button></div>
        <p className="reports-financial-note">
          Proposed {formatRupees(reports.financial.settlements.proposedMinor)} · Approved {formatRupees(reports.financial.settlements.approvedMinor)} · Paid {formatRupees(reports.financial.settlements.paidMinor)} · Awaiting approval {formatRupees(reports.financial.settlements.pendingApprovalMinor)} · Approved balance {formatRupees(reports.financial.settlements.approvedOutstandingMinor)}
        </p>
        <DataTable columns={[
          { label: 'Member', key: 'memberName' },
          { label: 'Allocated tasks', key: 'taskCount' },
          { label: 'Completed tasks', key: 'completedTasks' },
          { label: 'Allocated units', key: 'allocatedQuantity' },
          { label: 'Completed units', key: 'completedQuantity' },
          { label: 'Average progress', render: (row) => `${row.averageProgress}%` },
          { label: 'Proposed', render: (row) => formatRupees(reports.financial.settlements.byMember.find((item) => item.memberId === row.memberId)?.proposedMinor ?? 0) },
          { label: 'Approved', render: (row) => formatRupees(reports.financial.settlements.byMember.find((item) => item.memberId === row.memberId)?.approvedMinor ?? 0) },
          { label: 'Paid', render: (row) => formatRupees(reports.financial.settlements.byMember.find((item) => item.memberId === row.memberId)?.paidMinor ?? 0) },
        ]} rows={reports.workAllocation.byMember} emptyMessage="No member work records match these filters." />
      </section>

      <section className="reports-chart-grid">
        <section className="panel reports-table-panel"><h2 className="panel-title">Work task details</h2><DataTable columns={[
          { label: 'Task', key: 'title' }, { label: 'Member', key: 'memberName' }, { label: 'Order', key: 'orderNumber' }, { label: 'Quantity', key: 'quantity' }, { label: 'Progress', render: (row) => `${row.progress}%` }, { label: 'Status', key: 'status' },
        ]} rows={reports.production.tasks} emptyMessage="No production tasks match these filters." /></section>
        <section className="panel reports-table-panel"><h2 className="panel-title">Quality and defects</h2>
          <p className="reports-financial-note">{reports.quality.totalInspections} approved inspections · {reports.quality.acceptedQuantity} accepted · {reports.quality.rejectedQuantity} rejected</p>
          {reports.quality.defectsByCategory.length ? <ul className="reports-defect-list">{reports.quality.defectsByCategory.map((item) => <li key={item.category}>{item.category.replaceAll('_', ' ')} <strong>{item.quantity}</strong></li>)}</ul> : <p className="reports-empty">No approved inspection defects are recorded.</p>}
          <p className="reports-financial-note">Rework proposals: {reports.quality.reworkByStatus.map((item) => `${item.status.replaceAll('_', ' ')} ${item.count}`).join(' · ') || 'none'}</p>
        </section>
      </section>
      <p className="dashboard-footnote">Pending quality proposals are excluded from inspection totals. Settlement proposals, approvals and actual payments are not treated as interchangeable.</p>
    </div>
  )
}
