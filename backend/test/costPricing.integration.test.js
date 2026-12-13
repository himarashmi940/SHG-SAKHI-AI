import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'

process.env.NODE_ENV = 'test'
process.env.JWT_SECRET = randomBytes(48).toString('hex')
process.env.FRONTEND_ORIGIN = 'http://localhost:5173'
process.env.COOKIE_NAME = 'shg_costing_test_session'

const [
  { MongoMemoryServer },
  mongooseModule,
  supertestModule,
  appModule,
  userModule,
  orderModule,
  paymentModule,
  proposalModule,
  calculatorModule,
] = await Promise.all([
  import('mongodb-memory-server'),
  import('mongoose'),
  import('supertest'),
  import('../src/app.js'),
  import('../src/models/User.js'),
  import('../src/models/Order.js'),
  import('../src/models/Payment.js'),
  import('../src/models/CostPricingProposal.js'),
  import('../src/utils/costPricing.js'),
])

const mongoose = mongooseModule.default
const request = supertestModule.default
const { createApp } = appModule
const User = userModule.default
const Order = orderModule.default
const Payment = paymentModule.default
const CostPricingProposal = proposalModule.default
const { calculateCosting } = calculatorModule
const origin = process.env.FRONTEND_ORIGIN
const password = `CostTest${randomBytes(32).toString('hex')}Aa1`

let mongo
let app
let leaderAgent
let otherLeaderAgent
let memberAgent
let leader
let otherLeader
let member
let order
let secondOrder
let otherOrder

async function registerLeader(agent, name, email, groupName) {
  await agent.post('/api/auth/register/leader').set('Origin', origin).send({
    name,
    email,
    phone: '',
    password,
    shg: { name: groupName, location: 'Cost Test District' },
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

function costingInput(overrides = {}) {
  const input = {
    quantity: 3,
    currency: 'INR',
    materials: [{ item: 'Wool', unit: 'kg', quantity: '1.5', unitCostMinor: 100 }],
    labour: [{ description: 'Weaving', hours: '2', hourlyRateMinor: 50 }],
    overheads: [{ description: 'Packaging', costMinor: 25 }],
    desiredProfitMarginPercent: '20',
    ...overrides,
  }
  return { ...input, calculations: calculateCosting(input).calculations }
}

function proposalBody(overrides = {}) {
  const costing = costingInput(overrides)
  return {
    traceId: randomUUID(),
    orderId: order._id.toString(),
    ...costing,
  }
}

function createProposal(agent, payload = proposalBody()) {
  return agent.post('/api/cost-pricing-proposals').set('Origin', origin).send(payload)
}

before(async () => {
  mongo = await MongoMemoryServer.create()
  await mongoose.connect(mongo.getUri())
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()))
  app = createApp()
  leaderAgent = request.agent(app)
  otherLeaderAgent = request.agent(app)
  memberAgent = request.agent(app)

  leader = await registerLeader(leaderAgent, 'Cost Leader', 'cost-leader@example.test', 'Cost SHG')
  otherLeader = await registerLeader(otherLeaderAgent, 'Other Cost Leader', 'other-cost-leader@example.test', 'Other Cost SHG')
  member = await registerMember(memberAgent, leaderAgent, 'Cost Member', 'cost-member@example.test')

  order = await Order.create({
    shgId: leader.shgId,
    orderNumber: `COST-${randomBytes(6).toString('hex')}`,
    product: 'Woven basket',
    quantity: 3,
    status: 'accepted',
  })
  secondOrder = await Order.create({
    shgId: leader.shgId,
    orderNumber: `COST-${randomBytes(6).toString('hex')}`,
    product: 'Woven scarf',
    quantity: 3,
    status: 'accepted',
  })
  otherOrder = await Order.create({
    shgId: otherLeader.shgId,
    orderNumber: `OTHER-COST-${randomBytes(6).toString('hex')}`,
    product: 'Private woven basket',
    quantity: 3,
    status: 'accepted',
  })
})

after(async () => {
  await mongoose.disconnect()
  if (mongo) await mongo.stop()
})

beforeEach(async () => {
  await CostPricingProposal.deleteMany({})
})

test('proposal creation is tenant scoped, idempotent and changes neither orders nor payments', async () => {
  const payload = proposalBody()
  const beforeOrder = await Order.findById(order._id).lean()
  const created = await createProposal(leaderAgent, payload).expect(201)

  assert.equal(created.body.proposal.state, 'pending')
  assert.equal(created.body.proposal.quantity, order.quantity)
  assert.equal(created.body.proposal.calculations.totalProductionCostMinor, 275)
  assert.equal(created.body.proposal.calculations.suggestedSellingPricePerUnitMinor, 110)
  assert.deepEqual(created.body.proposal.auditHistory.map((entry) => entry.action), ['created'])

  const retry = await createProposal(leaderAgent, payload).expect(200)
  assert.equal(retry.body.proposal.id, created.body.proposal.id)
  assert.equal(await CostPricingProposal.countDocuments({}), 1)
  assert.deepEqual(await Order.findById(order._id).lean(), beforeOrder)
  assert.equal(await Payment.countDocuments({}), 0)

  const read = await leaderAgent.get(`/api/cost-pricing-proposals/${created.body.proposal.id}`).expect(200)
  assert.equal(read.body.proposal.id, created.body.proposal.id)
})

test('proposal history preserves separate records and filters by order within the authenticated SHG', async () => {
  const first = await createProposal(leaderAgent).expect(201)
  const secondForSameOrder = await createProposal(leaderAgent).expect(201)
  const proposalForAnotherOrder = await createProposal(
    leaderAgent,
    proposalBody({ orderId: secondOrder._id.toString() }),
  ).expect(201)
  await createProposal(
    otherLeaderAgent,
    proposalBody({ orderId: otherOrder._id.toString() }),
  ).expect(201)

  assert.notEqual(first.body.proposal.id, secondForSameOrder.body.proposal.id)
  assert.notEqual(first.body.proposal.id, proposalForAnotherOrder.body.proposal.id)
  assert.equal(await CostPricingProposal.countDocuments({}), 4)

  const refreshedHistory = await leaderAgent.get('/api/cost-pricing-proposals').expect(200)
  assert.equal(refreshedHistory.body.pagination.page, 1)
  assert.equal(refreshedHistory.body.pagination.hasMore, false)
  assert.equal(refreshedHistory.body.proposals[0].materials, undefined)
  assert.deepEqual(
    refreshedHistory.body.proposals.map((proposal) => proposal.id).sort(),
    [first.body.proposal.id, secondForSameOrder.body.proposal.id, proposalForAnotherOrder.body.proposal.id].sort(),
  )

  const sameOrderHistory = await leaderAgent
    .get(`/api/cost-pricing-proposals?orderId=${order._id.toString()}`)
    .expect(200)
  assert.deepEqual(
    sameOrderHistory.body.proposals.map((proposal) => proposal.id).sort(),
    [first.body.proposal.id, secondForSameOrder.body.proposal.id].sort(),
  )

  const otherOrderHistory = await leaderAgent
    .get(`/api/cost-pricing-proposals?orderId=${secondOrder._id.toString()}`)
    .expect(200)
  assert.deepEqual(otherOrderHistory.body.proposals.map((proposal) => proposal.id), [
    proposalForAnotherOrder.body.proposal.id,
  ])
  const firstPage = await leaderAgent.get('/api/cost-pricing-proposals?limit=2').expect(200)
  const secondPage = await leaderAgent.get('/api/cost-pricing-proposals?page=2&limit=2').expect(200)
  assert.equal(firstPage.body.proposals.length, 2)
  assert.equal(firstPage.body.pagination.hasMore, true)
  assert.equal(secondPage.body.proposals.length, 1)
  assert.equal(secondPage.body.pagination.hasMore, false)
  assert.equal(new Set([
    ...firstPage.body.proposals.map((proposal) => proposal.id),
    ...secondPage.body.proposals.map((proposal) => proposal.id),
  ]).size, 3)
  await leaderAgent.get('/api/cost-pricing-proposals?orderId=not-an-object-id').expect(400)
  await leaderAgent.get('/api/cost-pricing-proposals?page=0').expect(400)
  await leaderAgent.get('/api/cost-pricing-proposals?limit=101').expect(400)
})

test('approval is explicit, audited and idempotent without changing order or payment records', async () => {
  const created = await createProposal(leaderAgent).expect(201)
  const proposalId = created.body.proposal.id
  const beforeOrder = await Order.findById(order._id).lean()

  const [first, retry] = await Promise.all([
    leaderAgent.post(`/api/cost-pricing-proposals/${proposalId}/approve`).set('Origin', origin).send({}),
    leaderAgent.post(`/api/cost-pricing-proposals/${proposalId}/approve`).set('Origin', origin).send({}),
  ])
  assert.equal(first.status, 200)
  assert.equal(retry.status, 200)
  assert.equal(first.body.proposal.state, 'approved')
  assert.equal(retry.body.proposal.state, 'approved')

  const stored = await CostPricingProposal.findById(proposalId).lean()
  assert.deepEqual(stored.auditHistory.map((entry) => entry.action), ['created', 'approved'])
  assert.deepEqual(await Order.findById(order._id).lean(), beforeOrder)
  assert.equal(await Payment.countDocuments({}), 0)
})

test('rejection is recorded once and does not change order or payment data', async () => {
  const created = await createProposal(leaderAgent).expect(201)
  const proposalId = created.body.proposal.id
  const payload = { reason: 'Costs need another review.' }

  const first = await leaderAgent
    .post(`/api/cost-pricing-proposals/${proposalId}/reject`)
    .set('Origin', origin)
    .send(payload)
    .expect(200)
  const retry = await leaderAgent
    .post(`/api/cost-pricing-proposals/${proposalId}/reject`)
    .set('Origin', origin)
    .send(payload)
    .expect(200)

  assert.equal(first.body.proposal.state, 'rejected')
  assert.equal(retry.body.proposal.rejectionReason, payload.reason)
  const stored = await CostPricingProposal.findById(proposalId).lean()
  assert.deepEqual(stored.auditHistory.map((entry) => entry.action), ['created', 'rejected'])
  assert.equal(await Payment.countDocuments({}), 0)
})

test('members and other SHG leaders cannot retrieve or decide a proposal', async () => {
  const created = await createProposal(leaderAgent).expect(201)
  const proposalId = created.body.proposal.id

  await memberAgent.get(`/api/cost-pricing-proposals/${proposalId}`).expect(403)
  await memberAgent
    .post(`/api/cost-pricing-proposals/${proposalId}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(403)
  await otherLeaderAgent.get(`/api/cost-pricing-proposals/${proposalId}`).expect(404)
  await otherLeaderAgent
    .post(`/api/cost-pricing-proposals/${proposalId}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(404)
  await otherLeaderAgent
    .post(`/api/cost-pricing-proposals/${proposalId}/reject`)
    .set('Origin', origin)
    .send({})
    .expect(404)
})

test('creation rejects cross-SHG orders, altered traces, and calculations not matching inputs', async () => {
  await createProposal(leaderAgent, proposalBody({ orderId: otherOrder._id.toString() })).expect(404)

  const payload = proposalBody()
  await createProposal(leaderAgent, payload).expect(201)
  const changedMaterials = [{ ...payload.materials[0], unitCostMinor: 101 }]
  const recalculated = calculateCosting({
    quantity: payload.quantity,
    currency: payload.currency,
    materials: changedMaterials,
    labour: payload.labour,
    overheads: payload.overheads,
    desiredProfitMarginPercent: payload.desiredProfitMarginPercent,
  })
  await createProposal(leaderAgent, {
    ...payload,
    materials: changedMaterials,
    calculations: recalculated.calculations,
  }).expect(409)

  const tampered = proposalBody()
  tampered.calculations.totalProductionCostMinor += 1
  await createProposal(leaderAgent, tampered).expect(400)

  const zeroQuantity = proposalBody()
  zeroQuantity.quantity = 0
  await createProposal(leaderAgent, zeroQuantity).expect(400)

  const nonFiniteMaterial = proposalBody()
  nonFiniteMaterial.materials = [{ item: 'Wool', unit: 'kg', quantity: 'Infinity', unitCostMinor: 100 }]
  await createProposal(leaderAgent, nonFiniteMaterial).expect(400)
})

test('expired proposals cannot be approved and remain explicitly expired', async () => {
  const created = await createProposal(leaderAgent).expect(201)
  const proposalId = created.body.proposal.id
  await CostPricingProposal.updateOne({ _id: proposalId }, { $set: { expiresAt: new Date(Date.now() - 1000) } })

  await leaderAgent
    .post(`/api/cost-pricing-proposals/${proposalId}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(410)
  const read = await leaderAgent.get(`/api/cost-pricing-proposals/${proposalId}`).expect(200)
  assert.equal(read.body.proposal.state, 'expired')
})
