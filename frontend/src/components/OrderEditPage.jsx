import { useEffect, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { apiRequest } from '../auth/api.js'
import OrderForm from './OrderForm.jsx'

export default function OrderEditPage() {
  const { orderId } = useParams()
  const navigate = useNavigate()
  const [order, setOrder] = useState(null)
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    apiRequest(`/orders/${encodeURIComponent(orderId)}`)
      .then(({ order: currentOrder }) => {
        if (active) setOrder(currentOrder)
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
  }, [orderId])

  async function updateOrder(values) {
    setSubmitting(true)
    setError('')
    try {
      const { order: updatedOrder } = await apiRequest(`/orders/${encodeURIComponent(orderId)}`, {
        method: 'PATCH',
        body: JSON.stringify(values),
      })
      navigate(`/dashboard/orders/${updatedOrder.id}`, {
        replace: true,
        state: { notice: 'Order details updated successfully.' },
      })
    } catch (requestError) {
      setError(requestError.code === 'ORDER_NUMBER_CONFLICT'
        ? 'That order number is already in use in your SHG. Choose another number.'
        : requestError.message)
    } finally {
      setSubmitting(false)
    }
  }

  if (loading) return <p className="panel-message" aria-live="polite">Loading order details…</p>
  if (error && !order) {
    return (
      <div className="orders-error" role="alert">
        <p>{error}</p>
        <Link to={`/dashboard/orders/${orderId}`} className="secondary-button"><ArrowLeft size={14} />Back to order</Link>
      </div>
    )
  }

  return (
    <div className="management-page">
      <div className="orders-page-heading">
        <div>
          <Link to={`/dashboard/orders/${order.id}`} className="orders-back-link"><ArrowLeft size={15} />Back to order</Link>
          <h2>Edit order</h2>
          <p className="shg-location">Only permitted order details can be changed.</p>
        </div>
      </div>
      <OrderForm
        initialOrder={order}
        onSubmit={updateOrder}
        submitting={submitting}
        error={error}
        submitLabel="Save changes"
      />
    </div>
  )
}
