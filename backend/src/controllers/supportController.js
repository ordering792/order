const { z } = require("zod");
const mongoose = require("mongoose");
const Conversation = require("../models/Conversation");
const Message = require("../models/Message");
const User = require("../models/User");
const asyncHandler = require("../utils/asyncHandler");
const { escapeRegExp } = require("../utils/regex");
const { emitToConversation, emitToAdmins } = require("../socket");
const { planAutoReplies } = require("../services/supportAutoReply");

const startConversationSchema = z.object({
  subject: z.string().min(1).max(200).optional(),
  guestId: z.string().min(1).max(64).optional(),
});

const sendMessageSchema = z.object({
  body: z.string().min(1).max(5000),
});

const listQuerySchema = z.object({
  status: z.enum(["open", "closed"]).optional(),
  search: z.string().max(200).optional(),
  // Support list ရှိ All / Users / Guests tab သည် identity အမျိုးအစားကို
  // ရွေးတာ — guest conversation မှာ userId=null၊ အကောင့်ဖောက်ပြီးသူမှာ guestId=null။
  participant: z.enum(["all", "users", "guests"]).default("all"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const SEARCH_USER_ID_CAP = 200;

// Admin list မှာ customer identity (name / phone / guestId) နဲ့ ရှာခွင့်ပေးတာ။
// userId က populate လုပ်ထားတဲ့ ref ဖြစ်လို့ Mongo ကို $regex တိုက်ရိုက်မရ —
// အမည်/ဖုန်း ကိုက်တဲ့ user id တွေကို အရင်ရှာပြီး conversation filter ထဲ ထည့်တယ်။
// Cap မထားရင် ရှာမှုတစ်ခုက conversation count query ကို heavy ဖြစ်စေမယ်။
async function buildSearchOr(search) {
  const rx = new RegExp(escapeRegExp(search), "i");
  const or = [
    { subject: rx },
    { lastMessagePreview: rx },
    { guestId: rx },
  ];

  const matchedUsers = await User.find({ $or: [{ name: rx }, { phone: rx }] })
    .select("_id")
    .limit(SEARCH_USER_ID_CAP)
    .lean();

  if (matchedUsers.length > 0) {
    or.push({ userId: { $in: matchedUsers.map((user) => user._id) } });
  }

  return or;
}

function customerFilter(customer, id) {
  return customer.userId
    ? { _id: id, userId: customer.userId }
    : { _id: id, guestId: customer.guestId };
}

async function updateLastMessage(conversation, message) {
  const preview =
    message.body.length > 200
      ? `${message.body.slice(0, 200)}...`
      : message.body;

  if (message.senderType === "admin") {
    conversation.unreadByCustomer = true;
    conversation.unreadByAdmin = false;
  } else {
    conversation.unreadByAdmin = true;
    conversation.unreadByCustomer = false;
  }

  conversation.lastMessageAt = message.createdAt;
  conversation.lastMessagePreview = preview;
  conversation.lastMessageSender = message.senderType;
  await conversation.save();
}

exports.startConversation = asyncHandler(async (req, res) => {
  const parsed = startConversationSchema.safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({
      message: "Validation failed",
      errors: parsed.error.issues,
    });
  }

  const { subject } = parsed.data;

  // Resolve ownerId for registered users
  let ownerId = null;
  if (req.customer.userId) {
    const user = await User.findById(req.customer.userId).select("ownerId");
    ownerId = user?.ownerId || null;
  }

  const conversation = await Conversation.create({
    userId: req.customer.userId || null,
    guestId: req.customer.guestId || null,
    ownerId,
    subject: subject || "General Support",
    status: "open",
    unreadByAdmin: true,
    unreadByCustomer: false,
  });

  emitToAdmins("conversation:new", {
    conversationId: String(conversation._id),
    subject: conversation.subject,
    userId: conversation.userId ? String(conversation.userId) : null,
    guestId: conversation.guestId,
    ownerId: conversation.ownerId ? String(conversation.ownerId) : null,
    createdAt: conversation.createdAt,
  });

  res.status(201).json({ conversation });
});

exports.listMyConversations = asyncHandler(async (req, res) => {
  const filter = req.customer.userId
    ? { userId: req.customer.userId }
    : { guestId: req.customer.guestId };

  const conversations = await Conversation.find(filter)
    .sort({
      lastMessageAt: -1,
      createdAt: -1,
    })
    .lean();

  res.json({ conversations });
});

exports.getConversation = asyncHandler(async (req, res) => {
  const { id } = req.params;

  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ message: "Invalid conversation ID" });
  }

  const conversation = await Conversation.findOne(
    customerFilter(req.customer, id),
  );

  if (!conversation) {
    return res.status(404).json({ message: "Conversation not found" });
  }

  const messages = await Message.find({ conversationId: conversation._id })
    // createdAt မိနစ်အတွင်း same ms တူရင် _id (ObjectId timestamp) နဲ့
    // ဆက်စစ်ပြီး — auto reply က user စာအောက်မှာ ဆက်နေအောင်။
    .sort({ createdAt: 1, _id: 1 })
    .limit(200)
    .lean();

  res.json({ conversation, messages });
});

exports.sendMessage = asyncHandler(async (req, res) => {
  const { id } = req.params;

  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ message: "Invalid conversation ID" });
  }

  const parsed = sendMessageSchema.safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({
      message: "Validation failed",
      errors: parsed.error.issues,
    });
  }

  const conversation = await Conversation.findOne(
    customerFilter(req.customer, id),
  );

  if (!conversation) {
    return res.status(404).json({ message: "Conversation not found" });
  }

  if (conversation.status === "closed") {
    return res.status(409).json({ message: "Conversation is closed" });
  }

  const message = await Message.create({
    conversationId: conversation._id,
    senderType: "customer",
    userId: req.customer.userId || null,
    guestId: req.customer.guestId || null,
    body: parsed.data.body,
  });

  await updateLastMessage(conversation, message);

  emitToConversation(conversation._id, "message:new", {
    conversationId: String(conversation._id),
    message: {
      _id: message._id,
      senderType: message.senderType,
      body: message.body,
      createdAt: message.createdAt,
    },
  });

  emitToAdmins("conversation:updated", {
    conversationId: String(conversation._id),
    lastMessagePreview: conversation.lastMessagePreview,
    lastMessageAt: conversation.lastMessageAt,
    unreadByAdmin: conversation.unreadByAdmin,
  });

  // Auto reply က customer message event အပြီးမှာပဲ ထုတ်တယ် — frontend က
  // ပထမဆုံး message:new ကို optimistic temp bubble နဲ့ အစားထိုးနေလို့၊
  // greeting ကို အရင်ထုတ်ရင် user ရဲ့ စာပျောက်မယ်။
  const planned = await planAutoReplies({
    conversation,
    body: parsed.data.body,
    userId: req.customer.userId || null,
    guestId: req.customer.guestId || null,
  });

  const autoReplies = [];

  for (const reply of planned) {
    const autoMessage = await Message.create({
      conversationId: conversation._id,
      senderType: "admin",
      // Greeting ရဲ့ သက်တမ်း-flag lookup က ဒီ identity field ၂ ခုကိုပဲ အားထားတယ်။
      userId: req.customer.userId || null,
      guestId: req.customer.guestId || null,
      body: reply.body,
      autoKind: reply.autoKind,
      autoKey: reply.autoKey,
    });

    // updateLastMessage ကို မခေါ်ဘူး — human CS မဖတ်ရသေးတဲ့ မေးခွန်းကို
    // "ဖတ်ပြီး" မမှတ်စေချင်၊ admin list preview မှာလည်း မေးခွန်းပဲ ဆက်ပေါ်ချင်။
    autoReplies.push(autoMessage);

    emitToConversation(conversation._id, "message:new", {
      conversationId: String(conversation._id),
      message: {
        _id: autoMessage._id,
        senderType: autoMessage.senderType,
        body: autoMessage.body,
        createdAt: autoMessage.createdAt,
      },
    });
  }

  res.status(201).json({ message, autoReplies });
});

exports.closeConversation = asyncHandler(async (req, res) => {
  const { id } = req.params;

  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ message: "Invalid conversation ID" });
  }

  const conversation = await Conversation.findOne(
    customerFilter(req.customer, id),
  );

  if (!conversation) {
    return res.status(404).json({ message: "Conversation not found" });
  }

  conversation.status = "closed";
  conversation.closedAt = new Date();
  conversation.closedBy = req.customer.userId || null;
  await conversation.save();

  emitToConversation(conversation._id, "conversation:closed", {
    conversationId: String(conversation._id),
  });

  emitToAdmins("conversation:updated", {
    conversationId: String(conversation._id),
    status: "closed",
  });

  res.json({ conversation });
});

// Owner ဆီ ရောက်တဲ့ ticket နှစ်မျိုး — (၁) ကိုယ့် downline user လျှောက်ထားတဲ့ ticket,
// (၂) owner မယူရသေးတဲ့ guest ticket။ admin က အားလုံးမြင်တယ်။
// guest ကို ownerId ဗလာနဲ့ မခွဲဘူး: upline မရှိတဲ့ registered user ticket တွေ
// owner အားလုံး ဆီ ရောက်သွားမှာ စိုးလို့ account မရှိတဲ့ ticket လို့ပဲ သတ်မှတ်တယ်။
function ownerIdOf(conversation) {
  const ref = conversation.ownerId;
  return ref ? ref._id || ref : null;
}

function isOwnerTicket(conversation, actorId) {
  const owner = ownerIdOf(conversation);
  if (owner && owner.equals(actorId)) return true;
  return Boolean(conversation.guestId) && !owner;
}

exports.adminListConversations = asyncHandler(async (req, res) => {
  const parsed = listQuerySchema.safeParse(req.query);

  if (!parsed.success) {
    return res.status(400).json({
      message: "Validation failed",
      errors: parsed.error.issues,
    });
  }

  const { status, search, participant, page, limit } = parsed.data;
  const filter = {};
  // Tab count မှာ search ကို မထည့်ဘူး — စာရိုက်နေစဉ် ဂဏန်းပြောင်းသွားရင်
  // admin က ဘာမှမသိလာသလို, regex count ၃ ခါ စာအမြဲထည့်ရတဲ့ ကုန်ကျစရိတ်ရယ်။
  const scopeFilter = {};

  if (status) {
    filter.status = status;
    scopeFilter.status = status;
  }
  if (search) filter.$or = await buildSearchOr(search);

  // Owner ticket scope — admin က ဘာတစ်ခုမှ မချိန်ဘဲ အားလုံးမြင်တယ်။
  if (req.user.role === "owner") {
    const scope = [
      { ownerId: req.user._id },
      { guestId: { $ne: null }, ownerId: null },
    ];
    // search က filter.$or ကို ယူထားလို့ scope ကို $and ထဲ ခွဲထည့်တယ် —
    // မဟုတ်ရင် ရှာမှုနဲ့ downline filter တစ်ခုနဲ့တစ်ခု ဖိသွားမယ်။
    filter.$and = [{ $or: scope }];
    scopeFilter.$and = [{ $or: scope }];
  }

  if (participant === "users") filter.userId = { $ne: null };
  if (participant === "guests") filter.guestId = { $ne: null };

  const [total, tabRows, conversations] = await Promise.all([
    Conversation.countDocuments(filter),
    Conversation.aggregate([
      { $match: scopeFilter },
      {
        $group: {
          _id: null,
          all: { $sum: 1 },
          users: { $sum: { $cond: [{ $ne: ["$userId", null] }, 1, 0] } },
          guests: { $sum: { $cond: [{ $ne: ["$guestId", null] }, 1, 0] } },
        },
      },
    ]),
    Conversation.find(filter)
      .populate("userId", "name phone")
      .populate("ownerId", "name phone")
      .sort({ lastMessageAt: -1, createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
  ]);

  const tabRow = tabRows[0];
  const counts = {
    all: tabRow?.all ?? 0,
    users: tabRow?.users ?? 0,
    guests: tabRow?.guests ?? 0,
  };

  // Admin မဖတ်ရသေးတဲ့ customer စာ အရေအတွက် — message တစ်ခုချင်း readAt
  // ကို ကြည့်တာ။ countDocuments per conversation (N+1) အစား aggregate တစ်ခုတည်း။
  const unreadRows = await Message.aggregate([
    {
      $match: {
        conversationId: { $in: conversations.map((c) => c._id) },
        senderType: "customer",
        readAt: null,
      },
    },
    { $group: { _id: "$conversationId", unread: { $sum: 1 } } },
  ]);
  const unreadById = new Map(
    unreadRows.map((row) => [String(row._id), row.unread]),
  );

  res.json({
    conversations: conversations.map((c) => ({
      ...c,
      unreadCountByAdmin: unreadById.get(String(c._id)) ?? 0,
    })),
    total,
    page,
    limit,
    counts,
  });
});

exports.adminGetConversation = asyncHandler(async (req, res) => {
  const { id } = req.params;

  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ message: "Invalid conversation ID" });
  }

  const conversation = await Conversation.findById(id)
    .populate("userId", "name phone")
    .populate("ownerId", "name phone");

  if (!conversation) {
    return res.status(404).json({ message: "Conversation not found" });
  }

  // Owner က ကိုယ့် downline ticket နဲ့ owner မယူရသေးတဲ့ guest ticket ကို ဖတ်ခွင့်ရှိ။
  if (req.user.role === "owner" && !isOwnerTicket(conversation, req.user._id)) {
    return res.status(404).json({ message: "Conversation not found" });
  }

  const messages = await Message.find({ conversationId: conversation._id })
    // createdAt မိနစ်အတွင်း same ms တူရင် _id (ObjectId timestamp) နဲ့
    // ဆက်စစ်ပြီး — auto reply က user စာအောက်မှာ ဆက်နေအောင်။
    .sort({ createdAt: 1, _id: 1 })
    .limit(200)
    .lean();

  res.json({ conversation, messages });
});

exports.adminSendMessage = asyncHandler(async (req, res) => {
  const { id } = req.params;

  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ message: "Invalid conversation ID" });
  }

  const parsed = sendMessageSchema.safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({
      message: "Validation failed",
      errors: parsed.error.issues,
    });
  }

  const conversation = await Conversation.findById(id);

  if (!conversation) {
    return res.status(404).json({ message: "Conversation not found" });
  }

  // Owner က ကိုယ့် downline ticket နဲ့ owner မယူရသေးတဲ့ guest ticket မှာ ဖြေခွင့်ရှိ။
  if (req.user.role === "owner") {
    if (!isOwnerTicket(conversation, req.user._id)) {
      return res.status(404).json({ message: "Conversation not found" });
    }

    // guest ticket တစ်ခုကို owner အားလုံး မြင်နေချိန် — reply ပို့တဲ့အခါမှ
    // upline ကို ရိုက်ထည့်၊ ကျန် owner တွေဆီကနေ အလိုအလျောက် ပျောက်သွားအောင်။
    // updateLastMessage က အောက်မှာ save လုပ်လို့ field တင်ရုံပဲ။
    if (!conversation.ownerId && conversation.guestId) {
      conversation.ownerId = req.user._id;
    }
  }

  if (conversation.status === "closed") {
    return res.status(409).json({ message: "Conversation is closed" });
  }

  const message = await Message.create({
    conversationId: conversation._id,
    senderType: "admin",
    userId: req.user._id,
    body: parsed.data.body,
  });

  await updateLastMessage(conversation, message);

  emitToConversation(conversation._id, "message:new", {
    conversationId: String(conversation._id),
    message: {
      _id: message._id,
      senderType: message.senderType,
      body: message.body,
      createdAt: message.createdAt,
    },
  });

  emitToAdmins("conversation:updated", {
    conversationId: String(conversation._id),
    lastMessagePreview: conversation.lastMessagePreview,
    lastMessageAt: conversation.lastMessageAt,
    unreadByAdmin: conversation.unreadByAdmin,
  });

  res.status(201).json({ message });
});

exports.adminCloseConversation = asyncHandler(async (req, res) => {
  const { id } = req.params;

  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ message: "Invalid conversation ID" });
  }

  const conversation = await Conversation.findById(id);

  if (!conversation) {
    return res.status(404).json({ message: "Conversation not found" });
  }

  // id တစ်ခုတည်းနဲ့ ဘယ် ticket မဆို ပိတ်လို့ရတဲ့ အခေါင်း — owner က ကိုယ့်
  // scope ထဲက ticket ကိုပဲ အဆုံးသတ်ခွင့်ရှိတယ်။
  if (req.user.role === "owner" && !isOwnerTicket(conversation, req.user._id)) {
    return res.status(404).json({ message: "Conversation not found" });
  }

  conversation.status = "closed";
  conversation.closedAt = new Date();
  conversation.closedBy = req.user._id;
  await conversation.save();

  emitToConversation(conversation._id, "conversation:closed", {
    conversationId: String(conversation._id),
  });

  emitToAdmins("conversation:updated", {
    conversationId: String(conversation._id),
    status: "closed",
  });

  res.json({ conversation });
});

exports.adminReopenConversation = asyncHandler(async (req, res) => {
  const { id } = req.params;

  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ message: "Invalid conversation ID" });
  }

  const conversation = await Conversation.findById(id);

  if (!conversation) {
    return res.status(404).json({ message: "Conversation not found" });
  }

  // ပြန်ဖွင့်တာက ပိတ်တာထက် ပိုဆိုး — owner မဟုတ်တဲ့ ticket ပြန်ဖွင့်ရင် customer
  // ဆီ "အဖြေလာပြီ" လို့ အလကား မီးတက်တယ်။ close နဲ့ တစ်ပုံစံတည်း scope စစ်။
  if (req.user.role === "owner" && !isOwnerTicket(conversation, req.user._id)) {
    return res.status(404).json({ message: "Conversation not found" });
  }

  conversation.status = "open";
  conversation.closedAt = null;
  conversation.closedBy = null;
  await conversation.save();

  emitToConversation(conversation._id, "conversation:reopened", {
    conversationId: String(conversation._id),
  });

  emitToAdmins("conversation:updated", {
    conversationId: String(conversation._id),
    status: "open",
  });

  res.json({ conversation });
});

// ပြန်လို့မရတဲ့ ဖျက်မှု — Message တွေပါ တစ်ပါတည်း ပျောက်တယ်။ Route မှာ
// adminOnly တန်းထားလို့ ဒီနေရာမှာ owner branch ထပ်စစ်စရာ မလိုဘူး။
exports.adminDeleteConversation = asyncHandler(async (req, res) => {
  const { id } = req.params;

  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ message: "Invalid conversation ID" });
  }

  const conversation = await Conversation.findById(id);

  if (!conversation) {
    return res.status(404).json({ message: "Conversation not found" });
  }

  await Message.deleteMany({ conversationId: conversation._id });
  await conversation.deleteOne();

  emitToAdmins("conversation:deleted", {
    conversationId: String(conversation._id),
  });

  res.json({ message: "Conversation deleted" });
});

exports.adminMarkRead = asyncHandler(async (req, res) => {
  const { id } = req.params;

  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ message: "Invalid conversation ID" });
  }

  const conversation = await Conversation.findById(id);

  if (!conversation) {
    return res.status(404).json({ message: "Conversation not found" });
  }

  // Owner က ကိုယ့် ticket နဲ့ ကိုယ့်ဆီရောက်နေတဲ့ guest ticket ကိုပဲ "ဖတ်ပြီး"
  // လက်မှတ်ရေးခွင့်ရှိတယ် — adminGetConversation နဲ့ တစ်ပြေးညီ scope။
  if (req.user.role === "owner" && !isOwnerTicket(conversation, req.user._id)) {
    return res.status(404).json({ message: "Conversation not found" });
  }

  conversation.unreadByAdmin = false;
  await conversation.save();

  await Message.updateMany(
    { conversationId: conversation._id, senderType: "customer", readAt: null },
    { readAt: new Date() },
  );

  res.json({ conversation });
});

exports.getOnlineStatus = asyncHandler(async (req, res) => {
  const { onlineUsers, onlineGuests } = require("../socket");

  res.json({
    totalOnline: onlineUsers.size + onlineGuests.size,
    onlineUsers: Array.from(onlineUsers.keys()),
    onlineGuests: Array.from(onlineGuests.keys()),
  });
});
