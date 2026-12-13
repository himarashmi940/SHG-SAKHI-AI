import { Package } from 'lucide-react'
import { Link } from 'react-router-dom'

function normalize(value) {
  return value.toLocaleLowerCase()
}

export default function RecentOrders({ searchTerm, orders = [] }) {
  const query = normalize(searchTerm.trim())
  const filteredOrders = orders.filter((order) => (
    [order.orderNumber, order.product, order.status].some((value) => normalize(value).includes(query))
  ))

  return (
    <section className="panel orders-panel" aria-labelledby="recent-orders-heading">
      <div className="panel-header">
        <div>
          <h2 className="panel-title" id="recent-orders-heading">Recent orders</h2>
          <p className="panel-subtitle">Orders belonging to your SHG</p>
        </div>
        <Link to="/dashboard/orders" className="back-link orders-action">View orders</Link>
      </div>
      <div className="table-wrap">
        <table className="orders-table">
          <thead>
            <tr>
              <th scope="col">Order ID</th>
              <th scope="col">Product</th>
              <th scope="col">Quantity</th>
              <th scope="col">Assigned members</th>
              <th scope="col">Deadline</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {filteredOrders.map((order) => (
              <tr key={order.id}>
                <td className="order-id">{order.orderNumber}</td>
                <td className="product-cell">
                  <span className="product-thumb"><Package size={14} aria-hidden="true" /></span>
                  {order.product}
                </td>
                <td>{order.quantity}</td>
                <td>{order.assignedMembers.length ? order.assignedMembers.join(', ') : 'Not assigned'}</td>
                <td>{order.deadline ? new Date(order.deadline).toLocaleDateString() : 'Not set'}</td>
                <td>
                  <span className={`status-pill ${order.status === 'in_production' ? 'in-production' : order.status === 'ready' ? 'ready' : 'pending'}`}>
                    {order.status.replaceAll('_', ' ')}
                  </span>
                </td>
              </tr>
            ))}
            {filteredOrders.length === 0 && orders.length > 0 && (
              <tr>
                <td className="no-results" colSpan="6">No orders match “{searchTerm.trim()}”.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {orders.length === 0 && (
        <div className="empty-panel-state orders-empty-state">
          <p>You haven&apos;t received any orders yet.</p>
          <Link to="/dashboard/orders">Order management is not available yet</Link>
        </div>
      )}
    </section>
  )
}
