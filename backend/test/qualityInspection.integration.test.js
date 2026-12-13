import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'

process.env.NODE_ENV = 'test'
process.env.JWT_SECRET = randomBytes(48).toString('hex')
process.env.FRONTEND_ORIGIN = 'http://localhost:5173'
process.env.COOKIE_NAME = 'shg_quality_test_session'

const [
  { MongoMemoryServer },
  mongooseModule,
  supertestModule,
  appModule,
  userModule,
  orderModule,
  paymentModule,
  taskModule,
  inspectionModule,
  reworkModule,
] = await Promise.all([
  import('mongodb-memory-server'),
  import('mongoose'),
  import('supertest'),
  import('../src/app.js'),
  import('../src/models/User.js'),
  import('../src/models/Order.js'),
  import('../src/models/Payment.js'),
  import('../src/models/WorkTask.js'),
  import('../src/models/QualityInspection.js'),
  import('../src/models/QualityReworkProposal.js'),
])

const mongoose = mongooseModule.default
const request = supertestModule.default
const { createApp } = appModule
const User = userModule.default
const Order = orderModule.default
const Payment = paymentModule.default
const WorkTask = taskModule.default
const QualityInspection = inspectionModule.default
const QualityReworkProposal = reworkModule.default
const origin = process.env.FRONTEND_ORIGIN
const password = `QualityTest${randomBytes(32).toString('hex')}Aa1`

let mongo
let app
let leaderAgent
let otherLeaderAgent
let memberAgent
let leader
let otherLeader
let member
let order
let otherOrder

async function registerLeader(agent, name, email, groupName) {
  await agent.post('/api/auth/register/leader').set('Origin', origin).send({
    name,
    email,
    phone: '',
    password,
    shg: { name: groupName, location: 'Quality Test District' },
  }).expect(201)
  return User.findOne({ email })
}

async function registerMember(agent, leaderCookieAgent, name, email) {
  const invite = await leaderCookieAgent.post('/api/shgs/invite-codes').set('Origin', origin).send({}).expect(201)
  await agent.post('/api/auth/register/member').set('Origin', origin).send({
    name,
    email,
    phone: '',
    password,
    inviteCode: invite.body.inviteCode.code,
  }).expect(201)
  return User.findOne({ email })
}

function inspectionBody(overrides = {}) {
  return {
    traceId: randomUUID(),
    orderId: order._id.toString(),
    inspectionReference: 'QC-BATCH-1',
    inspectedQuantity: 5,
    acceptedQuantity: 4,
    rejectedQuantity: 1,
    defects: [{ category: 'stitching_defect', quantity: 1 }],
    notes: 'One item has a loose seam.',
    ...overrides,
  }
}

function createInspection(agent, payload = inspectionBody()) {
  return agent.post('/api/quality-inspections').set('Origin', origin).send(payload)
}

function reworkBody(overrides = {}) {
  return {
    traceId: randomUUID(),
    title: 'Correct stitching defect',
    stage: 'rework',
    assignments: [{ memberId: member._id.toString(), quantity: 1 }],
    ...overrides,
  }
}

async function approveInspection(agent, payload = inspectionBody()) {
  const created = await createInspection(agent, payload).expect(201)
  const approved = await agent
    .post(`/api/quality-inspections/${created.body.inspection.id}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(200)
  return { created, approved }
}

before(async () => {
  mongo = await MongoMemoryServer.create()
  await mongoose.connect(mongo.getUri())
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()))
  app = createApp()
  leaderAgent = request.agent(app)
  otherLeaderAgent = request.agent(app)
  memberAgent = request.agent(app)

  leader = await registerLeader(leaderAgent, 'Quality Leader', 'quality-leader@example.test', 'Quality SHG')
  otherLeader = await registerLeader(otherLeaderAgent, 'Other Quality Leader', 'other-quality-leader@example.test', 'Other Quality SHG')
  member = await registerMember(memberAgent, leaderAgent, 'Quality Member', 'quality-member@example.test')

  order = await Order.create({
    shgId: leader.shgId,
    orderNumber: `QUALITY-${randomBytes(6).toString('hex')}`,
    product: 'Woven basket',
    quantity: 10,
    status: 'quality_check',
  })
  otherOrder = await Order.create({
    shgId: otherLeader.shgId,
    orderNumber: `OTHER-QUALITY-${randomBytes(6).toString('hex')}`,
    product: 'Private basket',
    quantity: 10,
    status: 'quality_check',
  })
})

after(async () => {
  await mongoose.disconnect()
  if (mongo) await mongo.stop()
})

beforeEach(async () => {
  await Promise.all([
    QualityInspection.deleteMany({}),
    QualityReworkProposal.deleteMany({}),
    WorkTask.deleteMany({}),
    Payment.deleteMany({}),
  ])
})

test('inspection proposals are tenant scoped, pending until approval, and idempotent by trace ID', async () => {
  const payload = inspectionBody()
  const beforeOrder = await Order.findById(order._id).lean()
  const created = await createInspection(leaderAgent, payload).expect(201)
  assert.equal(created.body.inspection.state, 'pending')
  assert.equal(created.body.inspection.status, 'pending_approval')
  assert.equal(created.body.inspection.inspectedQuantity, 5)
  assert.deepEqual(created.body.inspection.auditHistory.map((entry) => entry.action), ['created'])

  const retry = await createInspection(leaderAgent, payload).expect(200)
  assert.equal(retry.body.inspection.id, created.body.inspection.id)
  assert.equal(await QualityInspection.countDocuments({}), 1)
  await createInspection(leaderAgent, {
    ...payload,
    traceId: randomUUID(),
  }).expect(409)
  await createInspection(leaderAgent, {
    ...payload,
    acceptedQuantity: 3,
    rejectedQuantity: 2,
  }).expect(409)
  assert.deepEqual(await Order.findById(order._id).lean(), beforeOrder)
  assert.equal(await Payment.countDocuments({}), 0)
})

test('inspection validation requires balanced quantities and valid defect evidence', async () => {
  await createInspection(leaderAgent, inspectionBody({ inspectionReference: '' })).expect(400)
  await createInspection(leaderAgent, inspectionBody({ acceptedQuantity: 3 })).expect(400)
  await createInspection(leaderAgent, inspectionBody({ inspectedQuantity: 0, acceptedQuantity: 0, rejectedQuantity: 0, defects: [] })).expect(400)
  await createInspection(leaderAgent, inspectionBody({ defects: [{ category: 'stitching_defect', quantity: 2 }] })).expect(400)
  await createInspection(leaderAgent, inspectionBody({ defects: [{ category: 'invented', quantity: 1 }] })).expect(400)
  await createInspection(leaderAgent, inspectionBody({ rejectedQuantity: 0, acceptedQuantity: 5 })).expect(400)
  await createInspection(leaderAgent, inspectionBody({ rejectedQuantity: 0, acceptedQuantity: 5, defects: [] })).expect(201)
})

test('orders and work tasks cannot be inspected beyond their remaining quantities', async () => {
  const { created } = await approveInspection(leaderAgent, inspectionBody({
    inspectedQuantity: 7,
    acceptedQuantity: 7,
    rejectedQuantity: 0,
    defects: [],
  }))
  const second = inspectionBody({
    inspectedQuantity: 4,
    acceptedQuantity: 4,
    rejectedQuantity: 0,
    defects: [],
  })
  await createInspection(leaderAgent, second).expect(409)
  assert.equal((await Order.findById(order._id)).status, 'quality_check')
  assert.equal(created.body.inspection.state, 'pending')
})

test('inspection access denies member decisions and cross-SHG reads or order references', async () => {
  const created = await createInspection(leaderAgent).expect(201)
  const inspectionId = created.body.inspection.id
  await createInspection(leaderAgent, inspectionBody({ orderId: otherOrder._id.toString() })).expect(404)
  const otherTask = await WorkTask.create({
    shgId: otherLeader.shgId,
    orderId: otherOrder._id,
    assignedTo: member._id,
    assignedBy: otherLeader._id,
    title: 'Private task',
    quantity: 1,
  })
  await createInspection(leaderAgent, inspectionBody({ workTaskId: otherTask._id.toString() })).expect(404)
  await memberAgent.get(`/api/quality-inspections/${inspectionId}`).expect(403)
  await memberAgent
    .post(`/api/quality-inspections/${inspectionId}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(403)
  await otherLeaderAgent.get(`/api/quality-inspections/${inspectionId}`).expect(404)
  await otherLeaderAgent
    .post(`/api/quality-inspections/${inspectionId}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(404)
})

test('approval and rejection are explicit, audited, and leave order and payment data unchanged', async () => {
  const beforeOrder = await Order.findById(order._id).lean()
  const created = await createInspection(leaderAgent).expect(201)
  const inspectionId = created.body.inspection.id
  const approved = await leaderAgent
    .post(`/api/quality-inspections/${inspectionId}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(200)
  const retry = await leaderAgent
    .post(`/api/quality-inspections/${inspectionId}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(200)
  assert.equal(approved.body.inspection.state, 'approved')
  assert.equal(approved.body.inspection.status, 'rework_required')
  assert.equal(retry.body.inspection.id, inspectionId)
  assert.deepEqual(
    (await QualityInspection.findById(inspectionId).lean()).auditHistory.map((entry) => entry.action),
    ['created', 'approved'],
  )

  const cleanInspection = await createInspection(leaderAgent, inspectionBody({
    traceId: randomUUID(),
    inspectionReference: 'QC-CLEAN',
    inspectedQuantity: 5,
    acceptedQuantity: 5,
    rejectedQuantity: 0,
    defects: [],
  })).expect(201)
  const rejected = await leaderAgent
    .post(`/api/quality-inspections/${cleanInspection.body.inspection.id}/reject`)
    .set('Origin', origin)
    .send({ reason: 'Please verify the count.' })
    .expect(200)
  assert.equal(rejected.body.inspection.state, 'rejected')
  assert.equal(rejected.body.inspection.rejectionReason, 'Please verify the count.')
  assert.deepEqual(await Order.findById(order._id).lean(), beforeOrder)
  assert.equal(await Payment.countDocuments({}), 0)
})

test('rework cannot exceed rejected quantity and reinspection waits for completed corrective tasks', async () => {
  const { approved } = await approveInspection(leaderAgent)
  const inspectionId = approved.body.inspection.id
  const overallocated = reworkBody({
    assignments: [{ memberId: member._id.toString(), quantity: 2 }],
  })
  await leaderAgent
    .post(`/api/quality-inspections/${inspectionId}/rework-proposals`)
    .set('Origin', origin)
    .send(overallocated)
    .expect(409)

  const proposalRequest = reworkBody()
  const created = await leaderAgent
    .post(`/api/quality-inspections/${inspectionId}/rework-proposals`)
    .set('Origin', origin)
    .send(proposalRequest)
    .expect(201)
  const reworkId = created.body.proposal.id
  assert.equal(created.body.proposal.state, 'pending')
  assert.equal(await WorkTask.countDocuments({ qualityReworkProposalId: reworkId }), 0)

  const duplicate = reworkBody({
    traceId: randomUUID(),
    assignments: [{ memberId: member._id.toString(), quantity: 1 }],
  })
  await leaderAgent
    .post(`/api/quality-inspections/${inspectionId}/rework-proposals`)
    .set('Origin', origin)
    .send(duplicate)
    .expect(409)

  const inspectionBeforeRework = await QualityInspection.findById(inspectionId).lean()
  await createInspection(leaderAgent, inspectionBody({
    traceId: randomUUID(),
    previousInspectionId: inspectionId,
    inspectedQuantity: 1,
    acceptedQuantity: 1,
    rejectedQuantity: 0,
    defects: [],
  })).expect(409)

  const approvedRework = await leaderAgent
    .post(`/api/quality-inspections/rework-proposals/${reworkId}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(200)
  assert.equal(approvedRework.body.tasks.length, 1)
  const taskId = approvedRework.body.tasks[0].id
  await leaderAgent
    .post(`/api/quality-inspections/rework-proposals/${reworkId}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(200)
  assert.equal(await WorkTask.countDocuments({ qualityReworkProposalId: reworkId }), 1)

  await leaderAgent
    .post(`/api/quality-inspections/${inspectionId}/rework-proposals`)
    .set('Origin', origin)
    .send({ ...proposalRequest, traceId: randomUUID() })
    .expect(409)
  await createInspection(leaderAgent, inspectionBody({
    traceId: randomUUID(),
    previousInspectionId: inspectionId,
    inspectedQuantity: 1,
    acceptedQuantity: 1,
    rejectedQuantity: 0,
    defects: [],
  })).expect(409)

  await memberAgent
    .patch(`/api/work-tasks/${taskId}/progress`)
    .set('Origin', origin)
    .send({ progress: 100 })
    .expect(200)
  const completedTask = await WorkTask.findById(taskId).lean()
  assert.equal(completedTask.status, 'completed')

  const reinspectionBody = inspectionBody({
    traceId: randomUUID(),
    previousInspectionId: inspectionId,
    inspectionReference: 'QC-RECHECK-1',
    inspectedQuantity: 1,
    acceptedQuantity: 1,
    rejectedQuantity: 0,
    defects: [],
  })
  const reinspection = await createInspection(leaderAgent, reinspectionBody).expect(201)
  assert.equal(reinspection.body.inspection.previousInspectionId, inspectionId)
  const history = await leaderAgent.get(`/api/quality-inspections?orderId=${order._id}`).expect(200)
  const original = history.body.inspections.find((item) => item.id === inspectionId)
  assert.equal(original.status, 'reinspection_required')
  const originalAfterRework = await QualityInspection.findById(inspectionId).lean()
  assert.deepEqual(originalAfterRework.auditHistory, inspectionBeforeRework.auditHistory)
  assert.equal(originalAfterRework.rejectedQuantity, inspectionBeforeRework.rejectedQuantity)
  assert.equal(history.body.inspections.length, 2)
  assert.equal((await Order.findById(order._id)).status, 'quality_check')
  assert.equal(await Payment.countDocuments({}), 0)
})

test('members see only their own corrective work tasks', async () => {
  const { approved } = await approveInspection(leaderAgent)
  const inspectionId = approved.body.inspection.id
  const requestBody = reworkBody()
  const proposal = await leaderAgent
    .post(`/api/quality-inspections/${inspectionId}/rework-proposals`)
    .set('Origin', origin)
    .send(requestBody)
    .expect(201)
  await leaderAgent
    .post(`/api/quality-inspections/rework-proposals/${proposal.body.proposal.id}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(200)
  const ownTasks = await memberAgent.get('/api/work-tasks').expect(200)
  assert.equal(ownTasks.body.tasks.length, 1)
  assert.equal(ownTasks.body.tasks[0].qualityReworkProposalId, proposal.body.proposal.id)
  await otherLeaderAgent.get(`/api/quality-inspections/${inspectionId}`).expect(404)
})
