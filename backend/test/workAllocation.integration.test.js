import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'

process.env.NODE_ENV = 'test'
process.env.JWT_SECRET = randomBytes(48).toString('hex')
process.env.FRONTEND_ORIGIN = 'http://localhost:5173'
process.env.COOKIE_NAME = 'shg_work_test_session'

const [
  { MongoMemoryServer },
  mongooseModule,
  supertestModule,
  appModule,
  userModule,
  shgModule,
  orderModule,
  workTaskModule,
  proposalModule,
] = await Promise.all([
  import('mongodb-memory-server'),
  import('mongoose'),
  import('supertest'),
  import('../src/app.js'),
  import('../src/models/User.js'),
  import('../src/models/Shg.js'),
  import('../src/models/Order.js'),
  import('../src/models/WorkTask.js'),
  import('../src/models/WorkAllocationProposal.js'),
])

const mongoose = mongooseModule.default
const request = supertestModule.default
const { createApp } = appModule
const User = userModule.default
const Shg = shgModule.default
const Order = orderModule.default
const WorkTask = workTaskModule.default
const WorkAllocationProposal = proposalModule.default

const origin = process.env.FRONTEND_ORIGIN
const password = `WorkTest${randomBytes(32).toString('hex')}Aa1`

let mongo
let app
let leaderAgent
let otherLeaderAgent
let memberAgent
let leader
let otherLeader
let member
let otherMember
let order
let otherOrder

async function registerLeader(agent, name, email, groupName) {
  await agent.post('/api/auth/register/leader').set('Origin', origin).send({
    name,
    email,
    phone: '',
    password,
    shg: { name: groupName, location: 'Test District' },
  }).expect(201)
  return User.findOne({ email })
}

async function registerMember(agent, leaderAgent, name, email) {
  const invitation = await leaderAgent.post('/api/shgs/invite-codes').set('Origin', origin).send({}).expect(201)
  await agent.post('/api/auth/register/member').set('Origin', origin).send({
    name,
    email,
    phone: '',
    password,
    inviteCode: invitation.body.inviteCode.code,
  }).expect(201)
  return User.findOne({ email })
}

before(async () => {
  mongo = await MongoMemoryServer.create()
  await mongoose.connect(mongo.getUri())
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()))
  app = createApp()

  leaderAgent = request.agent(app)
  otherLeaderAgent = request.agent(app)
  memberAgent = request.agent(app)
  const otherMemberAgent = request.agent(app)

  leader = await registerLeader(leaderAgent, 'Work Leader', 'work-leader@example.test', 'Work Group')
  otherLeader = await registerLeader(otherLeaderAgent, 'Other Work Leader', 'other-work-leader@example.test', 'Other Work Group')
  member = await registerMember(memberAgent, leaderAgent, 'Work Member', 'work-member@example.test')
  otherMember = await registerMember(otherMemberAgent, otherLeaderAgent, 'Other Work Member', 'other-work-member@example.test')

  order = await Order.create({
    shgId: leader.shgId,
    orderNumber: `WORK-${randomBytes(6).toString('hex')}`,
    product: 'Woven baskets',
    quantity: 5,
    status: 'accepted',
  })
  otherOrder = await Order.create({
    shgId: otherLeader.shgId,
    orderNumber: `OTHER-WORK-${randomBytes(6).toString('hex')}`,
    product: 'Private woven mats',
    quantity: 2,
    status: 'accepted',
  })
})

after(async () => {
  await mongoose.disconnect()
  await mongo.stop()
})

test('leader can propose and approve a tenant-scoped allocation exactly once', async () => {
  const traceId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
  const proposalResponse = await leaderAgent
    .post('/api/work-allocation-proposals')
    .set('Origin', origin)
    .send({
      traceId,
      orderId: order._id.toString(),
      title: 'Weave baskets',
      stage: 'Production',
      assignments: [{ memberId: member._id.toString(), quantity: 5 }],
    })
    .expect(201)

  const proposalId = proposalResponse.body.proposal.id
  const approval = await leaderAgent
    .post(`/api/work-allocation-proposals/${proposalId}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(200)

  assert.equal(approval.body.tasks.length, 1)
  assert.equal(approval.body.tasks[0].assignedTo, member._id.toString())
  assert.equal(approval.body.tasks[0].quantity, 5)
  assert.equal(approval.body.tasks[0].status, 'assigned')

  await leaderAgent
    .post(`/api/work-allocation-proposals/${proposalId}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(409)
  assert.equal(await WorkTask.countDocuments({ allocationProposalId: proposalId }), 1)
})

test('proposal rejects cross-SHG orders and members and over-allocation', async () => {
  await leaderAgent
    .post('/api/work-allocation-proposals')
    .set('Origin', origin)
    .send({
      traceId: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff',
      orderId: otherOrder._id.toString(),
      title: 'Private allocation',
      assignments: [{ memberId: member._id.toString(), quantity: 1 }],
    })
    .expect(404)

  await leaderAgent
    .post('/api/work-allocation-proposals')
    .set('Origin', origin)
    .send({
      traceId: 'cccccccc-dddd-4eee-8fff-111111111111',
      orderId: order._id.toString(),
      title: 'Cross tenant allocation',
      assignments: [{ memberId: otherMember._id.toString(), quantity: 1 }],
    })
    .expect(400)

  await leaderAgent
    .post('/api/work-allocation-proposals')
    .set('Origin', origin)
    .send({
      traceId: 'dddddddd-eeee-4fff-8111-222222222222',
      orderId: order._id.toString(),
      title: 'Over allocation',
      assignments: [{ memberId: member._id.toString(), quantity: 6 }],
    })
    .expect(409)
})

test('member can view and update only their own task, and work tasks remain tenant scoped', async () => {
  const ownTask = await WorkTask.findOne({ shgId: leader.shgId, assignedTo: member._id })
  const ownResponse = await memberAgent.get('/api/work-tasks').set('Origin', origin).expect(200)
  assert.equal(ownResponse.body.tasks.some((task) => task.id === ownTask._id.toString()), true)
  assert.equal(ownResponse.body.tasks.some((task) => task.assignedTo?.id === otherMember._id.toString()), false)

  await memberAgent
    .patch(`/api/work-tasks/${ownTask._id}/progress`)
    .set('Origin', origin)
    .send({ progress: 25 })
    .expect(200)
  assert.equal((await WorkTask.findById(ownTask._id)).progress, 25)

  await memberAgent
    .patch(`/api/work-tasks/${ownTask._id}/progress`)
    .set('Origin', origin)
    .send({ progress: 10 })
    .expect(409)
})

test('cross-leader and member access cannot read or consume proposals', async () => {
  const proposal = await WorkAllocationProposal.create({
    shgId: leader.shgId,
    leaderId: leader._id,
    traceId: 'eeeeeeee-ffff-4000-8111-333333333333',
    orderId: order._id,
    title: 'Private work',
    stage: '',
    assignments: [{ memberId: member._id, quantity: 1 }],
    state: 'pending',
    expiresAt: new Date(Date.now() + 15 * 60 * 1000),
  })

  await otherLeaderAgent
    .get(`/api/work-allocation-proposals/${proposal._id}`)
    .set('Origin', origin)
    .expect(404)
  await memberAgent
    .post(`/api/work-allocation-proposals/${proposal._id}/approve`)
    .set('Origin', origin)
    .send({})
    .expect(403)
})
