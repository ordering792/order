const request = require("supertest");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const app = require("../../src/app");
const User = require("../../src/models/User");
const Conversation = require("../../src/models/Conversation");
const Message = require("../../src/models/Message");

const JWT_SECRET = process.env.JWT_SECRET || "test-secret";
const MASTER_CODE = process.env.DEFAULT_INVITATION_CODE || "MASTER2024";

beforeAll(async () => {
  if (!process.env.MONGODB_URI) {
    throw new Error("MONGODB_URI is not set");
  }
  await mongoose.connect(process.env.MONGODB_URI);
}, 60000);

afterAll(async () => {
  await mongoose.disconnect();
});

beforeEach(async () => {
  const collections = mongoose.connection.collections;
  for (const key in collections) {
    await collections[key].deleteMany({});
  }
});

function makeToken(user) {
  return jwt.sign(
    { userId: user._id.toString(), role: user.role },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
}

async function createUser(role = "user", extra = {}) {
  const passwordHash = await bcrypt.hash("password123", 10);
  return User.create({
    name: `${role} user`,
    phone: `09${Math.floor(Math.random() * 100000000)
      .toString()
      .padStart(8, "0")}`,
    passwordHash,
    invitationCode: `CODE${Math.random()
      .toString(36)
      .substring(2, 8)
      .toUpperCase()}`,
    role,
    ...extra,
  });
}

describe("Role system: Admin creates owners", () => {
  it("admin can create an owner account", async () => {
    const admin = await createUser("admin");

    const res = await request(app)
      .post("/api/auth/owners")
      .set("Authorization", `Bearer ${makeToken(admin)}`)
      .send({
        name: "Owner A",
        phone: "09111111111",
        password: "password123",
      });

    expect(res.status).toBe(201);
    expect(res.body.owner.role).toBe("owner");
    expect(res.body.owner.ownerInviteCode).toBeDefined();
    expect(res.body.owner.invitationCode).toBeDefined();
    expect(res.body.owner.ownerInviteCode).not.toBe(
      res.body.owner.invitationCode,
    );
  });

  it("owner account has unique codes", async () => {
    const admin = await createUser("admin");

    const first = await request(app)
      .post("/api/auth/owners")
      .set("Authorization", `Bearer ${makeToken(admin)}`)
      .send({ name: "Owner 1", phone: "09111111111", password: "password123" });

    const second = await request(app)
      .post("/api/auth/owners")
      .set("Authorization", `Bearer ${makeToken(admin)}`)
      .send({ name: "Owner 2", phone: "09222222222", password: "password123" });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.owner.ownerInviteCode).not.toBe(
      second.body.owner.ownerInviteCode,
    );
    expect(first.body.owner.invitationCode).not.toBe(
      second.body.owner.invitationCode,
    );
  });

  it("non-admin cannot create owners", async () => {
    const user = await createUser("user");
    const owner = await createUser("owner");

    const asUser = await request(app)
      .post("/api/auth/owners")
      .set("Authorization", `Bearer ${makeToken(user)}`)
      .send({ name: "X", phone: "09333333333", password: "password123" });
    expect(asUser.status).toBe(403);

    const asOwner = await request(app)
      .post("/api/auth/owners")
      .set("Authorization", `Bearer ${makeToken(owner)}`)
      .send({ name: "Y", phone: "09444444444", password: "password123" });
    expect(asOwner.status).toBe(403);
  });

  it("admin can list owners with user count", async () => {
    const admin = await createUser("admin");
    const owner = await createUser("owner", { ownerInviteCode: "OWN1CODE" });

    // Create a user under this owner
    await createUser("user", { ownerId: owner._id });

    const res = await request(app)
      .get("/api/auth/owners")
      .set("Authorization", `Bearer ${makeToken(admin)}`);

    expect(res.status).toBe(200);
    expect(res.body.owners).toHaveLength(1);
    expect(res.body.owners[0].userCount).toBe(1);
    expect(res.body.owners[0].ownerInviteCode).toBe("OWN1CODE");
  });

  it("owners list carries the note, presence and device the panel edits", async () => {
    const admin = await createUser("admin");
    const seen = new Date();
    const loggedIn = new Date("2026-11-06T08:30:00.000Z");

    await createUser("owner", {
      adminNote: "payout verified",
      ipAddress: "203.0.113.9",
      lastLoginAt: loggedIn,
      lastSeenAt: seen,
      lastUserAgent:
        "Mozilla/5.0 (Linux; Android 13) Chrome/120.0.0.0 Mobile Safari/537.36",
    });
    await createUser("owner", { name: "quiet owner", lastSeenAt: null });

    const res = await request(app)
      .get("/api/auth/owners")
      .set("Authorization", `Bearer ${makeToken(admin)}`);

    expect(res.status).toBe(200);

    const stamped = res.body.owners.find((o) => o.adminNote);
    expect(stamped.ipAddress).toBe("203.0.113.9");
    expect(stamped.lastDevice).toBe("Chrome · Android");
    expect(stamped.online).toBe(true);
    expect(new Date(stamped.lastLoginAt).getTime()).toBe(loggedIn.getTime());

    // Presence ကို store မလုပ်ဘူး — lastSeenAt မပါတဲ့ owner က offline။
    const quiet = res.body.owners.find((o) => o.name === "quiet owner");
    expect(quiet.online).toBe(false);
    expect(quiet.lastDevice).toBeNull();
    expect(quiet.adminNote).toBeNull();
  });

  it("burned owners are reported offline, like the users list", async () => {
    const admin = await createUser("admin");
    await createUser("owner", { status: "burned", lastSeenAt: new Date() });

    const res = await request(app)
      .get("/api/auth/owners")
      .set("Authorization", `Bearer ${makeToken(admin)}`);

    expect(res.status).toBe(200);
    expect(res.body.owners[0].online).toBe(false);
    expect(res.body.owners[0].status).toBe("burned");
  });

  it("hides the owners list, and its notes, from non-admins", async () => {
    const owner = await createUser("owner", { adminNote: "private" });
    const user = await createUser("user");

    for (const actor of [owner, user]) {
      const res = await request(app)
        .get("/api/auth/owners")
        .set("Authorization", `Bearer ${makeToken(actor)}`);

      expect(res.status).toBe(403);
    }
  });

  it("keeps balance out of the owners list on purpose", async () => {
    const admin = await createUser("admin");
    await createUser("owner", { balance: 500 });

    const res = await request(app)
      .get("/api/auth/owners")
      .set("Authorization", `Bearer ${makeToken(admin)}`);

    // Owners page ရဲ့ Amount ကော်လံက $— အဖြစ် သေချာထားပြီး — balance ပါရင်
    // ဒီ test ဖောက်ပြန်, မပါရင် owner ဆီ ကံတရား ငွေ leakage မရှိ။
    expect(res.body.owners[0].balance).toBeUndefined();
  });

  it("rejects duplicate phone when creating owner", async () => {
    const admin = await createUser("admin");
    await createUser("user", { phone: "09555555555" });

    const res = await request(app)
      .post("/api/auth/owners")
      .set("Authorization", `Bearer ${makeToken(admin)}`)
      .send({ name: "Dup", phone: "09555555555", password: "password123" });

    expect(res.status).toBe(409);
  });
});

describe("Hierarchical invite registration", () => {
  it("owner invite code creates user under that owner", async () => {
    const owner = await createUser("owner", { ownerInviteCode: "MYOWN123" });

    const res = await request(app).post("/api/auth/register").send({
      name: "New User",
      phone: "09123456789",
      password: "password123",
      invitationCode: "SOMECODE",
      referredByCode: "MYOWN123",
    });

    expect(res.status).toBe(201);
    expect(res.body.user.ownerId).toBe(owner._id.toString());
  });

  it("user-to-user invite keeps user under same owner", async () => {
    const owner = await createUser("owner", { ownerInviteCode: "OWNX999" });
    const userA = await createUser("user", { ownerId: owner._id });

    // User A invites User B using A's invitation code
    const res = await request(app).post("/api/auth/register").send({
      name: "User B",
      phone: "09987654321",
      password: "password123",
      invitationCode: "SOMECODE",
      referredByCode: userA.invitationCode,
    });

    expect(res.status).toBe(201);
    // B belongs to the OWNER, not to userA directly
    expect(res.body.user.ownerId).toBe(owner._id.toString());
  });

  it("invalid invite code is rejected", async () => {
    const res = await request(app).post("/api/auth/register").send({
      name: "Bad",
      phone: "09111111111",
      password: "password123",
      invitationCode: "SOMECODE",
      referredByCode: "INVALIDCODE",
    });

    expect(res.status).toBe(400);
  });

  it("master invitation code without referredByCode still works", async () => {
    const res = await request(app).post("/api/auth/register").send({
      name: "Master User",
      phone: "09123456789",
      password: "password123",
      invitationCode: MASTER_CODE,
    });

    expect(res.status).toBe(201);
    expect(res.body.user.ownerId).toBeNull();
  });

  it("wrong master code without referredByCode is rejected", async () => {
    const res = await request(app).post("/api/auth/register").send({
      name: "Wrong Code",
      phone: "09123456789",
      password: "password123",
      invitationCode: "WRONGCODE",
    });

    expect(res.status).toBe(400);
  });

  it("user invitation code in invitationCode field registers under same owner", async () => {
    const owner = await createUser("owner", { ownerInviteCode: "OWNY777" });
    const userA = await createUser("user", { ownerId: owner._id });

    const res = await request(app).post("/api/auth/register").send({
      name: "Invited B",
      phone: "09654321098",
      password: "password123",
      invitationCode: userA.invitationCode,
    });

    expect(res.status).toBe(201);
    expect(res.body.user.ownerId).toBe(owner._id.toString());
    const created = await User.findOne({ phone: "09654321098" });
    expect(created.referredByCode).toBe(userA.invitationCode);
  });

  it("owner invite code in invitationCode field registers under owner", async () => {
    const owner = await createUser("owner", { ownerInviteCode: "OWNZ888" });

    const res = await request(app).post("/api/auth/register").send({
      name: "Owner Invited",
      phone: "09654321097",
      password: "password123",
      invitationCode: "OWNZ888",
    });

    expect(res.status).toBe(201);
    expect(res.body.user.ownerId).toBe(owner._id.toString());
  });

  it("unknown code in invitationCode field is still rejected", async () => {
    const res = await request(app).post("/api/auth/register").send({
      name: "Ghost Code",
      phone: "09654321096",
      password: "password123",
      invitationCode: "GHOST999",
    });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Invalid invitation code");
  });

  it("owner registering with their own code puts them under themselves? no — owner invites create users", async () => {
    const owner = await createUser("owner", { ownerInviteCode: "SELFCODE" });

    const res = await request(app).post("/api/auth/register").send({
      name: "Under Self",
      phone: "09777777777",
      password: "password123",
      invitationCode: "SOMECODE",
      referredByCode: "SELFCODE",
    });

    expect(res.status).toBe(201);
    expect(res.body.user.ownerId).toBe(owner._id.toString());
    expect(res.body.user.role).toBe("user");
  });

  it("registers successfully without confirmPassword", async () => {
    const res = await request(app).post("/api/auth/register").send({
      name: "No Confirm",
      phone: "09123456789",
      password: "password123",
      invitationCode: MASTER_CODE,
    });

    expect(res.status).toBe(201);
  });
});

describe("Owner middleware access", () => {
  it("owner cannot access the support inbox", async () => {
    const owner = await createUser("owner");

    const res = await request(app)
      .get("/api/support/admin/conversations")
      .set("Authorization", `Bearer ${makeToken(owner)}`);

    expect(res.status).toBe(403);
  });

  it("regular user cannot access owner routes", async () => {
    const user = await createUser("user");

    const res = await request(app)
      .get("/api/support/admin/conversations")
      .set("Authorization", `Bearer ${makeToken(user)}`);

    expect(res.status).toBe(403);
  });

  it("admin can access the support inbox", async () => {
    const admin = await createUser("admin");

    const res = await request(app)
      .get("/api/support/admin/conversations")
      .set("Authorization", `Bearer ${makeToken(admin)}`);

    expect(res.status).toBe(200);
  });
});

// Support inbox က admin သီးသန့် — owner က သူ့ downline user ရဲ့ ticket
// တောင် မဖတ်/မဖြေ/မပိတ်ရ။ ၆ ခုလုံး gate မှာပဲ ရပ်တယ်။
describe("Owner is refused every support inbox verb", () => {
  async function seed() {
    const owner = await createUser("owner", { ownerInviteCode: "OSUPP" });
    const customer = await createUser("user", { ownerId: owner._id });
    const conv = await Conversation.create({
      userId: customer._id,
      ownerId: owner._id,
    });

    return { owner, conv };
  }

  it.each([
    ["get", "/api/support/admin/conversations"],
    ["get", "/api/support/admin/conversations/:id"],
    ["post", "/api/support/admin/conversations/:id/messages"],
    ["post", "/api/support/admin/conversations/:id/close"],
    ["post", "/api/support/admin/conversations/:id/reopen"],
    ["post", "/api/support/admin/conversations/:id/read"],
  ])("refuses an owner on %s %s", async (method, template) => {
    const { owner, conv } = await seed();

    const res = await request(app)[method](template.replace(":id", conv._id))
      .set("Authorization", `Bearer ${makeToken(owner)}`)
      .send({ body: "hello", subject: "hello" });

    expect(res.status).toBe(403);
  });

  it("leaves the ticket open and unassigned when an owner tries to close it", async () => {
    const { owner, conv } = await seed();

    await request(app)
      .post(`/api/support/admin/conversations/${conv._id}/close`)
      .set("Authorization", `Bearer ${makeToken(owner)}`)
      .send({});

    const after = await Conversation.findById(conv._id);
    expect(after.status).toBe("open");
    expect(after.closedBy).toBeNull();
  });
});

describe("Customer service: user to owner routing", () => {
  it("conversation created by user carries ownerId", async () => {
    const owner = await createUser("owner", { ownerInviteCode: "CSOWNER" });
    const user = await createUser("user", { ownerId: owner._id });

    const res = await request(app)
      .post("/api/support/conversations")
      .set("Authorization", `Bearer ${makeToken(user)}`)
      .send({ subject: "Help" });

    expect(res.status).toBe(201);
    expect(res.body.conversation.ownerId).toBe(owner._id.toString());
    expect(res.body.conversation.userId).toBe(user._id.toString());
  });

  it("each downline ticket keeps its ownerId for the admin inbox", async () => {
    const ownerA = await createUser("owner", { ownerInviteCode: "OWNA1" });
    const ownerB = await createUser("owner", { ownerInviteCode: "OWNB1" });
    const userA = await createUser("user", { ownerId: ownerA._id });
    const userB = await createUser("user", { ownerId: ownerB._id });

    await request(app)
      .post("/api/support/conversations")
      .set("Authorization", `Bearer ${makeToken(userA)}`)
      .send({ subject: "A's issue" });

    await request(app)
      .post("/api/support/conversations")
      .set("Authorization", `Bearer ${makeToken(userB)}`)
      .send({ subject: "B's issue" });

    const admin = await createUser("admin");
    const res = await request(app)
      .get("/api/support/admin/conversations")
      .set("Authorization", `Bearer ${makeToken(admin)}`);

    expect(res.status).toBe(200);
    expect(res.body.conversations).toHaveLength(2);
    expect(
      res.body.conversations.map((c) => c.ownerId._id.toString()).sort(),
    ).toEqual([ownerA._id.toString(), ownerB._id.toString()].sort());
  });

  it("admin sees all conversations", async () => {
    const owner = await createUser("owner", { ownerInviteCode: "OVW1" });
    const user = await createUser("user", { ownerId: owner._id });
    await Conversation.create({ guestId: "guest-x" });

    await request(app)
      .post("/api/support/conversations")
      .set("Authorization", `Bearer ${makeToken(user)}`)
      .send({ subject: "User issue" });

    const admin = await createUser("admin");
    const res = await request(app)
      .get("/api/support/admin/conversations")
      .set("Authorization", `Bearer ${makeToken(admin)}`);

    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
  });

  it("refuses an owner on another owner's conversation detail", async () => {
    const ownerA = await createUser("owner", { ownerInviteCode: "OWNA2" });
    const ownerB = await createUser("owner", { ownerInviteCode: "OWNB2" });
    const userA = await createUser("user", { ownerId: ownerA._id });

    const start = await request(app)
      .post("/api/support/conversations")
      .set("Authorization", `Bearer ${makeToken(userA)}`)
      .send({});
    const convId = start.body.conversation._id;

    const res = await request(app)
      .get(`/api/support/admin/conversations/${convId}`)
      .set("Authorization", `Bearer ${makeToken(ownerB)}`);

    expect(res.status).toBe(403);
  });

  it("owner cannot reply to their own user's conversation", async () => {
    const owner = await createUser("owner", { ownerInviteCode: "OREPLY" });
    const user = await createUser("user", { ownerId: owner._id });

    const start = await request(app)
      .post("/api/support/conversations")
      .set("Authorization", `Bearer ${makeToken(user)}`)
      .send({});
    const convId = start.body.conversation._id;

    const res = await request(app)
      .post(`/api/support/admin/conversations/${convId}/messages`)
      .set("Authorization", `Bearer ${makeToken(owner)}`)
      .send({ body: "Hello from owner" });

    expect(res.status).toBe(403);
    expect(await Message.countDocuments({ conversationId: convId })).toBe(0);
  });

  it("guest conversations have no ownerId and are visible to admin only", async () => {
    const start = await request(app)
      .post("/api/support/conversations")
      .send({ guestId: "guest-1" });
    expect(start.status).toBe(201);
    expect(start.body.conversation.ownerId).toBeNull();

    const admin = await createUser("admin");
    const asAdmin = await request(app)
      .get("/api/support/admin/conversations")
      .set("Authorization", `Bearer ${makeToken(admin)}`);

    expect(asAdmin.status).toBe(200);
    expect(asAdmin.body.conversations).toHaveLength(1);

    // Owner က inbox ကို ဘာမှ မရောက်တော့ဘူး — guest ticket တော့ မဟုတ်တာက
    // ownerId မရှိတာကို အထက်မှာ ပြပြီး။
    const owner = await createUser("owner", { ownerInviteCode: "GOWN" });
    const asOwner = await request(app)
      .get("/api/support/admin/conversations")
      .set("Authorization", `Bearer ${makeToken(owner)}`);

    expect(asOwner.status).toBe(403);
  });
});
