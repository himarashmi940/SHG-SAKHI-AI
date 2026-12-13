import { ClipboardList } from 'lucide-react'
import { Link } from 'react-router-dom'

export default function MemberActivity({ tasks = [] }) {
  return (
    <section className="panel activity-panel" aria-labelledby="member-activity-heading">
      <div className="panel-header">
        <div>
          <h2 className="panel-title" id="member-activity-heading">Member activity</h2>
          <p className="panel-subtitle">Recent work assigned to SHG members</p>
        </div>
      </div>
      {tasks.length ? (
        <div className="activity-list">
          {tasks.map((task) => (
            <article className="activity-item" key={task.id}>
              <div className="member-heading">
                <span className="member-avatar" aria-hidden="true">
                  {task.member?.name?.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase() ?? <ClipboardList size={15} />}
                </span>
                <div>
                  <div className="member-name">{task.member?.name ?? 'Member unavailable'}</div>
                  <div className="member-task">{task.title}</div>
                </div>
              </div>
              <div className="progress-meta">
                <span>{task.status.replaceAll('_', ' ')}</span>
                <strong>{task.progress}%</strong>
              </div>
              <div className="progress-track" role="progressbar" aria-label={`${task.title} progress`} aria-valuenow={task.progress} aria-valuemin="0" aria-valuemax="100">
                <div className="progress-fill" style={{ width: `${task.progress}%` }} />
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="empty-panel-state">
          <p>No work allocations are available yet.</p>
          <Link to="/dashboard/work-allocation">Work allocation tools are not available yet</Link>
        </div>
      )}
    </section>
  )
}
