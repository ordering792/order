// PATCH /api/admin/users/:id/phone ရဲ့ decision branches (format, owner scope,
// duplicate, tokenVersion) — model ကို stub လုပ်ပြီး အခုပဲ run တယ်။ integration
// (admin.test.js) က local mongod binary ရတဲ့အခါ duplicate index အထိ စစ်တယ်။
const mongoose = require("mongoose");
const User = require("../../src/models/User");
const { updateUserPhone } = require("../../src/controllers/adminController");

function fakeRes() {
  const res = {
    // Express က status() မခေါ်ရင် 200 နဲ့ ပို့တယ် — success လမ်းက res.json() ခုတ်ထွက်တယ်။
    statusCode: 200,
    body: null,
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(payload) {
      res.body = payload;
      return res;
    },
  };

  return res;
}

function account(role, overrides = {}) {
  return {
    _id: new mongoose.Types.ObjectId(),
    role,
    phone: `09${Math.floor(Math.random() * 100000000)
      .toString()
      .padStart(8, "0")}`,
    tokenVersion: 0,
    save: jest.fn(async function save() {
      return this;
    }),
    ...overrides,
  };
}

function call(actor, body, targetId) {
  const req = { params: { id: targetId }, body, user: actor };
  const res = fakeRes();

  return updateUserPhone(req, res).then(() => res);
}

let target;

// User.findOne({..}).select("_id").lean() — chain ပုံစံအတိုင်း stub။
function clashQuery(hit) {
  const chain = {
    select: () => chain,
    lean: async () => hit,
  };

  return chain;
}

beforeEach(() => {
  target = account("user");
  jest.spyOn(User, "findById").mockResolvedValue(target);
  jest.spyOn(User, "findOne").mockImplementation(() => clashQuery(null));
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("PATCH /api/admin/users/:id/phone", () => {
  it("stores the normalised number without touching the session", async () => {
    const admin = account("admin");

    const res = await call(admin, { phone: " 09 1234 5678 " }, String(target._id));

    expect(res.statusCode).toBe(200);
    expect(res.body.phone).toBe("0912345678");
    expect(target.phone).toBe("0912345678");
    expect(target.save).toHaveBeenCalledTimes(1);
    // နံပါတ်ပြောင်းတာ logout မဖြစ်သင့်ဘူး — tokenVersion မတက်ဘူး။
    expect(target.tokenVersion).toBe(0);
  });

  it("keeps a plus prefix as its own number", async () => {
    const res = await call(
      account("admin"),
      { phone: "+95 9 1234 567" },
      String(target._id),
    );

    expect(res.statusCode).toBe(200);
    expect(target.phone).toBe("+9591234567");
  });

  it("conflicts with another account instead of saving", async () => {
    const holder = account("user");
    User.findOne.mockImplementation(() => clashQuery(holder));

    const res = await call(
      account("admin"),
      { phone: "0912345678" },
      String(target._id),
    );

    expect(res.statusCode).toBe(409);
    expect(res.body.message).toMatch(/already used/i);
    expect(target.phone).not.toBe("0912345678");
    expect(target.save).not.toHaveBeenCalled();
  });

  // ကိုယ့်နံပါတ်အတိုင်း ပို့ရင် ရှာစရာမလိုဘူး — unique check ကို cross-out လုပ်တယ်။
  it("skips the duplicate lookup when the number is unchanged", async () => {
    target.phone = "0912345678";

    const res = await call(
      account("admin"),
      { phone: "09-1234-5678" },
      String(target._id),
    );

    expect(res.statusCode).toBe(200);
    expect(User.findOne).not.toHaveBeenCalled();
    expect(target.save).not.toHaveBeenCalled();
  });

  it.each([
    ["letters", "abcde", /invalid phone/i],
    ["short", "123", /validation failed/i],
    ["too long", "123456789012345678901", /validation failed/i],
  ])("rejects a %s number before touching the database", async (_label, phone, message) => {
    const res = await call(account("admin"), { phone }, String(target._id));

    expect(res.statusCode).toBe(400);
    expect(res.body.message).toMatch(message);
    expect(User.findById).not.toHaveBeenCalled();
    expect(target.save).not.toHaveBeenCalled();
  });

  it("refuses an invalid object id and a missing user", async () => {
    const admin = account("admin");

    const malformed = await call(admin, { phone: "0912345678" }, "not-an-id");
    expect(malformed.statusCode).toBe(400);
    expect(User.findById).not.toHaveBeenCalled();

    User.findById.mockResolvedValueOnce(null);
    const missing = await call(admin, { phone: "0912345678" }, String(new mongoose.Types.ObjectId()));
    expect(missing.statusCode).toBe(404);
  });

  it("keeps an admin row off limits for every actor", async () => {
    const peer = account("admin");
    User.findById.mockResolvedValue(peer);

    const byAdmin = await call(account("admin"), { phone: "0912345678" }, String(peer._id));
    expect(byAdmin.statusCode).toBe(403);

    const byOwner = await call(account("owner"), { phone: "0912345678" }, String(peer._id));
    expect(byOwner.statusCode).toBe(403);
    expect(peer.save).not.toHaveBeenCalled();
  });

  it("holds an owner to his own downline user", async () => {
    const owner = account("owner");
    const other = account("owner");

    const theirs = account("user", { ownerId: other._id });
    User.findById.mockResolvedValue(theirs);
    expect(
      (await call(owner, { phone: "0912345678" }, String(theirs._id))).statusCode,
    ).toBe(403);
    expect(theirs.save).not.toHaveBeenCalled();

    const orphan = account("user");
    User.findById.mockResolvedValue(orphan);
    expect(
      (await call(owner, { phone: "0912345678" }, String(orphan._id))).statusCode,
    ).toBe(403);

    const himself = account("owner");
    User.findById.mockResolvedValue(himself);
    expect(
      (await call(owner, { phone: "0912345678" }, String(himself._id))).statusCode,
    ).toBe(403);

    const mine = account("user", { ownerId: owner._id });
    User.findById.mockResolvedValue(mine);
    expect(
      (await call(owner, { phone: "0912345678" }, String(mine._id))).statusCode,
    ).toBe(200);
    expect(mine.phone).toBe("0912345678");
  });
});
