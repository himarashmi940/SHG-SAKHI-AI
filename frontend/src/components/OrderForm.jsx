import { useState } from 'react'
import { Link } from 'react-router-dom'

function dateValue(value) {
  if (!value) return ''
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString().slice(0, 10)
}

export default function OrderForm({ initialOrder, submitting, error, onSubmit, submitLabel }) {
  const [orderNumber, setOrderNumber] = useState(initialOrder?.orderNumber ?? '')
  const [product, setProduct] = useState(initialOrder?.product ?? '')
  const [quantity, setQuantity] = useState(initialOrder?.quantity ?? '')
  const [deadline, setDeadline] = useState(dateValue(initialOrder?.deadline))
  const [validationError, setValidationError] = useState('')

  async function handleSubmit(event) {
    event.preventDefault()
    setValidationError('')
    const parsedQuantity = Number(quantity)
    if (!Number.isSafeInteger(parsedQuantity) || parsedQuantity <= 0) {
      setValidationError('Quantity must be a positive whole number.')
      return
    }

    await onSubmit({
      orderNumber: orderNumber.trim(),
      product: product.trim(),
      quantity: parsedQuantity,
      deadline: deadline || (initialOrder ? null : undefined),
    })
  }

  return (
    <form className="order-form panel" onSubmit={handleSubmit}>
      <label className="form-field">
        <span>Order number</span>
        <input
          required
          maxLength={80}
          autoComplete="off"
          value={orderNumber}
          onChange={(event) => setOrderNumber(event.target.value)}
        />
      </label>
      <label className="form-field">
        <span>Product name</span>
        <input
          required
          maxLength={200}
          value={product}
          onChange={(event) => setProduct(event.target.value)}
        />
      </label>
      <label className="form-field">
        <span>Quantity</span>
        <input
          type="number"
          required
          min="1"
          step="1"
          value={quantity}
          onChange={(event) => setQuantity(event.target.value)}
        />
      </label>
      <label className="form-field">
        <span>Deadline <small>(optional)</small></span>
        <input
          type="date"
          value={deadline}
          onChange={(event) => setDeadline(event.target.value)}
        />
      </label>
      {(validationError || error) && <p className="form-error order-form-error" role="alert">{validationError || error}</p>}
      <div className="order-form-actions">
        <Link to={initialOrder ? `/dashboard/orders/${initialOrder.id}` : '/dashboard/orders'} className="secondary-button">
          Cancel
        </Link>
        <button type="submit" className="primary-button" disabled={submitting}>
          {submitting ? 'Saving…' : submitLabel}
        </button>
      </div>
      {initialOrder && <p className="order-form-note">Only order number, product, quantity, and deadline can be edited.</p>}
    </form>
  )
}
