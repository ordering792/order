function projectedBaseCents(initialDepositCents, luckyPositions, orderNumber) {
  let base = initialDepositCents;

  for (const position of luckyPositions) {
    if (position.orderNumber < orderNumber) {
      base += position.requiredDepositCents;
    }
  }

  return base;
}

// Commission rate အတွက် ရင်းမြစ်တစ်ခုတည်း။ grabController ရဲ့ display
// ကလည်း ဒီကိန်းကိုပဲ သုံးတယ် — နှစ်နေရာ ခွဲထည့်ထားလို့ မရ။
const COMMISSION_BASIS_POINTS = 50n; // 0.50%

function commissionCents(priceCents) {
  return (priceCents * COMMISSION_BASIS_POINTS + 5000n) / 10000n;
}

function priceRangeForBase(baseCents) {
  return { lo: (baseCents * 80n) / 100n, hi: baseCents };
}

function shuffle(items) {
  const result = [...items];

  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }

  return result;
}

// Picks up to `count` products inside [lo, hi] — the 80%–100% band of the
// user's deposit. In-range products are picked at RANDOM so every user gets a
// different order sequence (the old behaviour always picked the cheapest
// product first, so all users saw the same orders).
// When the catalog has too few in-range products we fall back to the nearest
// ones below the range.
function selectProductsForRange(candidates, count, lo, hi) {
  const eligible = candidates.filter((candidate) => candidate.priceCents <= hi);
  const inRange = eligible.filter((candidate) => candidate.priceCents >= lo);
  const below = eligible
    .filter((candidate) => candidate.priceCents < lo)
    .sort((a, b) => (a.priceCents > b.priceCents ? -1 : 1));

  return [...shuffle(inRange), ...below].slice(0, count);
}

// Lucky order က ပုံမှန် order နဲ့ ဆန့်ကျင်ဘက် — "round base + အခု lucky order ရဲ့
// requiredDeposit" (total) နဲ့ အနီးစပ်ဆုံး price ရှိ product တစ်ခုကို ရွေးတယ်။
// အပေါ်/အောက် နှစ်ဖက်လုံး ပါတယ် — ကွာခြားချက် absolute value အနည်းဆုံးကို ယူတယ်။
// ကွာခြားချက် တူတူဖြစ်ရင် (tie) ဈေးများတဲ့ product ကို ဦးစားပေးတယ်။
// မရှိရင် null ပြန်တယ် — caller က 400 error နဲ့ ရပ်တယ်။
function selectClosestProduct(candidates, totalCents) {
  let best = null;
  let bestDiff = null;

  for (const candidate of candidates) {
    const diff =
      candidate.priceCents >= totalCents
        ? candidate.priceCents - totalCents
        : totalCents - candidate.priceCents;

    if (
      best === null ||
      diff < bestDiff ||
      (diff === bestDiff && candidate.priceCents > best.priceCents)
    ) {
      best = candidate;
      bestDiff = diff;
    }
  }

  return best;
}

module.exports = {
  COMMISSION_BASIS_POINTS,
  projectedBaseCents,
  commissionCents,
  priceRangeForBase,
  selectProductsForRange,
  selectClosestProduct,
};
