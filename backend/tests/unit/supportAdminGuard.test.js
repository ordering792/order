const mongoose = require("mongoose");
const Conversation = require("../../src/models/Conversation");
const controller = require("../../src/controllers/supportController");

// DB မလို: handler ကိုယ်တိုင် ခေါ်ပြီး owner scope စစ်တာ အတည်ပြုတယ်။
// close/reopen က ticket id တစ်ခုတည်းနဲ့ ဘယ် ticket မဆို ထိလို့ အခြား handler
// တွေလို အေးဂျ런트 အစစ်ရှိမရှိ ဒီမှာ သီးသန့် မှတ်ထားတယ်။
function fakeRes() {
  // Express res.statusCode က default 200 — handler က save only ဖြစ်တဲ့ path မှာ
  // status တစ်ခုမှ မချိန်, ဒါကြောင့် 200 ကို default လို့ ယူထား။
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

function ticket({ guestId = null, ownerId = null, status = "open" } = {}) {
  return {
    _id: new mongoose.Types.ObjectId(),
    guestId,
    ownerId,
    userId: guestId ? null : new mongoose.Types.ObjectId(),
    status,
    closedAt: null,
    closedBy: null,
    save: jest.fn(async function save() {
      return this;
    }),
  };
}

function handlerCall(handler, role, conversation, id, actorId) {
  const actor = { _id: actorId || new mongoose.Types.ObjectId(), role };
  const res = fakeRes();
  Conversation.findById.mockResolvedValue(conversation);

  return handler(
    { params: { id: String(id) }, user: actor },
    res,
    () => {},
  ).then(() => ({ res, actor }));
}

describe("support close/reopen owner scope", () => {
  beforeEach(() => {
    jest.spyOn(Conversation, "findById").mockReset();
  });
  afterEach(() => jest.restoreAllMocks());

  it("refuses an owner closing a ticket that belongs to another owner", async () => {
    const conv = ticket({ ownerId: new mongoose.Types.ObjectId() });
    const { res } = await handlerCall(
      controller.adminCloseConversation,
      "owner",
      conv,
      conv._id,
    );

    expect(res.statusCode).toBe(404);
    expect(conv.save).not.toHaveBeenCalled();
    expect(conv.status).toBe("open");
  });

  it("refuses an owner reopening a registered user ticket with no upline", async () => {
    // ownerId ဗလာ + guest မဟုတ် = upline မရှိတဲ့ account ticket — owner ဆီ မရောက်။
    const conv = ticket({ guestId: null, ownerId: null, status: "closed" });
    const { res } = await handlerCall(
      controller.adminReopenConversation,
      "owner",
      conv,
      conv._id,
    );

    expect(res.statusCode).toBe(404);
    expect(conv.save).not.toHaveBeenCalled();
    expect(conv.status).toBe("closed");
  });

  it("lets an owner close an unclaimed guest ticket and stamps the closer", async () => {
    const conv = ticket({ guestId: "guest-1" });
    const { res, actor } = await handlerCall(
      controller.adminCloseConversation,
      "owner",
      conv,
      conv._id,
    );

    expect(res.statusCode).toBe(200);
    expect(conv.save).toHaveBeenCalledTimes(1);
    expect(conv.status).toBe("closed");
    expect(conv.closedBy.equals(actor._id)).toBe(true);
  });

  it("lets an owner reopen the guest ticket they claimed", async () => {
    const owner = new mongoose.Types.ObjectId();
    const conv = ticket({ guestId: "guest-2", ownerId: owner, status: "closed" });
    const { res } = await handlerCall(
      controller.adminReopenConversation,
      "owner",
      conv,
      conv._id,
      owner,
    );

    expect(res.statusCode).toBe(200);
    expect(conv.status).toBe("open");
    expect(conv.closedAt).toBeNull();
  });

  it("leaves an admin unscoped on both verbs", async () => {
    const conv = ticket({ ownerId: new mongoose.Types.ObjectId() });
    const closed = await handlerCall(
      controller.adminCloseConversation,
      "admin",
      conv,
      conv._id,
    );
    const reopened = await handlerCall(
      controller.adminReopenConversation,
      "admin",
      conv,
      conv._id,
    );

    expect(closed.res.statusCode).toBe(200);
    expect(reopened.res.statusCode).toBe(200);
    expect(conv.save).toHaveBeenCalledTimes(2);
  });

  it("still rejects a malformed id before touching the database", async () => {
    const spy = jest.spyOn(Conversation, "findById");
    const res = fakeRes();

    await controller.adminCloseConversation(
      { params: { id: "not-an-id" }, user: { _id: new mongoose.Types.ObjectId(), role: "owner" } },
      res,
      () => {},
    );

    expect(res.statusCode).toBe(400);
    expect(spy).not.toHaveBeenCalled();
  });
});
