const mongoose = require("mongoose");
const Task = require("../models/Task");
const Product = require("../models/Product");
const Transaction = require("../models/Transaction");
const OrderPlan = require("../models/OrderPlan");
const User = require("../models/User");
const { toCents, decimal } = require("../utils/money");
const {
  projectedBaseCents,
  commissionCents,
  priceRangeForBase,
  selectProductsForRange,
  selectClosestProduct,
} = require("./orderSelection");
const { getPlanById, normalizeLuckyPositions } = require("./orderPlanService");
const { httpError } = require("../utils/httpError");
const { isDuplicateKeyError } = require("../utils/duplicateKey");
const { emitToAdmins } = require("../socket");

// Round base ကို ဆုံးဖြတ်တယ်။ depositTransactionId ပေးရင် deposit အပေါ်
// တွက်မယ် (round ၁ / သီးသန့် deposit ပါတဲ့ plan)၊ မပေးရင် user ရဲ့ လက်ရှိ
// balance ကို base ထားမယ် — deposit အသစ် မလိုဘူး။
async function resolveBaseCents(plan, depositTransactionId, session) {
  if (!depositTransactionId) {
    return { baseCents: await balanceBaseCents(plan, session), depositTx: null };
  }

  const deposit =
    await Transaction.findById(depositTransactionId).session(session);

  if (
    !deposit ||
    deposit.type !== "deposit" ||
    deposit.status !== "accepted" ||
    !deposit.userId.equals(plan.userId)
  ) {
    throw httpError(
      400,
      "An accepted deposit transaction for this user is required",
    );
  }

  const usedElsewhere = await OrderPlan.exists({
    initialDepositTxId: deposit._id,
    _id: { $ne: plan._id },
  }).session(session);

  if (usedElsewhere) {
    throw httpError(409, "Deposit already used for another plan");
  }

  const depositCents = toCents(deposit.amount.toString());

  if (depositCents < 1n) {
    throw httpError(400, "Deposit amount must be positive");
  }

  return { baseCents: depositCents, depositTx: deposit };
}

async function balanceBaseCents(plan, session) {
  // deposit သက်သေ မလိုတော့ဘူး — admin က Users page ကနေ balance ကို credit
  // ရိုက်ရုံနဲ့ plan generate လို့ ရတယ်။ base က balance ဖြစ်တဲ့အတွက် balance = 0
  // ဆိုရင် price band က [0, 0] ဖြစ်သွားလို့ product ရွေးလို့ မရတော့ဘူး — ဒါကြောင့်
  // အနည်းဆုံး 0.01 တော့ လိုအပ်တယ်။
  const user = await User.findById(plan.userId).session(session);

  if (!user) {
    throw httpError(409, "User unavailable");
  }

  const balanceCents = toCents(user.balance.toString());

  if (balanceCents < 1n) {
    throw httpError(
      400,
      "User balance is empty — an accepted deposit or a balance credit is required",
    );
  }

  return balanceCents;
}

async function loadLuckyProducts(plan, session) {
  const luckyProducts = new Map();

  for (const position of plan.luckyPositions) {
    if (!position.productId) {
      // Admin က product မရွေးထားရင် အောက်မှာ deposit အလိုက် အလိုအလျောက် ရွေးမယ်။
      luckyProducts.set(position.orderNumber, null);
      continue;
    }

    const product = await Product.findById(position.productId).session(session);

    if (!product) {
      throw httpError(400, "Lucky product no longer exists");
    }

    luckyProducts.set(position.orderNumber, product);
  }

  return luckyProducts;
}

async function loadProductPool(plan, session, extraExcludedIds = []) {
  const reservedIds = [
    ...plan.luckyPositions.map((position) => position.productId).filter(Boolean),
    ...extraExcludedIds,
  ];

  const candidateDocs = await Product.find(
    reservedIds.length > 0 ? { _id: { $nin: reservedIds } } : {},
  )
    .session(session)
    .sort({ price: 1, _id: 1 });

  const pool = [];

  for (const doc of candidateDocs) {
    try {
      pool.push({
        id: doc._id,
        priceCents: toCents(doc.price.toString()),
        doc,
      });
    } catch {
      // price မရှိတဲ့/မှားတဲ့ product ကို ချန်တယ် — ဒါကြောင့် catalog ထဲက
      // အလိုးလိုးတစ်ခုကပဲ မှားနေရင် generate အားလုံး 500 မဖြစ်ဘူး။
    }
  }

  return pool;
}

function taskDocFor({ plan, orderNumber, product, priceCents, commission, isLuckyOrder }) {
  return {
    userId: plan.userId,
    orderPlanId: plan._id,
    orderNumber,
    productName: product.name,
    productId: product._id,
    imageUrl: product.imageUrl,
    code: product.code || "",
    category: product.category || "",
    usage: product.usage || "",
    description: product.description,
    price: decimal(priceCents),
    commission,
    isLuckyOrder,
    status: "available",
  };
}

function takeLuckyProduct({
  orderNumber,
  luckyProducts,
  pool,
  baseCents,
  requiredDepositCents,
}) {
  const product = luckyProducts.get(orderNumber);

  if (!product) {
    // အလိုအလျောက် ရွေးမယ် — "round base + ဒီ lucky order ရဲ့ requiredDeposit" total နဲ့
    // အနီးစပ်ဆုံး (အပေါ်/အောက် နှစ်ဖက်လုံး) product ကို ယူတယ်။ မရှိရင် ရပ်တယ်။
    const totalCents = baseCents + requiredDepositCents;
    const autoPicked = selectClosestProduct(pool, totalCents);

    if (!autoPicked) {
      throw httpError(
        400,
        `No product is available for lucky order ${orderNumber}`,
      );
    }

    pool.splice(pool.indexOf(autoPicked), 1);

    return { doc: autoPicked.doc, priceCents: autoPicked.priceCents };
  }

  let priceCents;

  try {
    priceCents = toCents(product.price.toString());
  } catch {
    throw httpError(400, "Lucky product has an invalid price");
  }

  // Admin က product ကို ကိုယ်တိုင်ရွေးရင် price-vs-base စစ်ဆေးချက် မလုပ်တော့ဘူး —
  // auto rule က အနီးစပ်ဆုံးကို ရွေးတာမို့ manual override ကို အတင်းမဟန့်တယ်။
  return { doc: product, priceCents };
}

// Match ချိန်မှာ lucky order ရဲ့ product ကို ပြန်ရွေးတယ် — user ရဲ့ latest wallet
// balance (deposit/commission/admin credit ဘာကြောင့်ပဲ ပြောင်းပြောင်း) + အဲဒီ
// order ရဲ့ requiredDeposit = total နဲ့ အနီးစပ်ဆုံး product ကို ယူတယ်။
// အဲဒီ round ရဲ့ တခြား order တွေ မယူထားတဲ့ product တွေထဲကပဲ ရွေးတာမို့ user
// တစ်ယောက်တည်းရဲ့ round ထဲ duplicate မဖြစ်ဘူး။
// Manual override (admin productId)၊ plan position မရှိ၊ သို့မဟုတ် product
// လုံးဝမရှိတဲ့အခါ null ပြန်တယ် — caller က လက်ရှိ product ကိုပဲ ဆက်ထားတယ်။
async function luckyMatchFields(plan, task) {
  if (!plan || !task.isLuckyOrder) {
    return null;
  }

  const position = plan.luckyPositions.find(
    (entry) => entry.orderNumber === task.orderNumber,
  );

  if (!position || position.productId) {
    return null;
  }

  const user = await User.findById(task.userId);

  if (!user) {
    throw httpError(409, "User unavailable");
  }

  const totalCents =
    toCents(user.balance.toString()) +
    toCents(position.requiredDeposit.toString());

  const usedElsewhere = (
    await Task.distinct("productId", {
      orderPlanId: plan._id,
      _id: { $ne: task._id },
    })
  ).filter(Boolean);

  const docs = await Product.find(
    usedElsewhere.length > 0 ? { _id: { $nin: usedElsewhere } } : {},
  );

  const pool = [];

  for (const doc of docs) {
    try {
      pool.push({
        id: doc._id,
        priceCents: toCents(doc.price.toString()),
        doc,
      });
    } catch {
      // price မရှိတဲ့/မှားတဲ့ product ကို ချန်တယ် — generate နဲ့ တူညီတဲ့ ကာကွယ်မှု။
    }
  }

  const picked = selectClosestProduct(pool, totalCents);

  if (!picked || picked.doc._id.equals(task.productId)) {
    return null;
  }

  return {
    productName: picked.doc.name,
    productId: picked.doc._id,
    imageUrl: picked.doc.imageUrl,
    code: picked.doc.code || "",
    category: picked.doc.category || "",
    usage: picked.doc.usage || "",
    description: picked.doc.description,
    price: decimal(picked.priceCents),
  };
}

function buildTaskDocs({
  plan,
  baseCents,
  basePositions,
  luckyByNumber,
  luckyProducts,
  pool,
}) {
  const taskDocs = [];

  for (let orderNumber = 1; orderNumber <= plan.totalOrders; orderNumber += 1) {
    const base = projectedBaseCents(baseCents, basePositions, orderNumber);
    const luckyPosition = luckyByNumber.get(orderNumber);

    if (luckyPosition) {
      const { doc, priceCents } = takeLuckyProduct({
        orderNumber,
        luckyProducts,
        pool,
        baseCents: base,
        requiredDepositCents: toCents(luckyPosition.requiredDeposit.toString()),
      });

      taskDocs.push(
        taskDocFor({
          plan,
          orderNumber,
          product: doc,
          priceCents,
          commission: luckyPosition.luckyCommission,
          isLuckyOrder: true,
        }),
      );

      continue;
    }

    const { lo, hi } = priceRangeForBase(base);
    const [picked] = selectProductsForRange(pool, 1, lo, hi);

    if (!picked) {
      throw httpError(
        400,
        "Not enough products available for the required price range",
      );
    }

    pool.splice(pool.indexOf(picked), 1);

    taskDocs.push(
      taskDocFor({
        plan,
        orderNumber,
        product: picked.doc,
        priceCents: picked.priceCents,
        commission: decimal(commissionCents(picked.priceCents)),
        isLuckyOrder: false,
      }),
    );
  }

  return taskDocs;
}

// Plan တစ်ခုကနေ order အားလုံးကို ဖန်တီးပြီး task အဖြစ် သိမ်းတယ်။
// လုပ်ဆောင်ချိန် အားလုံး transaction အတွင်း — တစ်ခုခု fail ဖြစ်ရင် rollback ဖြစ်မယ်။
async function generateOrders({ planId, depositTransactionId }, actor) {
  await getPlanById(planId, actor);

  const session = await mongoose.startSession();

  try {
    let generated;

    await session.withTransaction(async () => {
      const fresh = await OrderPlan.findById(planId).session(session);

      if (fresh.status !== "draft") {
        throw httpError(409, "Plan already generated");
      }

      // createPlan ရဲ့ check နဲ့ တစ်ထပ်တည်း — plan မရှိတဲ့ (legacy) task ကိုပဲ ပိတ်တယ်။
      // ရပြီးတဲ့ plan ရဲ့ task တွေက orderPlanId ရှိလို့ round ၂ generate ကို မတားဘူး။
      const existingTasks = await Task.exists({
        userId: fresh.userId,
        orderPlanId: null,
      }).session(session);

      if (existingTasks) {
        throw httpError(409, "User already has tasks");
      }

      const { baseCents, depositTx } = await resolveBaseCents(
        fresh,
        depositTransactionId,
        session,
      );

      const luckyByNumber = new Map(
        fresh.luckyPositions.map((position) => [
          position.orderNumber,
          position,
        ]),
      );

      const basePositions = fresh.luckyPositions.map((position) => ({
        orderNumber: position.orderNumber,
        requiredDepositCents: toCents(position.requiredDeposit.toString()),
      }));

      const taskDocs = buildTaskDocs({
        plan: fresh,
        baseCents,
        basePositions,
        luckyByNumber,
        luckyProducts: await loadLuckyProducts(fresh, session),
        pool: await loadProductPool(fresh, session),
      });

      await Task.insertMany(taskDocs, { session });

      fresh.status = "generated";
      // Balance round မှာ deposit မရှိလို့ initialDeposit/initialDepositTxId က null
      // အတိုင်း ထားမယ် — round base က currentBase မှာ မှတ်တမ်းတင်တယ်။
      fresh.initialDeposit = depositTx ? decimal(baseCents) : null;
      fresh.initialDepositTxId = depositTx ? depositTx._id : null;
      fresh.currentBase = decimal(baseCents);
      await fresh.save({ session });

      generated = fresh;
    });

    emitToAdmins("order:plan_generated", {
      planId: String(generated._id),
      userId: String(generated.userId),
      totalOrders: generated.totalOrders,
    });

    return generated;
  } catch (err) {
    // Round ၂ ကို မထည့်ခင် database က task ရဲ့ အဟောင်း (userId, orderNumber) unique
    // index ကို ဆက်လက်မက်ရှိတာမို့ order number တွေ ပြန်တူထည့်ရင် E11000 ဖြစ်တယ်။
    if (isDuplicateKeyError(err)) {
      throw httpError(
        409,
        "This database still has the legacy unique index on tasks — run scripts/migrate-task-index.js once",
      );
    }

    throw err;
  } finally {
    await session.endSession();
  }
}

// Round အတွင်းမှာ lucky tag အသစ် ထပ်ထည့်တယ် — user order စမ်းနေစဉ် card ပေါ်က။
// မစမ်းသေးတဲ့ (status available) order ခုပဲ၊ ဆုံးဖြတ်ချက် (a) အရ ဒီ order တစ်ခုကိုပဲ
// ပြောင်းတယ်။ ကျန် order တွေ price band ကို ပြန်မစီဘူး (cascade မလုပ်)။
async function addLuckyPosition(
  { planId, orderNumber, productId, requiredDeposit, luckyCommission },
  actor,
) {
  await getPlanById(planId, actor);

  const session = await mongoose.startSession();

  try {
    let updated;

    await session.withTransaction(async () => {
      const fresh = await OrderPlan.findById(planId).session(session);

      if (!fresh) {
        throw httpError(404, "Plan not found");
      }

      if (fresh.status !== "generated") {
        throw httpError(
          409,
          "Lucky positions can only be added to a generated plan",
        );
      }

      if (!fresh.currentBase) {
        throw httpError(409, "Plan has no generation base recorded");
      }

      const [position] = await normalizeLuckyPositions(
        [{ orderNumber, productId, requiredDeposit, luckyCommission }],
        fresh.totalOrders,
      );

      if (
        fresh.luckyPositions.some(
          (existing) => existing.orderNumber === orderNumber,
        )
      ) {
        throw httpError(400, "Duplicate lucky position");
      }

      const task = await Task.findOne({
        userId: fresh.userId,
        orderPlanId: fresh._id,
        orderNumber,
      }).session(session);

      if (!task) {
        throw httpError(404, `Order ${orderNumber} not found`);
      }

      if (task.status !== "available") {
        throw httpError(409, `Order ${orderNumber} is already in progress`);
      }

      // အခု order မတင် lucky deposit တွေ base ထဲ ပါတဲ့ generation formula အတိုင်း —
      // အထက် order တွေ အတွက် base က မပြောင်းဘူး (option a)။
      const baseCents = projectedBaseCents(
        toCents(fresh.currentBase.toString()),
        fresh.luckyPositions.map((existing) => ({
          orderNumber: existing.orderNumber,
          requiredDepositCents: toCents(existing.requiredDeposit.toString()),
        })),
        orderNumber,
      );

      const usedIds = (
        await Task.distinct("productId", {
          orderPlanId: fresh._id,
          _id: { $ne: task._id },
        }).session(session)
      ).filter(Boolean);

      let chosen;
      let priceCents;

      if (position.productId) {
        const product = await Product.findById(position.productId).session(
          session,
        );

        if (!product) {
          throw httpError(400, "Lucky product no longer exists");
        }

        if (usedIds.some((id) => id.equals(product._id))) {
          throw httpError(409, "That product is already used in this round");
        }

        try {
          priceCents = toCents(product.price.toString());
        } catch {
          throw httpError(400, "Lucky product has an invalid price");
        }

        // Admin ကိုယ်တိုင်ရွေးတဲ့ product ကို price-vs-base စစ်ဆေးချက် မလုပ်ဘူး။
        chosen = product;
      } else {
        // "round base + ဒီ lucky order ရဲ့ requiredDeposit" total နဲ့ အနီးစပ်ဆုံး
        // (အပေါ်/အောက် နှစ်ဖက်လုံး) product ကို auto ရွေးတယ်။
        const totalCents =
          baseCents + toCents(position.requiredDeposit.toString());
        const autoPicked = selectClosestProduct(
          await loadProductPool(fresh, session, usedIds),
          totalCents,
        );

        if (!autoPicked) {
          throw httpError(
            400,
            `No product is available for lucky order ${orderNumber}`,
          );
        }

        chosen = autoPicked.doc;
        priceCents = autoPicked.priceCents;
      }

      task.productName = chosen.name;
      task.productId = chosen._id;
      task.imageUrl = chosen.imageUrl;
      task.code = chosen.code || "";
      task.category = chosen.category || "";
      task.usage = chosen.usage || "";
      task.description = chosen.description;
      task.price = decimal(priceCents);
      task.commission = decimal(toCents(position.luckyCommission));
      task.isLuckyOrder = true;

      await task.save({ session });

      fresh.luckyPositions.push(position);
      await fresh.save({ session });

      updated = fresh;
    });

    emitToAdmins("order:lucky_added", {
      planId: String(updated._id),
      userId: String(updated.userId),
      orderNumber,
    });

    return updated;
  } finally {
    await session.endSession();
  }
}

// ထည့်ထားတဲ့ lucky tag ကို ပြန်ဖျက်တယ် — add လိုပဲ user မသေး grab ထားတဲ့
// (status available) order ပဲ။ add က product ကို overwrite လုပ်ထားလို့ မူလ
// product ကို ပြန်မရဘူး — ဒါကြောင့် product/price ကို မထိဘူး (lucky price က
// total နဲ့ အနီးစပ်ဆုံးဖြစ်လို့ normal band နဲ့ မတူနိုင်ဘူး), commission ကိုပဲ
// ပုံမှန် 0.5% နဲ့ ပြန်တွက်တယ်။
async function removeLuckyPosition({ planId, orderNumber }, actor) {
  await getPlanById(planId, actor);

  const session = await mongoose.startSession();

  try {
    let updated;

    await session.withTransaction(async () => {
      const fresh = await OrderPlan.findById(planId).session(session);

      if (!fresh) {
        throw httpError(404, "Plan not found");
      }

      if (fresh.status !== "generated") {
        throw httpError(
          409,
          "Lucky positions can only be removed from a generated plan",
        );
      }

      const index = fresh.luckyPositions.findIndex(
        (position) => position.orderNumber === orderNumber,
      );

      if (index === -1) {
        throw httpError(404, `Order ${orderNumber} is not a lucky order`);
      }

      const task = await Task.findOne({
        userId: fresh.userId,
        orderPlanId: fresh._id,
        orderNumber,
      }).session(session);

      if (!task) {
        throw httpError(404, `Order ${orderNumber} not found`);
      }

      if (task.status !== "available") {
        throw httpError(409, `Order ${orderNumber} is already in progress`);
      }

      task.isLuckyOrder = false;
      task.commission = decimal(
        commissionCents(toCents(task.price.toString())),
      );
      await task.save({ session });

      fresh.luckyPositions.splice(index, 1);
      await fresh.save({ session });

      updated = fresh;
    });

    emitToAdmins("order:lucky_removed", {
      planId: String(updated._id),
      userId: String(updated.userId),
      orderNumber,
    });

    return updated;
  } finally {
    await session.endSession();
  }
}

module.exports = {
  generateOrders,
  addLuckyPosition,
  removeLuckyPosition,
  luckyMatchFields,
};
