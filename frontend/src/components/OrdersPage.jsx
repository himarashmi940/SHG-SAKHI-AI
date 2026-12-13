import { useEffect, useMemo, useState } from 'react'
import { Plus, RefreshCw } from 'lucide-react'
import { Link, useLocation, useOutletContext } from 'react-router-dom'
import { apiRequest } from '../auth/api.js'

const pageSize = 10
const statuses = [
  ['received', 'Received'],
  ['accepted', 'Accepted'],
  ['in_production', 'In production'],
  ['quality_check', 'Quality check'],
  ['ready', 'Ready'],
  ['completed', 'Completed'],
  ['cancelled', 'Cancelled'],
]

function displayDate(value) {
  if (!value) return 'Not set'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Not available' : date.toLocaleDateString()
}

function StatusBadge({ status }) {
  return <span className={`status-pill status-${status}`}>{status.replaceAll('_', ' ')}</span>
}

export default function OrdersPage() {
  const { searchTerm = '' } = useOutletContext()
  const location = useLocation()
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const [orders, setOrders] = useState([])
  const [pagination, setPagination] = useState({ page: 1, total: 0, totalPages: 0 })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const notice = location.state?.notice ?? ''
  const [refreshKey, setRefreshKey] = useState(0)

  useEffect(() => {
    let active = true
    const query = new URLSearchParams({ page: String(page), limit: String(pageSize) })
    if (status) query.set('status', status)
    apiRequest(`/orders?${query.toString()}`)
      .then((response) => {
        if (!active) return
        setOrders(response.orders)
        setPagination(response.pagination)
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
  }, [page, status, refreshKey])

  const visibleOrders = useMemo(() => {
    const query = searchTerm.trim().toLocaleLowerCase()
    if (!query) return orders
    return orders.filter((order) => (
      [order.orderNumber, order.product, order.status]
        .some((value) => value.toLocaleLowerCase().includes(query))
    ))
  }, [orders, searchTerm])

  function changeStatus(event) {
    setLoading(true)
    setError('')
    setStatus(event.target.value)
    setPage(1)
  }

  function changePage(nextPage) {
    setLoading(true)
    setError('')
    setPage(nextPage)
  }

  function retry() {
    setLoading(true)
    setError('')
    setRefreshKey((current) => current + 1)
  }

  return (
    <div className="management-page">
      <div className="orders-page-heading">
        <div>
          <h2>Orders</h2>
          <p className="shg-location">Order records for your authenticated SHG workspace.</p>
        </div>
        <Link to="/dashboard/orders/new" className="primary-button"><Plus size={16} />Create order</Link>
      </div>

      {notice && <p className="form-success order-notice" role="status">{notice}</p>}

      <section className="panel orders-list-panel" aria-labelledby="orders-list-heading">
        <div className="orders-toolbar">
          <div>
            <h2 className="panel-title" id="orders-list-heading">Order records</h2>
            <p className="panel-subtitle">{pagination.total} {pagination.total === 1 ? 'order' : 'orders'} in this view</p>
          </div>
          <label className="orders-filter">
            <span>Status</span>
            <select value={status} onChange={changeStatus} aria-label="Filter orders by status">
              <option value="">All statuses</option>
              {statuses.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
        </div>

        {loading ? (
          <p className="panel-message" aria-live="polite">Loading orders…</p>
        ) : error ? (
          <div className="orders-error" role="alert">
            <p>{error}</p>
            <button type="button" className="secondary-button" onClick={retry}>
              <RefreshCw size={14} />Retry
            </button>
          </div>
        ) : orders.length === 0 ? (
          <div className="orders-empty">
            <h3>{status ? 'No orders in this status' : 'No orders yet'}</h3>
            <p>{status
              ? 'There are no matching records for the selected status.'
              : 'Orders created for your SHG will appear here. No sample records are shown.'}</p>
            {!status && <Link to="/dashboard/orders/new" className="primary-button"><Plus size={15} />Create your first order</Link>}
          </div>
        ) : visibleOrders.length === 0 ? (
          <div className="orders-empty">
            <h3>No matching orders</h3>
            <p>Try another search term or clear the status filter.</p>
          </div>
        ) : (
          <>
            <div className="table-wrap">
              <table className="orders-table management-orders-table">
                <thead>
                  <tr>
                    <th scope="col">Order number</th>
                    <th scope="col">Product</th>
                    <th scope="col">Quantity</th>
                    <th scope="col">Deadline</th>
                    <th scope="col">Status</th>
                    <th scope="col">Created</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleOrders.map((order) => (
                    <tr key={order.id}>
                      <td className="order-id"><Link to={`/dashboard/orders/${order.id}`}>{order.orderNumber}</Link></td>
                      <td>{order.product}</td>
                      <td>{order.quantity.toLocaleString()}</td>
                      <td>{displayDate(order.deadline)}</td>
                      <td><StatusBadge status={order.status} /></td>
                      <td>{displayDate(order.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <nav className="orders-pagination" aria-label="Order pages">
              <span>Page {pagination.page} of {Math.max(pagination.totalPages, 1)}</span>
              <div>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={page <= 1 || loading}
                  onClick={() => changePage(page - 1)}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={page >= pagination.totalPages || loading}
                  onClick={() => changePage(page + 1)}
                >
                  Next
                </button>
              </div>
            </nav>
          </>
        )}
      </section>
    </div>
  )
}
