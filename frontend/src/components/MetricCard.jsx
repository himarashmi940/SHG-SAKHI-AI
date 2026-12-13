import { ClipboardList, Factory, UsersRound, Wallet } from 'lucide-react'
import { Link } from 'react-router-dom'

const metricIcons = {
  ClipboardList,
  UsersRound,
  Factory,
  Wallet,
}

export default function MetricCard({ label, value, note, icon, tone, to }) {
  const Icon = metricIcons[icon]

  const content = (
    <>
      <div className="metric-top">
        <span className="metric-label">{label}</span>
        <span className={`metric-icon ${tone}`}>
          <Icon size={17} strokeWidth={1.9} aria-hidden="true" />
        </span>
      </div>
      <p className="metric-value">{value}</p>
      <p className="metric-note">{note}</p>
    </>
  )

  if (to) return <Link to={to} className="metric-card metric-card-link">{content}</Link>
  return <article className="metric-card">{content}</article>
}
