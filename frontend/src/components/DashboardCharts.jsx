import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'

const statusColors = {
  received: '#aebbc7',
  accepted: '#8297aa',
  in_production: '#c87556',
  quality_check: '#516b85',
  ready: '#6f8d9f',
  completed: '#839c96',
  cancelled: '#b7bdc3',
}

function EmptyChart({ children }) {
  return <div className="chart-empty-state">{children}</div>
}

function OrderStatusChart({ data }) {
  const totalOrders = data.reduce((total, item) => total + item.count, 0)

  return (
    <section className="panel" aria-labelledby="order-status-heading">
      <div className="panel-header">
        <div>
          <h2 className="panel-title" id="order-status-heading">Order status</h2>
          <p className="panel-subtitle">Orders belonging to your SHG</p>
        </div>
      </div>
      {totalOrders === 0 ? (
        <EmptyChart>No order records are available to chart yet.</EmptyChart>
      ) : (
        <div className="order-chart-layout">
          <div className="donut-wrap">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={data} dataKey="count" nameKey="status" innerRadius={62} outerRadius={83} paddingAngle={3} stroke="none">
                  {data.map((item) => <Cell key={item.status} fill={statusColors[item.status] ?? '#8297aa'} />)}
                </Pie>
                <Tooltip formatter={(value, name) => [`${value} orders`, String(name).replaceAll('_', ' ')]} />
              </PieChart>
            </ResponsiveContainer>
            <div className="donut-center" aria-hidden="true">
              <strong>{totalOrders}</strong>
              <span>total orders</span>
            </div>
          </div>
          <div className="chart-legend" aria-label="Order status legend">
            {data.map((item) => (
              <div className="legend-item" key={item.status}>
                <span className="legend-dot" style={{ backgroundColor: statusColors[item.status] ?? '#8297aa' }} aria-hidden="true" />
                <span>{item.status.replaceAll('_', ' ')}</span>
                <strong>{item.count}</strong>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}

function ProductionProgressChart({ data }) {
  return (
    <section className="panel" aria-labelledby="production-progress-heading">
      <div className="panel-header">
        <div>
          <h2 className="panel-title" id="production-progress-heading">Production progress</h2>
          <p className="panel-subtitle">Average progress from real assigned work</p>
        </div>
      </div>
      {data.length === 0 ? (
        <EmptyChart>No production tasks are available to chart yet.</EmptyChart>
      ) : (
        <>
          <div className="production-chart">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data} layout="vertical" barSize={12} margin={{ top: 3, right: 12, bottom: 0, left: 3 }}>
                <CartesianGrid horizontal={false} stroke="#edf1f3" />
                <XAxis type="number" domain={[0, 100]} unit="%" tick={{ fill: '#8a97a4', fontSize: 9 }} axisLine={false} tickLine={false} />
                <YAxis type="category" dataKey="stage" width={95} tick={{ fill: '#667688', fontSize: 10 }} axisLine={false} tickLine={false} />
                <Tooltip formatter={(value) => [`${value}%`, 'Average completion']} />
                <Bar dataKey="averageProgress" name="Average completion" fill="#c87556" radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <p className="production-chart-caption">Based on {data.reduce((count, item) => count + item.tasks, 0)} assigned tasks</p>
        </>
      )}
    </section>
  )
}

export default function DashboardCharts({ orderStatuses, productionProgress }) {
  return (
    <div className="analytics-grid">
      <OrderStatusChart data={orderStatuses} />
      <ProductionProgressChart data={productionProgress} />
    </div>
  )
}
