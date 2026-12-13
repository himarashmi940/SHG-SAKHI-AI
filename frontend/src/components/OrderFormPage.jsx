import { useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { apiRequest } from '../auth/api.js'
import OrderForm from './OrderForm.jsx'
import AiOrderAssistant from './AiOrderAssistant.jsx'

export default function OrderFormPage() {
  const navigate = useNavigate()
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  async function createOrder(values) {
    setSubmitting(true)
    setError('')
    try {
      await apiRequest('/orders', { method: 'POST', body: JSON.stringify(values) })
      navigate('/dashboard/orders', {
        replace: true,
        state: { notice: 'Order created successfully.' },
      })
    } catch (requestError) {
      setError(requestError.code === 'ORDER_NUMBER_CONFLICT'
        ? 'That order number is already in use in your SHG. Choose another number.'
        : requestError.message)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="management-page">
      <div className="orders-page-heading">
        <div>
          <Link to="/dashboard/orders" className="orders-back-link"><ArrowLeft size={15} />Back to orders</Link>
          <h2>Create order</h2>
          <p className="shg-location">Create an order in your SHG. New orders start in Received status.</p>
        </div>
      </div>
      <OrderForm onSubmit={createOrder} submitting={submitting} error={error} submitLabel="Create order" />
      <AiOrderAssistant />
    </div>
  )
}
