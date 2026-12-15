import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'

process.env.NODE_ENV = 'test'
process.env.JWT_SECRET = randomBytes(48).toString('hex')
process.env.FRONTEND_ORIGIN = 'http://localhost:5173'
process.env.COOKIE_NAME = 'shg_order_proposal_test_session'

const [
  { MongoMemoryServer },
  mongooseModule,
  supertestModule,
  appModule,
  userModule,
  orderModule,
  proposalModule,
] = await Promise.all([
  import('mongodb-memory-server'),
  import('mongoose'),
  import('supertest'),
  import('../src/app.js'),
  import('../src/models/User.js'),
  import('../src/models/Order.js'),
  import('../src/models/OrderProposal.js'),
])

const mongoose = mongooseModule.default
const request = supertestModule.default
const { createApp } = appModule
const User = userModule.default
const Order = orderModule.default
const OrderProposal = proposalModule.default

const origin = process.env.FRONTEND_ORIGIN
const password = `ProposalTest${randomBytes(32).toString('hex')}Aa1`
const leaderEmail = 'proposal-leader@example.test'
const otherLeaderEmail = 'proposal-other-leader@example.test'
const memberEmail = 'proposal-member@example.test'

let mongo
let app
let leaderAgent
let otherLeaderAgent
let memberAgent
let leader
let otherLeader

function proposalInput(overrides = {}) {
  return {
    traceId: randomUUID(),
    orderNumber: `PROPOSAL-${randomBytes(8).toString('hex')}`,
    product: 'Handwoven storage basket',
    quantity: 12,
    deadline: '2027-05-15',
    ...overrides,
  }
}

async function registerLeader(agent, name, email, groupName) {
  await agent
    .post('/api/auth/register/leader')
    .set('Origin', origin)
    .send({
      name,
      email,
      phone: '',
      password,
      shg: { name: groupName, location: 'Proposal Test District' },
    })
    .expect(201)
  return User.findOne({ email })
}

async function createProposal(agent, payload = proposalInput()) {
  const response = await agent
    .post('/api/order-proposals')
    .set('Origin', origin)
    .send(payload)
  return { response, payload }
}

before(async () => {
  mongo = await MongoMemoryServer.create()
  await mongoose.connect(mongo.getUri())
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()))
  app = createApp()
  leaderAgent = request.agent(app)
  otherLeaderAgent = request.agent(app)
  memberAgent = request.agent(app)
  leader = await registerLeader(leaderAgent, 'Proposal Test Leader', leaderEmail, 'Proposal Test SHG')
  otherLeader = await registerLeader(
    otherLeaderAgent,
    'Other Proposal Leader',
    otherLeaderEmail,
    'Other Proposal SHG',
  )

  const invitation = await leaderAgent
    .post('/api/shgs/invite-codes')
    .set('Origin', origin)
    .send({})
    .expect(201)
  await memberAgent
    .post('/api/auth/register/member')
    .set('Origin', origin)
    .send({
      name: 'Proposal Test Member',
      email: memberEmail,
      phone: '',
      password,
      inviteCode: invitation.body.inviteCode.code,
    })
    .expect(201)
})

beforeEach(async () => {
  await Promise.all([Order.deleteMany({}), OrderProposal.deleteMany({})])
})

after(async () => {
  await mongoose.disconnect()
  if (mongo) await mongo.stop()
})

test('proposal creation is durable, tenant-scoped and does not create an order', async () => {
  const { response, payload } = await createProposal(leaderAgent)
  assert.equal(response.status, 201)

  assert.equal(response.body.proposal.state, 'pending')
  assert.equal(response.body.proposal.traceId, payload.traceId)
  assert.equal(response.body.proposal.order.orderNumber, payload.orderNumber)
  assert.equal(
    response.body.proposal.generatedOrderId,
    (await OrderProposal.findById(response.body.proposal.id).lean()).generatedOrderId.toString(),
  )
  assert.equal(await Order.countDocuments({}), 0)

  const stored = await OrderProposal.findById(response.body.proposal.id).lean()
  assert.equal(stored.shgId.toString(), leader.shgId.toString())
  assert.equal(stored.leaderId.toString(), leader._id.toString())

  const read = await leaderAgent
    .get(`/api/order-proposals/${stored._id}`)
    .expect(200)
  assert.equal(read.body.proposal.state, 'pending')
})

test('missing order numbers get unique backend IDs reused only after explicit approval', async () => {
  const firstPayload = proposalInput()
  const secondPayload = proposalInput()
  delete firstPayload.orderNumber
  delete secondPayload.orderNumber

  const first = await createProposal(leaderAgent, firstPayload)
  const second = await createProposal(leaderAgent, secondPayload)
  assert.equal(first.response.status, 201)
  assert.equal(second.response.status, 201)

  const firstGeneratedId = first.response.body.proposal.generatedOrderId
  const secondGeneratedId = second.response.body.proposal.generatedOrderId
  assert.match(firstGeneratedId, /^[0-9a-f]{24}$/)
  assert.match(secondGeneratedId, /^[0-9a-f]{24}$/)
  assert.notEqual(firstGeneratedId, secondGeneratedId)
  assert.equal(first.response.body.proposal.order.orderNumber, firstGeneratedId)
  assert.equal(second.response.body.proposal.order.orderNumber, secondGeneratedId)
  assert.equal(await Order.countDocuments({}), 0)

  const retry = await createProposal(leaderAgent, firstPayload)
  assert.equal(retry.response.status, 200)
  assert.equal(retry.response.body.proposal.generatedOrderId, firstGeneratedId)

  const approved = await leaderAgent
    .post(`/api/order-proposals/${first.response.body.proposal.id}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(201)
  assert.equal(approved.body.order.id, firstGeneratedId)
  assert.equal(await Order.countDocuments({}), 1)
})

test('proposal creation validates fields and rejects tenant or approval claims', async () => {
  for (const extra of [
    { shgId: otherLeader.shgId.toString() },
    { state: 'consumed' },
    { approved: true },
    { unexpected: 'value' },
  ]) {
    const response = await leaderAgent
      .post('/api/order-proposals')
      .set('Origin', origin)
      .send({ ...proposalInput(), ...extra })
      .expect(400)
    assert.equal(response.body.error.code, 'VALIDATION_ERROR')
  }

  await leaderAgent
    .post('/api/order-proposals')
    .set('Origin', origin)
    .send(proposalInput({ quantity: 0 }))
    .expect(400)
})

test('proposal trace ID is idempotent and cannot be reused with altered order data', async () => {
  const payload = proposalInput()
  const created = await createProposal(leaderAgent, payload)
  assert.equal(created.response.status, 201)

  const retry = await createProposal(leaderAgent, payload)
  assert.equal(retry.response.status, 200)
  assert.equal(retry.response.body.proposal.id, created.response.body.proposal.id)
  assert.equal(await OrderProposal.countDocuments({}), 1)

  const altered = await createProposal(
    leaderAgent,
    { ...payload, quantity: payload.quantity + 1 },
  )
  assert.equal(altered.response.status, 409)
  assert.equal(altered.response.body.error.code, 'PROPOSAL_TRACE_CONFLICT')
})

test('approval explicitly creates one received order and persists approval actor and audit', async () => {
  const { response: created } = await createProposal(leaderAgent)
  assert.equal(created.status, 201)
  const proposalId = created.body.proposal.id

  const approved = await leaderAgent
    .post(`/api/order-proposals/${proposalId}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(201)

  assert.equal(approved.body.proposal.state, 'consumed')
  assert.equal(approved.body.order.status, 'received')
  assert.equal(approved.body.order.auditHistory[0].action, 'created')
  assert.equal(approved.body.order.auditHistory[0].actorId, leader._id.toString())
  assert.equal(await Order.countDocuments({}), 1)

  const storedProposal = await OrderProposal.findById(proposalId).lean()
  assert.equal(storedProposal.state, 'consumed')
  assert.equal(storedProposal.approvedBy.toString(), leader._id.toString())
  assert.ok(storedProposal.approvedAt instanceof Date)
  assert.equal(storedProposal.orderId.toString(), approved.body.order.id)

  const storedOrder = await Order.findById(approved.body.order.id).lean()
  assert.equal(storedOrder.sourceProposalId.toString(), proposalId)
  assert.equal(storedOrder.shgId.toString(), leader.shgId.toString())
})

test('reused and altered approval requests cannot create or change an order', async () => {
  const { response: created } = await createProposal(leaderAgent)
  const proposalId = created.body.proposal.id

  await leaderAgent
    .post(`/api/order-proposals/${proposalId}/approve`)
    .set('Origin', origin)
    .send({ orderNumber: 'ALTERED' })
    .expect(400)

  await leaderAgent
    .post(`/api/order-proposals/${proposalId}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(201)
  const secondApproval = await leaderAgent
    .post(`/api/order-proposals/${proposalId}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(409)

  assert.equal(secondApproval.body.error.code, 'PROPOSAL_ALREADY_CONSUMED')
  assert.equal(await Order.countDocuments({}), 1)
  await leaderAgent
    .patch(`/api/order-proposals/${proposalId}`)
    .set('Origin', origin)
    .send({ state: 'pending' })
    .expect(404)
})

test('cross-leader proposal reads and approvals are hidden', async () => {
  const { response: created } = await createProposal(leaderAgent)
  const proposalId = created.body.proposal.id

  await otherLeaderAgent.get(`/api/order-proposals/${proposalId}`).expect(404)
  await otherLeaderAgent
    .post(`/api/order-proposals/${proposalId}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(404)
  assert.equal(await Order.countDocuments({}), 0)
})

test('expired proposals cannot be approved and remain expired', async () => {
  const { response: created } = await createProposal(leaderAgent)
  const proposalId = created.body.proposal.id
  await OrderProposal.updateOne(
    { _id: proposalId },
    { $set: { expiresAt: new Date(Date.now() - 1_000) } },
  )

  await leaderAgent
    .post(`/api/order-proposals/${proposalId}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(410)
  const read = await leaderAgent.get(`/api/order-proposals/${proposalId}`).expect(200)
  assert.equal(read.body.proposal.state, 'expired')
  assert.equal(await Order.countDocuments({}), 0)
})

test('proposal approval cannot bypass an existing SHG order-number conflict', async () => {
  const payload = proposalInput()
  await leaderAgent
    .post('/api/orders')
    .set('Origin', origin)
    .send({
      orderNumber: payload.orderNumber,
      product: 'Existing product',
      quantity: 1,
    })
    .expect(201)
  const { response: created } = await createProposal(leaderAgent, payload)

  const approval = await leaderAgent
    .post(`/api/order-proposals/${created.body.proposal.id}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(409)

  assert.equal(approval.body.error.code, 'ORDER_NUMBER_CONFLICT')
  const storedProposal = await OrderProposal.findById(created.body.proposal.id).lean()
  assert.equal(storedProposal.state, 'failed')
  assert.equal(await Order.countDocuments({}), 1)
})

test('concurrent approvals and application restart cannot duplicate a consumed order', async () => {
  const { response: created } = await createProposal(leaderAgent)
  const proposalId = created.body.proposal.id
  const approve = () => leaderAgent
    .post(`/api/order-proposals/${proposalId}/approve`)
    .set('Origin', origin)
    .send({})
  const responses = await Promise.all([approve(), approve()])
  assert.ok(responses.some((response) => response.status === 200 || response.status === 201))
  assert.ok(responses.every((response) => [200, 201, 409].includes(response.status)))
  assert.equal(await Order.countDocuments({}), 1)

  const restartedApp = request.agent(createApp())
  await restartedApp
    .get(`/api/order-proposals/${proposalId}`)
    .expect(401)

  const persistedRead = await leaderAgent
    .get(`/api/order-proposals/${proposalId}`)
    .expect(200)
  assert.equal(persistedRead.body.proposal.state, 'consumed')

  const retry = await leaderAgent
    .post(`/api/order-proposals/${proposalId}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(409)
  assert.equal(retry.body.error.code, 'PROPOSAL_ALREADY_CONSUMED')
  assert.equal(await Order.countDocuments({}), 1)
})

test('proposal endpoints reject unauthenticated and member-role requests', async () => {
  const payload = proposalInput()
  await request(app)
    .post('/api/order-proposals')
    .set('Origin', origin)
    .send(payload)
    .expect(401)

  await memberAgent
    .post('/api/order-proposals')
    .set('Origin', origin)
    .send(payload)
    .expect(403)

  await leaderAgent.get('/api/order-proposals/not-an-object-id').expect(400)
})
