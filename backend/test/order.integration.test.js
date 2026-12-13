import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'

process.env.NODE_ENV = 'test'
process.env.JWT_SECRET = randomBytes(48).toString('hex')
process.env.FRONTEND_ORIGIN = 'http://localhost:5173'
process.env.COOKIE_NAME = 'shg_order_test_session'

const [
  { MongoMemoryServer },
  mongooseModule,
  supertestModule,
  appModule,
  userModule,
  shgModule,
  orderModule,
] = await Promise.all([
  import('mongodb-memory-server'),
  import('mongoose'),
  import('supertest'),
  import('../src/app.js'),
  import('../src/models/User.js'),
  import('../src/models/Shg.js'),
  import('../src/models/Order.js'),
])

const mongoose = mongooseModule.default
const request = supertestModule.default
const { createApp } = appModule
const User = userModule.default
const Shg = shgModule.default
const Order = orderModule.default

const origin = process.env.FRONTEND_ORIGIN
const password = `OrderTest${randomBytes(32).toString('hex')}Aa1`

let mongo
let app
let leaderAgent
let otherLeaderAgent
let memberAgent
let leader
let otherLeader
let member
let otherMember
let leaderShg
let otherShg

function newOrder(overrides = {}) {
  return {
    orderNumber: `ORD-${randomBytes(8).toString('hex')}`,
    product: 'Woven basket',
    quantity: 3,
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
      shg: { name: groupName, location: 'Test District' },
    })
    .expect(201)
  return User.findOne({ email })
}

function createOrder(agent, data = newOrder()) {
  return agent
    .post('/api/orders')
    .set('Origin', origin)
    .send(data)
}

before(async () => {
  mongo = await MongoMemoryServer.create()
  await mongoose.connect(mongo.getUri())
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()))
  app = createApp()

  leaderAgent = request.agent(app)
  otherLeaderAgent = request.agent(app)
  leader = await registerLeader(leaderAgent, 'Order Test Leader', 'order-leader@example.test', 'Order Test Group')
  otherLeader = await registerLeader(otherLeaderAgent, 'Other Test Leader', 'other-order-leader@example.test', 'Other Order Group')
  leaderShg = await Shg.findById(leader.shgId)
  otherShg = await Shg.findById(otherLeader.shgId)

  const invitation = await leaderAgent
    .post('/api/shgs/invite-codes')
    .set('Origin', origin)
    .send({})
    .expect(201)
  memberAgent = request.agent(app)
  await memberAgent
    .post('/api/auth/register/member')
    .set('Origin', origin)
    .send({
      name: 'Order Test Member',
      email: 'order-member@example.test',
      phone: '',
      password,
      inviteCode: invitation.body.inviteCode.code,
    })
    .expect(201)
  member = await User.findOne({ email: 'order-member@example.test' })

  const otherInvitation = await otherLeaderAgent
    .post('/api/shgs/invite-codes')
    .set('Origin', origin)
    .send({})
    .expect(201)
  const otherMemberAgent = request.agent(app)
  await otherMemberAgent
    .post('/api/auth/register/member')
    .set('Origin', origin)
    .send({
      name: 'Other Order Test Member',
      email: 'other-order-member@example.test',
      phone: '',
      password,
      inviteCode: otherInvitation.body.inviteCode.code,
    })
    .expect(201)
  otherMember = await User.findOne({ email: 'other-order-member@example.test' })
})

beforeEach(async () => {
  await Order.deleteMany({})
  await User.updateMany(
    { _id: { $in: [member._id, otherMember._id] } },
    { $set: { accountStatus: 'active' } },
  )
})

after(async () => {
  await mongoose.disconnect()
  if (mongo) await mongo.stop()
})

test('order endpoints enforce validation, authorization and SHG isolation', async (t) => {
  await t.test('creates an order with trimmed fields and server-controlled tenant/status', async () => {
    const payload = newOrder({
      orderNumber: '  ORDER-TRIMMED  ',
      product: '  Handwoven basket  ',
      deadline: '2027-04-15',
    })

    const response = await createOrder(leaderAgent, payload).expect(201)
    assert.equal(response.body.order.orderNumber, 'ORDER-TRIMMED')
    assert.equal(response.body.order.product, 'Handwoven basket')
    assert.equal(response.body.order.quantity, payload.quantity)
    assert.equal(response.body.order.status, 'received')
    assert.equal(Object.hasOwn(response.body.order, 'shgId'), false)
    assert.equal(response.body.order.auditHistory.length, 1)
    assert.equal(response.body.order.auditHistory[0].action, 'created')
    assert.equal(response.body.order.auditHistory[0].actorId, leader._id.toString())

    const stored = await Order.findById(response.body.order.id)
    assert.equal(stored.shgId.toString(), leaderShg._id.toString())
    assert.equal(stored.status, 'received')
    assert.equal(stored.deadline.toISOString(), '2027-04-15T00:00:00.000Z')
  })

  await t.test('rejects missing required fields', async () => {
    for (const payload of [
      { product: 'Basket', quantity: 1 },
      { orderNumber: 'ORDER-MISSING-PRODUCT', quantity: 1 },
      { orderNumber: 'ORDER-MISSING-QUANTITY', product: 'Basket' },
    ]) {
      const response = await createOrder(leaderAgent, payload).expect(400)
      assert.equal(response.body.error.code, 'VALIDATION_ERROR')
    }
  })

  await t.test('rejects empty and overlong order numbers and products', async () => {
    for (const payload of [
      newOrder({ orderNumber: '   ' }),
      newOrder({ orderNumber: 'O'.repeat(81) }),
      newOrder({ product: 'P'.repeat(201) }),
      newOrder({ product: '   ' }),
    ]) {
      await createOrder(leaderAgent, payload).expect(400)
    }
  })

  await t.test('rejects zero, negative, fractional, string and unsafe quantities', async () => {
    for (const quantity of [0, -1, 1.5, '2', Number.MAX_SAFE_INTEGER + 1]) {
      const response = await createOrder(leaderAgent, newOrder({ quantity })).expect(400)
      assert.equal(response.body.error.code, 'VALIDATION_ERROR')
    }
  })

  await t.test('rejects invalid deadlines and accepts an omitted deadline', async () => {
    for (const deadline of ['not-a-date', '2027-02-30', '', null, 123]) {
      const response = await createOrder(leaderAgent, newOrder({ deadline })).expect(400)
      assert.equal(response.body.error.code, 'VALIDATION_ERROR')
    }

    const response = await createOrder(leaderAgent).expect(201)
    assert.equal(response.body.order.deadline, null)
  })

  await t.test('rejects client-supplied tenant, status and other unknown fields', async () => {
    for (const extra of [
      { shgId: otherShg._id.toString() },
      { status: 'accepted' },
      { assignedMemberIds: [member._id.toString()] },
      { internalField: true },
    ]) {
      const response = await createOrder(leaderAgent, { ...newOrder(), ...extra }).expect(400)
      assert.equal(response.body.error.code, 'VALIDATION_ERROR')
    }
  })

  await t.test('rejects duplicate order numbers in one SHG with conflict', async () => {
    await createOrder(leaderAgent, newOrder({ orderNumber: 'DUPLICATE-ORDER' })).expect(201)
    const response = await createOrder(leaderAgent, newOrder({ orderNumber: 'DUPLICATE-ORDER' })).expect(409)
    assert.equal(response.body.error.code, 'ORDER_NUMBER_CONFLICT')
  })

  await t.test('allows the same order number in different SHGs', async () => {
    await createOrder(leaderAgent, newOrder({ orderNumber: 'TENANT-LOCAL-ORDER' })).expect(201)
    const response = await createOrder(otherLeaderAgent, newOrder({ orderNumber: 'TENANT-LOCAL-ORDER' })).expect(201)
    const stored = await Order.findById(response.body.order.id)
    assert.equal(stored.shgId.toString(), otherShg._id.toString())
  })

  await t.test('lists only the leader tenant orders with pagination', async () => {
    await Promise.all([
      createOrder(leaderAgent, newOrder({ orderNumber: 'PAGE-1' })).expect(201),
      createOrder(leaderAgent, newOrder({ orderNumber: 'PAGE-2' })).expect(201),
      createOrder(leaderAgent, newOrder({ orderNumber: 'PAGE-3' })).expect(201),
      createOrder(otherLeaderAgent, newOrder({ orderNumber: 'OTHER-TENANT-PAGE' })).expect(201),
    ])

    const firstPage = await leaderAgent.get('/api/orders?page=1&limit=2').expect(200)
    const secondPage = await leaderAgent.get('/api/orders?page=2&limit=2').expect(200)
    assert.equal(firstPage.body.orders.length, 2)
    assert.equal(secondPage.body.orders.length, 1)
    assert.equal(firstPage.body.pagination.total, 3)
    assert.equal(firstPage.body.pagination.totalPages, 2)
    assert.equal(new Set([...firstPage.body.orders, ...secondPage.body.orders].map((order) => order.id)).size, 3)
    assert.equal(
      [...firstPage.body.orders, ...secondPage.body.orders].some((order) => order.orderNumber === 'OTHER-TENANT-PAGE'),
      false,
    )
  })

  await t.test('filters the tenant order list by a supported status', async () => {
    await Order.create({
      ...newOrder({ orderNumber: 'FILTER-RECEIVED' }),
      shgId: leaderShg._id,
    })
    await Order.create({
      ...newOrder({ orderNumber: 'FILTER-COMPLETED' }),
      shgId: leaderShg._id,
      status: 'completed',
    })
    await Order.create({
      ...newOrder({ orderNumber: 'FILTER-OTHER-TENANT' }),
      shgId: otherShg._id,
      status: 'completed',
    })

    const response = await leaderAgent.get('/api/orders?status=completed').expect(200)
    assert.deepEqual(response.body.orders.map((order) => order.orderNumber), ['FILTER-COMPLETED'])
    assert.equal(response.body.pagination.total, 1)
  })

  await t.test('rejects invalid list parameters', async () => {
    for (const path of [
      '/api/orders?page=0',
      '/api/orders?limit=101',
      '/api/orders?page=1.5',
      '/api/orders?status=unknown',
      '/api/orders?shgId=untrusted',
    ]) {
      const response = await leaderAgent.get(path).expect(400)
      assert.equal(response.body.error.code, 'VALIDATION_ERROR')
    }
  })

  await t.test('retrieves an order belonging to the authenticated leader SHG', async () => {
    const created = await createOrder(leaderAgent).expect(201)
    const response = await leaderAgent.get(`/api/orders/${created.body.order.id}`).expect(200)
    assert.equal(response.body.order.id, created.body.order.id)
    assert.equal(response.body.order.status, 'received')
  })

  await t.test('does not disclose an order belonging to another SHG', async () => {
    const created = await createOrder(otherLeaderAgent).expect(201)
    const response = await leaderAgent.get(`/api/orders/${created.body.order.id}`).expect(404)
    assert.equal(response.body.error.code, 'ORDER_NOT_FOUND')
  })

  await t.test('rejects malformed IDs and returns not found for missing IDs', async () => {
    const invalid = await leaderAgent.get('/api/orders/not-an-object-id').expect(400)
    assert.equal(invalid.body.error.code, 'INVALID_ORDER_ID')

    const missing = await leaderAgent.get('/api/orders/000000000000000000000001').expect(404)
    assert.equal(missing.body.error.code, 'ORDER_NOT_FOUND')
  })

  await t.test('rejects unauthenticated requests to all order endpoints', async () => {
    await request(app).post('/api/orders').set('Origin', origin).send(newOrder()).expect(401)
    await request(app).get('/api/orders').expect(401)
    await request(app).get('/api/orders/000000000000000000000001').expect(401)
  })

  await t.test('rejects member-role requests to all order endpoints', async () => {
    await memberAgent.post('/api/orders').set('Origin', origin).send(newOrder()).expect(403)
    await memberAgent.get('/api/orders').expect(403)
    await memberAgent.get('/api/orders/000000000000000000000001').expect(403)
  })

  await t.test('updates editable fields and records before/after audit values', async () => {
    const created = await createOrder(leaderAgent, newOrder({ deadline: '2027-04-15' })).expect(201)
    const response = await leaderAgent
      .patch(`/api/orders/${created.body.order.id}`)
      .set('Origin', origin)
      .send({
        orderNumber: 'ORDER-UPDATED',
        product: 'Updated woven basket',
        quantity: 8,
        deadline: null,
      })
      .expect(200)

    assert.equal(response.body.order.orderNumber, 'ORDER-UPDATED')
    assert.equal(response.body.order.product, 'Updated woven basket')
    assert.equal(response.body.order.quantity, 8)
    assert.equal(response.body.order.deadline, null)
    const updateAudit = response.body.order.auditHistory.at(-1)
    assert.equal(updateAudit.action, 'updated')
    assert.equal(updateAudit.actorId, leader._id.toString())
    assert.deepEqual(
      updateAudit.changes.map(({ field }) => field).sort(),
      ['deadline', 'orderNumber', 'product', 'quantity'],
    )
    assert.ok(updateAudit.timestamp)

    const stored = await Order.findById(created.body.order.id)
    assert.equal(stored.__v, 1)
    assert.equal(stored.auditHistory.length, 2)
  })

  await t.test('rejects empty updates and unknown or server-controlled fields', async () => {
    const created = await createOrder(leaderAgent).expect(201)
    for (const payload of [
      {},
      { status: 'accepted' },
      { shgId: otherShg._id.toString() },
      { assignedMemberIds: [member._id.toString()] },
      { auditHistory: [] },
      { __v: 100 },
      { internalField: true },
    ]) {
      const response = await leaderAgent
        .patch(`/api/orders/${created.body.order.id}`)
        .set('Origin', origin)
        .send(payload)
        .expect(400)
      assert.equal(response.body.error.code, 'VALIDATION_ERROR')
    }

    const stored = await Order.findById(created.body.order.id)
    assert.equal(stored.auditHistory.length, 1)
    assert.equal(stored.status, 'received')
  })

  await t.test('prevents updating an order from another SHG', async () => {
    const created = await createOrder(otherLeaderAgent).expect(201)
    const response = await leaderAgent
      .patch(`/api/orders/${created.body.order.id}`)
      .set('Origin', origin)
      .send({ product: 'Unauthorized change' })
      .expect(404)
    assert.equal(response.body.error.code, 'ORDER_NOT_FOUND')
    assert.equal((await Order.findById(created.body.order.id)).product, 'Woven basket')
  })

  await t.test('prevents cross-SHG status and assignment changes', async () => {
    const created = await createOrder(otherLeaderAgent).expect(201)
    await leaderAgent
      .patch(`/api/orders/${created.body.order.id}/status`)
      .set('Origin', origin)
      .send({ status: 'accepted' })
      .expect(404)
    await leaderAgent
      .patch(`/api/orders/${created.body.order.id}/assign`)
      .set('Origin', origin)
      .send({ assignedMemberIds: [member._id.toString()] })
      .expect(404)

    const stored = await Order.findById(created.body.order.id)
    assert.equal(stored.status, 'received')
    assert.deepEqual(stored.assignedMemberIds, [])
    assert.equal(stored.auditHistory.length, 1)
  })

  await t.test('rejects duplicate order numbers during an update', async () => {
    const first = await createOrder(leaderAgent, newOrder({ orderNumber: 'UPDATE-DUPLICATE-A' })).expect(201)
    await createOrder(leaderAgent, newOrder({ orderNumber: 'UPDATE-DUPLICATE-B' })).expect(201)

    const response = await leaderAgent
      .patch(`/api/orders/${first.body.order.id}`)
      .set('Origin', origin)
      .send({ orderNumber: 'UPDATE-DUPLICATE-B' })
      .expect(409)
    assert.equal(response.body.error.code, 'ORDER_NUMBER_CONFLICT')
    assert.equal((await Order.findById(first.body.order.id)).orderNumber, 'UPDATE-DUPLICATE-A')
  })

  await t.test('enforces the complete status lifecycle and records transitions', async () => {
    const created = await createOrder(leaderAgent).expect(201)
    const transitions = [
      'accepted',
      'in_production',
      'quality_check',
      'in_production',
      'quality_check',
      'ready',
      'completed',
    ]

    for (const status of transitions) {
      const response = await leaderAgent
        .patch(`/api/orders/${created.body.order.id}/status`)
        .set('Origin', origin)
        .send({ status })
        .expect(200)
      assert.equal(response.body.order.status, status)
    }

    const order = await Order.findById(created.body.order.id)
    assert.deepEqual(
      order.auditHistory.map((entry) => entry.action),
      ['created', 'accepted', 'status_transition', 'status_transition', 'status_transition', 'status_transition', 'status_transition', 'status_transition'],
    )
    assert.deepEqual(
      order.auditHistory.slice(1).map((entry) => entry.actorId.toString()),
      Array(7).fill(leader._id.toString()),
    )
  })

  await t.test('requires explicit leader requests for acceptance and cancellation decisions', async () => {
    const received = await createOrder(leaderAgent).expect(201)
    const afterCreate = await Order.findById(received.body.order.id)
    assert.equal(afterCreate.status, 'received')
    assert.deepEqual(afterCreate.auditHistory.map((entry) => entry.action), ['created'])

    const accepted = await leaderAgent
      .patch(`/api/orders/${received.body.order.id}/status`)
      .set('Origin', origin)
      .send({ status: 'accepted' })
      .expect(200)
    const acceptedAudit = accepted.body.order.auditHistory.at(-1)
    assert.equal(acceptedAudit.action, 'accepted')
    assert.equal(acceptedAudit.actorId, leader._id.toString())
    assert.equal(acceptedAudit.changes[0].before, 'received')
    assert.equal(acceptedAudit.changes[0].after, 'accepted')

    const cancelledOrder = await createOrder(leaderAgent).expect(201)
    const cancelled = await leaderAgent
      .patch(`/api/orders/${cancelledOrder.body.order.id}/status`)
      .set('Origin', origin)
      .send({ status: 'cancelled' })
      .expect(200)
    const cancellationAudit = cancelled.body.order.auditHistory.at(-1)
    assert.equal(cancellationAudit.action, 'cancelled')
    assert.equal(cancellationAudit.actorId, leader._id.toString())
    assert.equal(cancellationAudit.changes[0].before, 'received')
    assert.equal(cancellationAudit.changes[0].after, 'cancelled')
  })

  await t.test('rejects skipped, invalid and terminal status transitions', async () => {
    const order = await createOrder(leaderAgent).expect(201)
    const skipped = await leaderAgent
      .patch(`/api/orders/${order.body.order.id}/status`)
      .set('Origin', origin)
      .send({ status: 'in_production' })
      .expect(409)
    assert.equal(skipped.body.error.code, 'INVALID_STATUS_TRANSITION')

    await leaderAgent
      .patch(`/api/orders/${order.body.order.id}/status`)
      .set('Origin', origin)
      .send({ status: 'accepted' })
      .expect(200)
    const skippedAgain = await leaderAgent
      .patch(`/api/orders/${order.body.order.id}/status`)
      .set('Origin', origin)
      .send({ status: 'ready' })
      .expect(409)
    assert.equal(skippedAgain.body.error.code, 'INVALID_STATUS_TRANSITION')

    const invalid = await leaderAgent
      .patch(`/api/orders/${order.body.order.id}/status`)
      .set('Origin', origin)
      .send({ status: 'unknown' })
      .expect(400)
    assert.equal(invalid.body.error.code, 'VALIDATION_ERROR')

    const cancelled = await createOrder(leaderAgent).expect(201)
    await leaderAgent
      .patch(`/api/orders/${cancelled.body.order.id}/status`)
      .set('Origin', origin)
      .send({ status: 'cancelled' })
      .expect(200)
    await leaderAgent
      .patch(`/api/orders/${cancelled.body.order.id}/status`)
      .set('Origin', origin)
      .send({ status: 'accepted' })
      .expect(409)

    const completed = await createOrder(leaderAgent).expect(201)
    for (const status of ['accepted', 'in_production', 'quality_check', 'ready', 'completed']) {
      await leaderAgent
        .patch(`/api/orders/${completed.body.order.id}/status`)
        .set('Origin', origin)
        .send({ status })
        .expect(200)
    }
    await leaderAgent
      .patch(`/api/orders/${completed.body.order.id}/status`)
      .set('Origin', origin)
      .send({ status: 'cancelled' })
      .expect(409)
  })

  await t.test('assigns active members from the same SHG and audits the change', async () => {
    const created = await createOrder(leaderAgent).expect(201)
    const response = await leaderAgent
      .patch(`/api/orders/${created.body.order.id}/assign`)
      .set('Origin', origin)
      .send({ assignedMemberIds: [member._id.toString()] })
      .expect(200)

    assert.deepEqual(response.body.order.assignedMemberIds, [member._id.toString()])
    const assignmentAudit = response.body.order.auditHistory.at(-1)
    assert.equal(assignmentAudit.action, 'members_assigned')
    assert.equal(assignmentAudit.actorId, leader._id.toString())
    assert.deepEqual(assignmentAudit.changes[0].before, [])
    assert.deepEqual(assignmentAudit.changes[0].after, [member._id.toString()])

    const stored = await Order.findById(created.body.order.id)
    assert.deepEqual(stored.assignedMemberIds.map((id) => id.toString()), [member._id.toString()])
  })

  await t.test('rejects malformed, missing, inactive, leader and cross-SHG assignees', async () => {
    const created = await createOrder(leaderAgent).expect(201)
    const rejectedAssignments = [
      ['not-an-object-id'],
      ['000000000000000000000001'],
      [leader._id.toString()],
      [otherMember._id.toString()],
    ]

    for (const assignedMemberIds of rejectedAssignments) {
      const response = await leaderAgent
        .patch(`/api/orders/${created.body.order.id}/assign`)
        .set('Origin', origin)
        .send({ assignedMemberIds })
        .expect(400)
      assert.equal(response.body.error.code, 'INVALID_ASSIGNED_MEMBERS')
    }

    await User.updateOne({ _id: member._id }, { $set: { accountStatus: 'suspended' } })
    const inactive = await leaderAgent
      .patch(`/api/orders/${created.body.order.id}/assign`)
      .set('Origin', origin)
      .send({ assignedMemberIds: [member._id.toString()] })
      .expect(400)
    assert.equal(inactive.body.error.code, 'INVALID_ASSIGNED_MEMBERS')
    assert.equal((await Order.findById(created.body.order.id)).auditHistory.length, 1)
  })

  await t.test('rejects duplicate member IDs and audit-history injection', async () => {
    const created = await createOrder(leaderAgent).expect(201)
    const duplicate = await leaderAgent
      .patch(`/api/orders/${created.body.order.id}/assign`)
      .set('Origin', origin)
      .send({ assignedMemberIds: [member._id.toString(), member._id.toString()] })
      .expect(400)
    assert.equal(duplicate.body.error.code, 'DUPLICATE_ASSIGNED_MEMBERS')

    for (const [path, body] of [
      [`/api/orders/${created.body.order.id}`, { auditHistory: [] }],
      [`/api/orders/${created.body.order.id}/status`, { status: 'accepted', auditHistory: [] }],
      [`/api/orders/${created.body.order.id}/assign`, { assignedMemberIds: [], auditHistory: [] }],
    ]) {
      await leaderAgent
        .patch(path)
        .set('Origin', origin)
        .send(body)
        .expect(400)
    }

    const stored = await Order.findById(created.body.order.id)
    assert.equal(stored.auditHistory.length, 1)
    assert.equal(stored.auditHistory[0].action, 'created')
  })

  await t.test('prevents concurrent status requests from applying stale transitions', async () => {
    const created = await createOrder(leaderAgent).expect(201)
    const results = await Promise.all([
      leaderAgent
        .patch(`/api/orders/${created.body.order.id}/status`)
        .set('Origin', origin)
        .send({ status: 'accepted' }),
      leaderAgent
        .patch(`/api/orders/${created.body.order.id}/status`)
        .set('Origin', origin)
        .send({ status: 'cancelled' }),
    ])

    assert.equal(results.filter((response) => response.status === 200).length, 1)
    assert.equal(results.filter((response) => response.status === 409).length, 1)
    const stored = await Order.findById(created.body.order.id)
    assert.equal(stored.auditHistory.length, 2)
    assert.ok(['accepted', 'cancelled'].includes(stored.status))
  })

  await t.test('requires leader authentication for update, status and assignment routes', async () => {
    const created = await createOrder(leaderAgent).expect(201)
    const orderId = created.body.order.id
    const paths = [
      `/api/orders/${orderId}`,
      `/api/orders/${orderId}/status`,
      `/api/orders/${orderId}/assign`,
    ]
    const bodies = [
      { product: 'Member update' },
      { status: 'accepted' },
      { assignedMemberIds: [member._id.toString()] },
    ]

    for (let index = 0; index < paths.length; index += 1) {
      await request(app)
        .patch(paths[index])
        .set('Origin', origin)
        .send(bodies[index])
        .expect(401)
      await memberAgent
        .patch(paths[index])
        .set('Origin', origin)
        .send(bodies[index])
        .expect(403)
    }
  })
})
