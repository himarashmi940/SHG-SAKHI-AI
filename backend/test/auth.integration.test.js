import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'

process.env.NODE_ENV = 'test'
process.env.JWT_SECRET = randomBytes(48).toString('hex')
process.env.FRONTEND_ORIGIN = 'http://localhost:5173'
process.env.COOKIE_NAME = 'shg_test_session'

const [{ MongoMemoryServer }, mongooseModule, supertestModule, appModule, userModule, shgModule, inviteModule, orderModule, paymentModule, taskModule] = await Promise.all([
  import('mongodb-memory-server'),
  import('mongoose'),
  import('supertest'),
  import('../src/app.js'),
  import('../src/models/User.js'),
  import('../src/models/Shg.js'),
  import('../src/models/InviteCode.js'),
  import('../src/models/Order.js'),
  import('../src/models/Payment.js'),
  import('../src/models/WorkTask.js'),
])

const mongoose = mongooseModule.default
const request = supertestModule.default
const { createApp } = appModule
const User = userModule.default
const Shg = shgModule.default
const InviteCode = inviteModule.default
const Order = orderModule.default
const Payment = paymentModule.default
const WorkTask = taskModule.default

let mongo
let app
let leaderAgent
let memberAgent
let leader
let shg
let member
let secondMember

const origin = process.env.FRONTEND_ORIGIN
const testPassword = `Strong${randomBytes(48).toString('hex')}Aa1`
const wrongPassword = randomBytes(48).toString('base64url')
const leaderDetails = {
  name: 'Test Leader',
  email: 'leader@example.test',
  phone: '',
  password: testPassword,
  shg: { name: 'Test Group', location: 'Test District' },
}

before(async () => {
  mongo = await MongoMemoryServer.create()
  await mongoose.connect(mongo.getUri())
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()))
  app = createApp()
  leaderAgent = request.agent(app)
})

after(async () => {
  await mongoose.disconnect()
  if (mongo) await mongo.stop()
})

test('authentication, tenant isolation, role checks and empty dashboard behavior', async (t) => {
  await t.test('registers a leader and creates an empty tenant dashboard', async () => {
    const response = await leaderAgent
      .post('/api/auth/register/leader')
      .set('Origin', origin)
      .send(leaderDetails)
      .expect(201)

    assert.equal(response.body.user.role, 'leader')
    assert.equal(response.body.user.name, 'Test Leader')
    assert.equal(Object.hasOwn(response.body.user, 'passwordHash'), false)
    assert.match(response.headers['set-cookie'][0], /HttpOnly/i)
    assert.match(response.headers['set-cookie'][0], /SameSite=Lax/i)
    leader = await User.findOne({ email: leaderDetails.email }).select('+passwordHash')
    shg = await Shg.findById(leader.shgId)
    assert.notEqual(leader.passwordHash, testPassword)
    assert.ok(leader.passwordHash.startsWith('$2'))

    const me = await leaderAgent.get('/api/auth/me').expect(200)
    assert.equal(me.body.user.shgId, shg._id.toString())
    assert.equal(Object.hasOwn(me.body.user, 'passwordHash'), false)

    const dashboard = await leaderAgent.get('/api/dashboard/summary').expect(200)
    assert.deepEqual(dashboard.body.metrics, {
      activeMembers: 0,
      totalOrders: 0,
      ordersInProduction: 0,
      paymentRecordCount: 0,
      pendingPayments: [],
    })
    assert.deepEqual(dashboard.body.orderStatuses, [])
    assert.deepEqual(dashboard.body.productionProgress, [])
    assert.deepEqual(dashboard.body.recentOrders, [])
    assert.deepEqual(dashboard.body.memberActivity, [])
  })

  await t.test('rejects missing session, untrusted origin and unauthorized role', async () => {
    await request(app).get('/api/shgs/me').expect(401)
    await leaderAgent.post('/api/shgs/invite-codes').send({}).expect(403)
    await leaderAgent
      .post('/api/auth/register/member')
      .set('Origin', origin)
      .send({ ...leaderDetails, shgId: shg._id.toString() })
      .expect(400)
  })

  await t.test('generates hashed, expiring invitations and rejects invalid or expired codes', async () => {
    const invalid = await request(app)
      .post('/api/auth/register/member')
      .set('Origin', origin)
      .send({ name: 'Invalid Member', email: 'invalid@example.test', password: testPassword, inviteCode: 'not-a-real-invitation-code-that-is-long-enough' })
      .expect(400)
    assert.equal(invalid.body.error.code, 'INVALID_INVITE')

    const invitationResponse = await leaderAgent
      .post('/api/shgs/invite-codes')
      .set('Origin', origin)
      .send({ usageLimit: 2, expiresInDays: 7 })
      .expect(201)
    const inviteCode = invitationResponse.body.inviteCode.code
    assert.equal(invitationResponse.body.inviteCode.usageLimit, 2)
    const codeHash = createHash('sha256').update(inviteCode).digest('hex')
    const storedInvite = await InviteCode.findOne({ codeHash }).select('+codeHash')
    assert.ok(storedInvite)
    assert.notEqual(storedInvite.codeHash, inviteCode)

    const expiredResponse = await leaderAgent
      .post('/api/shgs/invite-codes')
      .set('Origin', origin)
      .send({ expiresInDays: 1 })
      .expect(201)
    await InviteCode.updateOne(
      { codeHash: createHash('sha256').update(expiredResponse.body.inviteCode.code).digest('hex') },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    )
    const expired = await request(app)
      .post('/api/auth/register/member')
      .set('Origin', origin)
      .send({ name: 'Expired Member', email: 'expired@example.test', password: testPassword, inviteCode: expiredResponse.body.inviteCode.code })
      .expect(400)
    assert.equal(expired.body.error.code, 'INVALID_INVITE')
    assert.equal(await User.countDocuments({ email: 'expired@example.test' }), 0)

    memberAgent = request.agent(app)
    const memberResponse = await memberAgent
      .post('/api/auth/register/member')
      .set('Origin', origin)
      .send({ name: 'Member One', email: 'member-one@example.test', password: testPassword, inviteCode })
      .expect(201)
    assert.equal(memberResponse.body.user.role, 'member')
    assert.equal(memberResponse.body.user.shgId, shg._id.toString())
    member = await User.findOne({ email: 'member-one@example.test' })
    assert.equal(storedInvite.shgId.toString(), member.shgId.toString())

    const secondAgent = request.agent(app)
    await secondAgent
      .post('/api/auth/register/member')
      .set('Origin', origin)
      .send({ name: 'Member Two', email: 'member-two@example.test', password: testPassword, inviteCode })
      .expect(201)
    secondMember = await User.findOne({ email: 'member-two@example.test' })

    const exhausted = await request(app)
      .post('/api/auth/register/member')
      .set('Origin', origin)
      .send({ name: 'Member Three', email: 'member-three@example.test', password: testPassword, inviteCode })
      .expect(400)
    assert.equal(exhausted.body.error.code, 'INVALID_INVITE')
  })

  await t.test('authenticates valid credentials and rejects invalid credentials', async () => {
    const loginAgent = request.agent(app)
    await loginAgent
      .post('/api/auth/login')
      .set('Origin', origin)
      .send({ email: leaderDetails.email, password: leaderDetails.password })
      .expect(200)
    await loginAgent.get('/api/auth/me').expect(200)

    const rejected = await request(app)
      .post('/api/auth/login')
      .set('Origin', origin)
      .send({ email: leaderDetails.email, password: wrongPassword })
      .expect(401)
    assert.equal(rejected.body.error.code, 'INVALID_CREDENTIALS')
  })

  await t.test('enforces role checks and isolates tenant and member records', async () => {
    await memberAgent
      .put('/api/shgs/me')
      .set('Origin', origin)
      .send({ name: 'Unauthorized Update' })
      .expect(403)

    const otherLeaderAgent = request.agent(app)
    await otherLeaderAgent
      .post('/api/auth/register/leader')
      .set('Origin', origin)
      .send({
        ...leaderDetails,
        name: 'Other Leader',
        email: 'other-leader@example.test',
        shg: { name: 'Other Group', location: 'Other District' },
      })
      .expect(201)
    const otherLeader = await User.findOne({ email: 'other-leader@example.test' })

    const taskForFirstMember = await WorkTask.create({
      shgId: shg._id,
      assignedTo: member._id,
      assignedBy: leader._id,
      title: 'Member one task',
      progress: 10,
    })
    const taskForSecondMember = await WorkTask.create({
      shgId: shg._id,
      assignedTo: secondMember._id,
      assignedBy: leader._id,
      title: 'Member two private task',
      progress: 30,
    })
    const taskForQualityCheck = await WorkTask.create({
      shgId: shg._id,
      assignedTo: member._id,
      assignedBy: leader._id,
      title: 'Member one review task',
      status: 'quality_check',
      progress: 100,
    })
    await WorkTask.create({
      shgId: otherLeader.shgId,
      assignedTo: otherLeader._id,
      assignedBy: otherLeader._id,
      title: 'Other tenant task',
      progress: 80,
    })
    await Payment.create({
      shgId: shg._id,
      memberId: member._id,
      amountMinor: 12500,
      status: 'pending',
    })
    await Payment.create({
      shgId: shg._id,
      memberId: secondMember._id,
      amountMinor: 30000,
      status: 'pending',
    })
    await Order.create({
      shgId: otherLeader.shgId,
      orderNumber: 'OTHER-1',
      product: 'Private other tenant order',
      quantity: 1,
      status: 'in_production',
    })

    const leaderSummary = await leaderAgent.get('/api/dashboard/summary').expect(200)
    assert.equal(leaderSummary.body.metrics.activeMembers, 2)
    assert.equal(leaderSummary.body.metrics.totalOrders, 0)
    assert.equal(leaderSummary.body.metrics.ordersInProduction, 0)
    assert.deepEqual(
      leaderSummary.body.memberActivity.map((item) => item.title).sort(),
      ['Member one review task', 'Member one task', 'Member two private task'],
    )
    assert.equal(leaderSummary.body.memberActivity.some((item) => item.title === 'Other tenant task'), false)

    const memberSummary = await memberAgent.get('/api/dashboard/summary').expect(200)
    assert.deepEqual(
      memberSummary.body.tasks.map((task) => task.id).sort(),
      [taskForFirstMember._id.toString(), taskForQualityCheck._id.toString()].sort(),
    )
    assert.deepEqual(memberSummary.body.payments.map((payment) => payment.amountMinor), [12500])

    const crossMemberUpdate = await memberAgent
      .patch(`/api/work-tasks/${taskForSecondMember._id}/progress`)
      .set('Origin', origin)
      .send({ progress: 50 })
      .expect(404)
    assert.equal(crossMemberUpdate.body.error.code, 'TASK_NOT_FOUND')
    await memberAgent
      .patch(`/api/work-tasks/${taskForFirstMember._id}/progress`)
      .set('Origin', origin)
      .send({ progress: 50 })
      .expect(200)
    assert.equal((await WorkTask.findById(taskForFirstMember._id)).progress, 50)
    const regression = await memberAgent
      .patch(`/api/work-tasks/${taskForFirstMember._id}/progress`)
      .set('Origin', origin)
      .send({ progress: 30 })
      .expect(409)
    assert.equal(regression.body.error.code, 'PROGRESS_CANNOT_DECREASE')
    await memberAgent
      .patch(`/api/work-tasks/${taskForQualityCheck._id}/progress`)
      .set('Origin', origin)
      .send({ progress: 100 })
      .expect(409)

    await leaderAgent
      .put('/api/shgs/me')
      .set('Origin', origin)
      .send({ name: 'Updated Test Group' })
      .expect(200)
    assert.equal((await Shg.findById(shg._id)).name, 'Updated Test Group')
    assert.notEqual((await Shg.findById(otherLeader.shgId)).name, 'Updated Test Group')
  })

  await t.test('logout revokes the existing session', async () => {
    await leaderAgent.post('/api/auth/logout').set('Origin', origin).expect(204)
    await leaderAgent.get('/api/auth/me').expect(401)
  })
})
