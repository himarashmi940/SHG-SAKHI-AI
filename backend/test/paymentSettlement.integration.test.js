import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'

process.env.NODE_ENV = 'test'
process.env.JWT_SECRET = randomBytes(48).toString('hex')
process.env.FRONTEND_ORIGIN = 'http://localhost:5173'
process.env.COOKIE_NAME = 'shg_payment_test_session'

const [
  { MongoMemoryServer },
  mongooseModule,
  supertestModule,
  appModule,
  userModule,
  orderModule,
  taskModule,
  inspectionModule,
  receivableModule,
  settlementModule,
  claimModule,
  paymentModule,
] = await Promise.all([
  import('mongodb-memory-server'),
  import('mongoose'),
  import('supertest'),
  import('../src/app.js'),
  import('../src/models/User.js'),
  import('../src/models/Order.js'),
  import('../src/models/WorkTask.js'),
  import('../src/models/QualityInspection.js'),
  import('../src/models/CustomerReceivable.js'),
  import('../src/models/MemberSettlementProposal.js'),
  import('../src/models/SettlementTaskClaim.js'),
  import('../src/models/Payment.js'),
])

const mongoose = mongooseModule.default
const request = supertestModule.default
const { createApp } = appModule
const User = userModule.default
const Order = orderModule.default
const WorkTask = taskModule.default
const QualityInspection = inspectionModule.default
const CustomerReceivable = receivableModule.default
const MemberSettlementProposal = settlementModule.default
const SettlementTaskClaim = claimModule.default
const Payment = paymentModule.default
const origin = process.env.FRONTEND_ORIGIN
const password = `PaymentTest${randomBytes(32).toString('hex')}Aa1`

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
    shg: { name: groupName, location: 'Payment Test District' },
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

function createReceivable(agent, overrides = {}) {
  return agent.post('/api/customer-receivables').set('Origin', origin).send({
    traceId: randomUUID(),
    orderId: order._id.toString(),
    invoiceReference: `INV-${randomBytes(4).toString('hex')}`,
    amountDueMinor: 10000,
    currency: 'INR',
    ...overrides,
  })
}

function createTask(overrides = {}) {
  return WorkTask.create({
    shgId: leader.shgId,
    orderId: order._id,
    assignedTo: member._id,
    assignedBy: leader._id,
    title: 'Assemble product',
    quantity: 5,
    status: 'completed',
    progress: 100,
    ...overrides,
  })
}

async function approveTaskInspection(task, { acceptedQuantity = task.quantity, rejectedQuantity = 0 } = {}) {
  const created = await leaderAgent.post('/api/quality-inspections').set('Origin', origin).send({
    traceId: randomUUID(),
    orderId: task.orderId.toString(),
    workTaskId: task._id.toString(),
    inspectionReference: `QC-${randomBytes(4).toString('hex')}`,
    inspectedQuantity: acceptedQuantity + rejectedQuantity,
    acceptedQuantity,
    rejectedQuantity,
    defects: rejectedQuantity ? [{ category: 'stitching_defect', quantity: rejectedQuantity }] : [],
    notes: 'Recorded inspection evidence.',
  }).expect(201)
  const approved = await leaderAgent.post(`/api/quality-inspections/${created.body.inspection.id}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(200)
  return approved.body.inspection
}

function settlementBody(task, overrides = {}) {
  return {
    traceId: randomUUID(),
    memberId: member._id.toString(),
    proposedAmountMinor: 12500,
    currency: 'INR',
    basisDescription: 'Leader-entered amount based on the agreed workshop rate record.',
    completedTaskIds: [task._id.toString()],
    reworkTaskIds: [],
    ...overrides,
  }
}

function createSettlement(agent, payload) {
  return agent.post('/api/member-settlements').set('Origin', origin).send(payload)
}

before(async () => {
  mongo = await MongoMemoryServer.create()
  await mongoose.connect(mongo.getUri())
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()))
  app = createApp()
  leaderAgent = request.agent(app)
  otherLeaderAgent = request.agent(app)
  memberAgent = request.agent(app)
  leader = await registerLeader(leaderAgent, 'Payment Leader', 'payment-leader@example.test', 'Payment SHG')
  otherLeader = await registerLeader(otherLeaderAgent, 'Other Payment Leader', 'other-payment-leader@example.test', 'Other Payment SHG')
  member = await registerMember(memberAgent, leaderAgent, 'Payment Member', 'payment-member@example.test')
  order = await Order.create({
    shgId: leader.shgId,
    orderNumber: `PAY-${randomBytes(5).toString('hex')}`,
    product: 'Woven basket',
    quantity: 20,
    status: 'quality_check',
  })
  otherOrder = await Order.create({
    shgId: otherLeader.shgId,
    orderNumber: `OTHER-PAY-${randomBytes(5).toString('hex')}`,
    product: 'Private basket',
    quantity: 20,
    status: 'accepted',
  })
})

after(async () => {
  await mongoose.disconnect()
  if (mongo) await mongo.stop()
})

beforeEach(async () => {
  await Promise.all([
    CustomerReceivable.deleteMany({}),
    MemberSettlementProposal.deleteMany({}),
    SettlementTaskClaim.deleteMany({}),
    WorkTask.deleteMany({}),
    QualityInspection.deleteMany({}),
    Payment.deleteMany({}),
  ])
})

test('customer invoices are idempotent and partial receipts settle only the outstanding balance', async () => {
  const payload = {
    traceId: randomUUID(),
    orderId: order._id.toString(),
    invoiceReference: 'INV-CUSTOMER-1',
    amountDueMinor: 10000,
    currency: 'INR',
  }
  const invoice = await createReceivable(leaderAgent, payload).expect(201)
  assert.equal(invoice.body.receivable.state, 'pending')
  assert.equal(invoice.body.receivable.amountReceivedMinor, 0)
  assert.equal(invoice.body.receivable.outstandingMinor, 10000)
  assert.deepEqual(invoice.body.receivable.auditHistory.map((entry) => entry.action), ['created'])

  const retry = await createReceivable(leaderAgent, payload).expect(200)
  assert.equal(retry.body.receivable.id, invoice.body.receivable.id)
  await createReceivable(leaderAgent, { ...payload, amountDueMinor: 10100 }).expect(409)
  const secondAcceptedOrder = await Order.create({
    shgId: leader.shgId,
    orderNumber: `SECOND-${randomBytes(4).toString('hex')}`,
    product: 'Second accepted product',
    quantity: 3,
    status: 'accepted',
  })
  await createReceivable(leaderAgent, {
    ...payload,
    traceId: randomUUID(),
    orderId: secondAcceptedOrder._id.toString(),
  }).expect(409)

  const firstReceipt = {
    traceId: randomUUID(),
    amountMinor: 3000,
    currency: 'INR',
    paidAt: '2026-12-01',
    paymentMethod: 'upi',
    transactionReference: 'UPI-REF-001',
  }
  const partiallyPaid = await leaderAgent.post(`/api/customer-receivables/${invoice.body.receivable.id}/receipts`)
    .set('Origin', origin)
    .send(firstReceipt)
    .expect(201)
  assert.equal(partiallyPaid.body.receivable.state, 'partially_paid')
  assert.equal(partiallyPaid.body.receivable.amountReceivedMinor, 3000)
  assert.equal(partiallyPaid.body.receivable.outstandingMinor, 7000)
  const receiptRetry = await leaderAgent.post(`/api/customer-receivables/${invoice.body.receivable.id}/receipts`)
    .set('Origin', origin)
    .send(firstReceipt)
    .expect(200)
  assert.equal(receiptRetry.body.receivable.receipts.length, 1)

  await leaderAgent.post(`/api/customer-receivables/${invoice.body.receivable.id}/receipts`)
    .set('Origin', origin)
    .send({ ...firstReceipt, traceId: randomUUID(), amountMinor: 7001, transactionReference: 'UPI-REF-002' })
    .expect(409)

  const paid = await leaderAgent.post(`/api/customer-receivables/${invoice.body.receivable.id}/receipts`)
    .set('Origin', origin)
    .send({ ...firstReceipt, traceId: randomUUID(), amountMinor: 7000, transactionReference: 'UPI-REF-003' })
    .expect(201)
  assert.equal(paid.body.receivable.state, 'paid')
  assert.equal(paid.body.receivable.outstandingMinor, 0)
  assert.equal(paid.body.receivable.receipts.length, 2)
  assert.equal(paid.body.receivable.auditHistory.filter((entry) => entry.action === 'receipt_recorded').length, 2)
  assert.equal(await Payment.countDocuments({}), 0)
})

test('customer receivables reject unaccepted orders, invalid amounts, cross-SHG access and member writes', async () => {
  const receivedOrder = await Order.create({
    shgId: leader.shgId,
    orderNumber: `RECEIVED-${randomBytes(4).toString('hex')}`,
    product: 'Unaccepted order',
    quantity: 2,
    status: 'received',
  })
  await createReceivable(leaderAgent, { orderId: receivedOrder._id.toString() }).expect(409)
  await createReceivable(leaderAgent, { orderId: otherOrder._id.toString() }).expect(404)
  await createReceivable(leaderAgent, { amountDueMinor: 0 }).expect(400)
  await createReceivable(leaderAgent, { currency: 'USD' }).expect(400)
  await createReceivable(memberAgent).expect(403)

  const created = await createReceivable(leaderAgent).expect(201)
  await otherLeaderAgent.get(`/api/customer-receivables/${created.body.receivable.id}`).expect(404)
  await memberAgent.get('/api/customer-receivables').expect(403)
})

test('voiding an unpaid invoice is audited and never erases it', async () => {
  const created = await createReceivable(leaderAgent).expect(201)
  const voidRequest = {
    traceId: randomUUID(),
    reason: 'Correcting a mis-entered invoice reference.',
  }
  const voided = await leaderAgent.post(`/api/customer-receivables/${created.body.receivable.id}/void`)
    .set('Origin', origin)
    .send(voidRequest)
    .expect(200)
  assert.equal(voided.body.receivable.state, 'voided')
  assert.equal(voided.body.receivable.auditHistory.at(-1).action, 'voided')
  assert.equal(await CustomerReceivable.countDocuments({}), 1)
  await leaderAgent.post(`/api/customer-receivables/${created.body.receivable.id}/receipts`)
    .set('Origin', origin)
    .send({
      traceId: randomUUID(),
      amountMinor: 100,
      currency: 'INR',
      paidAt: '2026-12-01',
      paymentMethod: 'cash',
    })
    .expect(409)
})

test('settlement amounts are leader-entered, evidence-gated, explicitly approved and idempotently paid', async () => {
  const task = await createTask()
  await approveTaskInspection(task)
  const payload = settlementBody(task)
  const created = await createSettlement(leaderAgent, payload).expect(201)
  const proposal = created.body.proposal
  assert.equal(proposal.state, 'pending')
  assert.equal(proposal.proposedAmountMinor, 12500)
  assert.equal(proposal.approvedAmountMinor, null)
  assert.equal(proposal.settledAmountMinor, 0)
  assert.equal(proposal.workEvidence.length, 1)
  assert.equal(proposal.qualityEvidence[0].acceptedQuantity, 5)
  assert.deepEqual(proposal.auditHistory.map((entry) => entry.action), ['created'])
  assert.equal(await Payment.countDocuments({}), 0)

  const retry = await createSettlement(leaderAgent, payload).expect(200)
  assert.equal(retry.body.proposal.id, proposal.id)
  await createSettlement(leaderAgent, { ...payload, proposedAmountMinor: 13000 }).expect(409)
  await memberAgent.post(`/api/member-settlements/${proposal.id}/approve`).set('Origin', origin).send({}).expect(403)
  await otherLeaderAgent.get(`/api/member-settlements/${proposal.id}`).expect(404)

  const approved = await leaderAgent.post(`/api/member-settlements/${proposal.id}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(200)
  assert.equal(approved.body.proposal.state, 'approved')
  assert.equal(approved.body.proposal.approvedAmountMinor, 12500)
  assert.equal(approved.body.proposal.settledAmountMinor, 0)
  assert.deepEqual(approved.body.proposal.auditHistory.map((entry) => entry.action), ['created', 'approved'])

  const firstPayment = {
    traceId: randomUUID(),
    amountMinor: 5000,
    paidAt: '2026-12-02',
    paymentMethod: 'upi',
    transactionReference: 'MEM-UPI-001',
    evidenceDescription: 'Verified transfer reference from the leader payment record.',
  }
  const partial = await leaderAgent.post(`/api/member-settlements/${proposal.id}/payments`)
    .set('Origin', origin)
    .send(firstPayment)
    .expect(201)
  assert.equal(partial.body.proposal.state, 'partially_settled')
  assert.equal(partial.body.proposal.settledAmountMinor, 5000)
  assert.equal(partial.body.proposal.remainingApprovedMinor, 7500)
  const paymentRetry = await leaderAgent.post(`/api/member-settlements/${proposal.id}/payments`)
    .set('Origin', origin)
    .send(firstPayment)
    .expect(200)
  assert.equal(paymentRetry.body.proposal.payments.length, 1)
  await leaderAgent.post(`/api/member-settlements/${proposal.id}/payments`)
    .set('Origin', origin)
    .send({ ...firstPayment, traceId: randomUUID(), amountMinor: 7501, transactionReference: 'MEM-UPI-002' })
    .expect(409)

  const settled = await leaderAgent.post(`/api/member-settlements/${proposal.id}/payments`)
    .set('Origin', origin)
    .send({
      ...firstPayment,
      traceId: randomUUID(),
      amountMinor: 7500,
      paymentMethod: 'cash',
      transactionReference: undefined,
      evidenceDescription: 'Cash settlement acknowledged; signed receipt is retained by the leader.',
    })
    .expect(201)
  assert.equal(settled.body.proposal.state, 'settled')
  assert.equal(settled.body.proposal.settledAmountMinor, 12500)
  assert.equal(settled.body.proposal.remainingApprovedMinor, 0)
  assert.equal(settled.body.proposal.payments.length, 2)
  assert.equal(await Payment.countDocuments({}), 0)

  const memberSummary = await memberAgent.get('/api/member-settlements/me').expect(200)
  assert.equal(memberSummary.body.summary.approvedAmountMinor, 12500)
  assert.equal(memberSummary.body.summary.pendingAmountMinor, 0)
  assert.equal(memberSummary.body.summary.settledAmountMinor, 12500)
  assert.equal(memberSummary.body.proposals.length, 1)
})

test('incomplete or unaccepted work cannot support settlement proposals and rework needs an explicit basis', async () => {
  const incompleteTask = await createTask({ status: 'in_progress', progress: 75 })
  await createSettlement(leaderAgent, settlementBody(incompleteTask)).expect(422)

  const rejectedTask = await createTask({ quantity: 2 })
  await approveTaskInspection(rejectedTask, { acceptedQuantity: 0, rejectedQuantity: 2 })
  await createSettlement(leaderAgent, settlementBody(rejectedTask)).expect(422)

  const reworkTask = await createTask({
    title: 'Corrective rework',
    qualityReworkProposalId: new mongoose.Types.ObjectId(),
  })
  await approveTaskInspection(reworkTask)
  await createSettlement(leaderAgent, settlementBody(reworkTask, {
    completedTaskIds: [],
    reworkTaskIds: [reworkTask._id.toString()],
  })).expect(422)
  const allowedRework = await createSettlement(leaderAgent, settlementBody(reworkTask, {
    completedTaskIds: [],
    reworkTaskIds: [reworkTask._id.toString()],
    reworkTreatment: 'Leader-proposed amount follows the written rework agreement on file.',
  })).expect(201)
  assert.equal(allowedRework.body.proposal.workEvidence[0].isRework, true)
})

test('rejected proposals release task claims, but member and cross-SHG access remain isolated', async () => {
  const task = await createTask()
  await approveTaskInspection(task)
  const first = await createSettlement(leaderAgent, settlementBody(task)).expect(201)
  await createSettlement(leaderAgent, settlementBody(task, { traceId: randomUUID() })).expect(409)

  const rejected = await leaderAgent.post(`/api/member-settlements/${first.body.proposal.id}/reject`)
    .set('Origin', origin)
    .send({ reason: 'Supporting basis needs revision.' })
    .expect(200)
  assert.equal(rejected.body.proposal.state, 'rejected')
  const releasedClaim = await SettlementTaskClaim.findOne({ proposalId: first.body.proposal.id }).lean()
  assert.equal(releasedClaim.active, false)
  assert.equal(await SettlementTaskClaim.countDocuments({ taskId: task._id, active: true }), 0)
  const resubmitted = await createSettlement(leaderAgent, settlementBody(task, { traceId: randomUUID() })).expect(201)
  assert.equal(resubmitted.body.proposal.state, 'pending')

  await memberAgent.get('/api/member-settlements').expect(403)
  await otherLeaderAgent.get(`/api/member-settlements/${resubmitted.body.proposal.id}`).expect(404)
  await memberAgent.post(`/api/member-settlements/${resubmitted.body.proposal.id}/payments`)
    .set('Origin', origin)
    .send({})
    .expect(403)
  const memberHistory = await memberAgent.get('/api/member-settlements/me').expect(200)
  assert.equal(memberHistory.body.proposals.length, 2)
  assert.ok(memberHistory.body.proposals.every((proposal) => proposal.member.id === member._id.toString()))
})

test('reports aggregate saved financial and quality records within the authenticated SHG', async () => {
  const invoice = await createReceivable(leaderAgent, {
    invoiceReference: 'REPORT-INVOICE',
    amountDueMinor: 15000,
  }).expect(201)
  await leaderAgent.post(`/api/customer-receivables/${invoice.body.receivable.id}/receipts`)
    .set('Origin', origin)
    .send({
      traceId: randomUUID(),
      amountMinor: 4000,
      currency: 'INR',
      paidAt: '2026-12-01',
      paymentMethod: 'cash',
    })
    .expect(201)

  const task = await createTask()
  await approveTaskInspection(task, { acceptedQuantity: 4, rejectedQuantity: 1 })
  const proposal = await createSettlement(leaderAgent, settlementBody(task)).expect(201)
  await leaderAgent.post(`/api/member-settlements/${proposal.body.proposal.id}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(200)
  await leaderAgent.post(`/api/member-settlements/${proposal.body.proposal.id}/payments`)
    .set('Origin', origin)
    .send({
      traceId: randomUUID(),
      amountMinor: 2500,
      paidAt: '2026-12-02',
      paymentMethod: 'cash',
      evidenceDescription: 'Cash payment recorded in the leader cashbook.',
    })
    .expect(201)

  const result = await leaderAgent.get('/api/dashboard/reports').expect(200)
  assert.equal(result.body.orders.total, 3)
  assert.equal(result.body.production.tasks.length, 1)
  assert.equal(result.body.production.memberProgress[0].completedTasks, 1)
  assert.equal(result.body.quality.totalInspections, 1)
  assert.equal(result.body.quality.acceptedQuantity, 4)
  assert.equal(result.body.quality.rejectedQuantity, 1)
  assert.equal(result.body.financial.customer.invoicedMinor, 15000)
  assert.equal(result.body.financial.customer.receivedMinor, 4000)
  assert.equal(result.body.financial.customer.outstandingMinor, 11000)
  assert.equal(result.body.financial.settlements.proposedMinor, 12500)
  assert.equal(result.body.financial.settlements.approvedMinor, 12500)
  assert.equal(result.body.financial.settlements.paidMinor, 2500)

  const otherTenant = await otherLeaderAgent.get('/api/dashboard/reports').expect(200)
  assert.equal(otherTenant.body.orders.total, 1)
  assert.equal(otherTenant.body.financial.customer.invoicedMinor, 0)
  assert.equal(otherTenant.body.financial.settlements.proposedMinor, 0)
  await memberAgent.get('/api/dashboard/reports').expect(403)
  await otherLeaderAgent.get(`/api/dashboard/reports?memberId=${member._id}`).expect(404)
  const memberReport = await leaderAgent.get(`/api/dashboard/reports?memberId=${member._id}`).expect(200)
  assert.equal(memberReport.body.production.tasks.length, 1)
  assert.equal(memberReport.body.quality.totalInspections, 1)
  assert.equal(memberReport.body.financial.settlements.proposedMinor, 12500)

  await leaderAgent.get(`/api/dashboard/reports?orderId=${order._id}&orderStatus=accepted`).expect(200)
  const noMatchingStatus = await leaderAgent.get('/api/dashboard/reports?orderStatus=accepted').expect(200)
  assert.equal(noMatchingStatus.body.orders.total, 1)
  assert.equal(noMatchingStatus.body.production.tasks.length, 0)
  await leaderAgent.get('/api/dashboard/reports?settlementStatus=not-a-state').expect(400)
})
