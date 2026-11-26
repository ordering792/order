// close/reopen က ticket အားလုံးကို ထိတဲ့ write ဖြစ်လို့ route ရဲ့ adminOnly ပေါ်မှာ
// မမူတည်ဘဲ handler ကိုယ်တိုင် role စစ်တယ် — model ကို stub လုပ်ပြီး gate သာ စစ်တယ်။
const mongoose = require("mongoose");
const Conversation = require("../../src/models/Conversation");
const {
  adminCloseConversation,
  adminReopenConversation,
} = require("../../src/controllers/supportController");

function fakeRes() {
  const res = {
    // Express က status() မခေါ်ရင် 200 နဲ့ ပို့တယ် — success လမ်းက res.json() သုံးတယ်။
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

function ticket() {
  return {
    _id: new mongoose.Types.ObjectId(),
    status: "open",
    closedAt: null,
    closedBy: null,
    save: jest.fn(async function save() {
      return this;
    }),
  };
}

function call(handler, role) {
  const conv = ticket();
  Conversation.findById.mockResolvedValue(conv);

  const actor = { _id: new mongoose.Types.ObjectId(), role };
  const req = { params: { id: String(conv._id) }, body: {}, user: actor };
  const res = fakeRes();

  return handler(req, res).then(() => ({ res, conv, actor }));
}

beforeEach(() => {
  jest.spyOn(Conversation, "findById").mockResolvedValue(null);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("support close/reopen staff gate", () => {
  it.each([
    ["close", adminCloseConversation],
    ["reopen", adminReopenConversation],
  ])("refuses an owner on %s before reading the ticket", async (_label, handler) => {
    const { res, conv } = await call(handler, "owner");

    expect(res.statusCode).toBe(403);
    expect(Conversation.findById).not.toHaveBeenCalled();
    expect(conv.status).toBe("open");
    expect(conv.save).not.toHaveBeenCalled();
  });

  it.each([
    ["close", adminCloseConversation],
    ["reopen", adminReopenConversation],
  ])("refuses a customer token on %s", async (_label, handler) => {
    const { res } = await call(handler, "user");

    expect(res.statusCode).toBe(403);
    expect(Conversation.findById).not.toHaveBeenCalled();
  });

  it("admin closes the ticket and stamps who did it", async () => {
    const { res, conv, actor } = await call(adminCloseConversation, "admin");

    expect(res.statusCode).toBe(200);
    expect(conv.status).toBe("closed");
    expect(conv.closedBy).toEqual(actor._id);
    expect(conv.save).toHaveBeenCalledTimes(1);
  });

  it("admin reopens a closed ticket", async () => {
    const { res, conv } = await call(adminReopenConversation, "admin");

    expect(res.statusCode).toBe(200);
    expect(conv.status).toBe("open");
    expect(conv.closedAt).toBeNull();
    expect(conv.save).toHaveBeenCalledTimes(1);
  });
});
