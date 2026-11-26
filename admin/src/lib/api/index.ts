import { request } from "./client";
import type {
  ApiAdminStats,
  ApiAdminUser,
  ApiAnnouncement,
  ApiBoardRow,
  ApiDepositSummary,
  ApiPlan,
  ApiProduct,
  ApiTask,
  ApiTransaction,
  ApiUser,
  ApiUserCounts,
  MoneyValue,
} from "./types";

export * from "./types";
export {
  clearSession,
  getStoredUser,
  SESSION_EXPIRED_EVENT,
  storeSession,
} from "./client";

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, {
      method: "POST",
      body: body instanceof FormData ? body : JSON.stringify(body ?? {}),
    }),
  put: <T>(path: string, body?: unknown) =>
    request<T>(path, {
      method: "PUT",
      body: body instanceof FormData ? body : JSON.stringify(body ?? {}),
    }),

  // ---- Auth / account ----
  register: (input: {
    name: string;
    phone: string;
    password: string;
    invitationCode: string;
    referredByCode?: string;
  }) =>
    request<{ token: string; user: ApiUser }>("/auth/register", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  // Panel login — backend က ဒီ endpoint မှာ role=admin/owner သားပဲ token ထုတ်တယ်
  // (customer app က /auth/login ကို သုံးပြီး role=user သားပဲ ရ)။
  login: (input: { phone: string; password: string }) =>
    request<{ token: string; user: ApiUser }>("/auth/staff-login", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  me: () => request<{ user: ApiUser }>("/auth/me"),

  updateLanguage: (language: string) =>
    request<{ user: { id: string; language: string } }>("/auth/language", {
      method: "PUT",
      body: JSON.stringify({ language }),
    }),

  getLanguages: () =>
    request<{ languages: { name: string; code: string }[] }>("/auth/languages"),

  updateWalletAddress: (walletAddress: string) =>
    request<{ message: string }>("/auth/wallet-address", {
      method: "PUT",
      body: JSON.stringify({ walletAddress }),
    }),

  changePassword: (oldPassword: string, newPassword: string) =>
    request<{ message: string }>("/auth/password", {
      method: "PUT",
      body: JSON.stringify({ oldPassword, newPassword }),
    }),

  // ---- Wallet / deposits ----
  // Payout account (admin/owner) ရဲ့ လိပ်စာဖြစ်လို့ backend က login password
  // တောင်းတယ် — မှားရင် 400, လိပ်စာ မထိဘူး။
  updateOwnerCryptoAddress: (
    cryptoAddress: string,
    qrUrl?: string | null,
    password?: string,
  ) =>
    request<{ message: string }>("/auth/owner/crypto-address", {
      method: "PUT",
      body: JSON.stringify({
        cryptoAddress,
        qrUrl: qrUrl ?? null,
        password,
      }),
    }),

  depositInfo: () =>
    request<{
      cryptoAddress: string | null;
      qrUrl: string | null;
      payTo: string | null;
      source: "owner" | "admin" | null;
    }>("/auth/deposit-info"),

  profits: () =>
    request<{
      profits: {
        total: MoneyValue;
        today: MoneyValue;
        yesterday: MoneyValue;
        team: MoneyValue;
      };
    }>("/auth/profits"),

  createTransaction: (input: {
    type: "deposit" | "withdraw";
    amount: string;
    proofScreenshot?: string;
  }) =>
    request<{ transaction: ApiTransaction }>("/transactions", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  myTransactions: () =>
    request<{ transactions: ApiTransaction[] }>("/transactions"),

  // ---- Orders / tasks ----
  myTasks: () => request<{ tasks: ApiTask[] }>("/tasks/my-tasks"),

  completeTask: (id: string) =>
    request<{ message: string; task: ApiTask }>(
      `/tasks/complete/${id}`,
      { method: "POST", body: JSON.stringify({}) },
    ),

  myPlan: () => request<{ plan: ApiPlan }>("/orders/plans/my"),

  products: () => request<{ products: unknown[] }>("/products"),

  // ---- Admin / owner ----
  adminStats: () => request<{ stats: ApiAdminStats }>("/admin/stats"),


  adminListUsers: (params?: {
    search?: string;
    role?: string;
    status?: string;
    exclude?: "owner";
    page?: number;
    limit?: number;
  }) => {
    const query = new URLSearchParams();
    if (params?.search) query.set("search", params.search);
    if (params?.role) query.set("role", params.role);
    if (params?.status) query.set("status", params.status);
    if (params?.exclude) query.set("exclude", params.exclude);
    if (params?.page) query.set("page", String(params.page));
    if (params?.limit) query.set("limit", String(params.limit));
    const qs = query.toString();
    return request<{
      users: ApiAdminUser[];
      total: number;
      page: number;
      pages: number;
      counts: ApiUserCounts;
    }>(`/admin/users${qs ? `?${qs}` : ""}`);
  },

  adminUpdateUser: (
    id: string,
    body: {
      role?: "user" | "owner" | "admin";
      status?: "online" | "offline" | "burned";
      cryptoAddress?: string | null;
      cryptoQrUrl?: string | null;
      adminNote?: string | null;
      // cryptoAddress/cryptoQrUrl ကို admin/owner account ပေါ် တင်တဲ့အခါ
      // backend က ဤ password ကို စစ်တယ်။
      password?: string;
    },
  ) =>
    request<{ user: ApiAdminUser }>(`/admin/users/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),

  // Burn/un-burn ကို လမ်းခွဲထားတယ် — PATCH က adminOnly ဆဲ (role/note/payout
  // address ဆီ owner လက်မရောက်အောင်)၊ ဒီလမ်း ၂ ခုက adminOrOwner + controller
  // ထဲ owner scope။ Backend က status တစ်ခုတည်းပဲ ထိတယ်။
  adminBurnUser: (id: string) =>
    request<{ status: ApiAdminUser["status"] }>(
      `/admin/users/${encodeURIComponent(id)}/burn`,
      { method: "PUT" },
    ),

  adminUnburnUser: (id: string) =>
    request<{ status: ApiAdminUser["status"] }>(
      `/admin/users/${encodeURIComponent(id)}/burn`,
      { method: "DELETE" },
    ),

  // User ကိုယ်တိုင်မပြင်နိုင်လို့ admin က အသစ်သတ်မှတ်တာ — အဟောင်း password ကို
  // မမေးဘူး (bcrypt)။ Backend က tokenVersion တက်ဝေ့လို့ device အားလုံး logout ဖြစ်မယ်။
  adminResetUserPassword: (id: string, password: string) =>
    request<{ message: string }>(`/admin/users/${encodeURIComponent(id)}/password`, {
      method: "PUT",
      body: JSON.stringify({ password }),
    }),

  // ငွေအမှားအယွင်းအတွက် admin လက်ဖြင့် ညှိတာ — ledger entry နဲ့တစ်ခါတည်း။
  adminAdjustBalance: (
    id: string,
    body: { type: "credit" | "debit"; amount: string; reason?: string },
  ) =>
    request<{ balance: string }>(`/admin/users/${encodeURIComponent(id)}/balance`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  // User/owner ရဲ့ withdraw ပို့ address။ Backend က TRC20 format စစ်ပြီး
  // pending withdrawal ရှိရင် 409 ပြန်တယ် — admin approve မလုပ်ခင် address
  // ပြောင်းသွားရင် ငွေမှားနေမလို့။ Target က owner/admin ဆို admin သူ့
  // login password လိုတယ် (role=user ဆို မလို)။
  adminUpdateUserWalletAddress: (
    id: string,
    walletAddress: string,
    password?: string,
  ) =>
    request<{ message: string; walletAddress: string }>(
      `/admin/users/${encodeURIComponent(id)}/wallet-address`,
      {
        method: "PUT",
        body: JSON.stringify({ walletAddress, password }),
      },
    ),

  // Login က ဖုန်းနံပါတ်နဲ့ ဝင်တာမို့ ရိုက်မှားထားတဲ့ နံပါတ်ကို ပြင်တာ — password
  // မမေးဘူး (2026-11-26 ruling)။ နံပါတ်ထပ်နေရင် backend က 409 ပြန်တယ်။
  adminUpdateUserPhone: (id: string, phone: string) =>
    request<{ message: string; phone: string }>(
      `/admin/users/${encodeURIComponent(id)}/phone`,
      {
        method: "PATCH",
        body: JSON.stringify({ phone }),
      },
    ),

  adminListTransactions: (params?: {
    status?: string;
    type?: string;
    page?: number;
    limit?: number;
  }) => {
    const query = new URLSearchParams();
    if (params?.status) query.set("status", params.status);
    if (params?.type) query.set("type", params.type);
    if (params?.page) query.set("page", String(params.page));
    if (params?.limit) query.set("limit", String(params.limit));
    const qs = query.toString();
    return request<{ transactions: ApiTransaction[]; total: number; page: number; pages: number }>(
      `/transactions/admin${qs ? `?${qs}` : ""}`,
    );
  },

  adminDepositSummary: (userIds: string[]) => {
    const query = new URLSearchParams();
    if (userIds.length > 0) query.set("userIds", userIds.join(","));
    const qs = query.toString();
    return request<{ deposits: ApiDepositSummary[] }>(
      `/transactions/admin/deposits${qs ? `?${qs}` : ""}`,
    );
  },

  acceptTransaction: (id: string) =>
    request<{ transaction: ApiTransaction }>(
      `/transactions/admin/${id}/accept`,
      { method: "POST", body: JSON.stringify({}) },
    ),

  rejectTransaction: (id: string, rejectionReason: string) =>
    request<{ transaction: ApiTransaction }>(
      `/transactions/admin/${id}/reject`,
      { method: "POST", body: JSON.stringify({ rejectionReason }) },
    ),

  adminCreateProduct: (body: {
    name: string;
    code?: string;
    category?: string;
    usage?: string;
    description?: string;
    imageUrl?: string | null;
    price: string;
  }) =>
    request<{ product: ApiProduct }>("/products", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  adminUpdateProduct: (
    id: string,
    body: {
      name?: string;
      code?: string;
      category?: string;
      usage?: string;
      description?: string;
      imageUrl?: string | null;
      price?: string;
    },
  ) =>
    request<{ product: ApiProduct }>(`/products/${id}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),

  adminDeleteProduct: (id: string) =>
    request<{ message: string }>(`/products/${id}`, {
      method: "DELETE",
      body: JSON.stringify({}),
    }),

  adminBulkCreateProducts: (products: {
    name: string;
    code?: string;
    category?: string;
    usage?: string;
    description?: string;
    imageUrl?: string | null;
    price: string;
  }[]) =>
    request<{ count: number; products: ApiProduct[] }>("/products/bulk", {
      method: "POST",
      body: JSON.stringify({ products }),
    }),

  adminListPlans: (params?: { status?: string; userId?: string; page?: number; limit?: number }) => {
    const query = new URLSearchParams();
    if (params?.status) query.set("status", params.status);
    if (params?.userId) query.set("userId", params.userId);
    if (params?.page) query.set("page", String(params.page));
    if (params?.limit) query.set("limit", String(params.limit));
    const qs = query.toString();
    return request<{
      plans: (ApiPlan & { user?: { _id: string; name: string; phone: string } })[];
      total: number;
      page: number;
      pages: number;
    }>(`/orders/plans${qs ? `?${qs}` : ""}`);
  },

  adminCreatePlan: (body: {
    userId: string;
    totalOrders: number;
    luckyPositions?: {
      orderNumber: number;
      productId?: string | null;
      requiredDeposit: string;
      luckyCommission: string;
    }[];
  }) =>
    request<{ plan: ApiPlan }>("/orders/plans", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  adminListUserTasks: (userId: string, planId?: string) =>
    request<{ tasks: ApiTask[] }>(
      `/tasks/user/${userId}${planId ? `?planId=${encodeURIComponent(planId)}` : ""}`,
    ),

  // depositTransactionId မပေးရင် balance round အဖြစ် generate လုပ်မယ်။
  adminGeneratePlan: (id: string, depositTransactionId?: string) =>
    request<{ plan: ApiPlan }>(`/orders/plans/${id}/generate`, {
      method: "POST",
      body: JSON.stringify(
        depositTransactionId ? { depositTransactionId } : {},
      ),
    }),

  adminDeletePlan: (id: string) =>
    request<{ message: string }>(`/orders/plans/${id}`, {
      method: "DELETE",
      body: JSON.stringify({}),
    }),

  // Card board — role=user အားလုံး က card တစ်ခု၊ active plan (draft/generated)
  // တစ်ခုတည်း join လုပ်ထား။ Completed round တွေ plan: null ဖြစ်သွားမယ်။
  adminOrderBoard: (params?: {
    search?: string;
    page?: number;
    limit?: number;
  }) => {
    const query = new URLSearchParams();
    if (params?.search) query.set("search", params.search);
    if (params?.page) query.set("page", String(params.page));
    if (params?.limit) query.set("limit", String(params.limit));
    const qs = query.toString();
    return request<{
      rows: ApiBoardRow[];
      total: number;
      page: number;
      pages: number;
    }>(`/admin/order-board${qs ? `?${qs}` : ""}`);
  },

  // Draft plan မှာ order count နဲ့ lucky tag အားလုံး ပြန်သတ်မှတ်တာ။
  adminUpdatePlan: (
    id: string,
    body: {
      totalOrders: number;
      luckyPositions?: {
        orderNumber: number;
        productId?: string | null;
        requiredDeposit: string;
        luckyCommission: string;
      }[];
    },
  ) =>
    request<{ plan: ApiPlan }>(`/orders/plans/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),

  // User order စမ်းနေစဉ် lucky tag ထပ်ထည့်တာ — backend က မစမ်းသေးတဲ့
  // order ကိုပဲ ခွင့်ပြုပြီး အထက် order တွေကို ပြန်မစီဘူး။
  adminAddLuckyPosition: (
    id: string,
    body: {
      orderNumber: number;
      productId?: string | null;
      requiredDeposit: string;
      luckyCommission: string;
    },
  ) =>
    request<{ plan: ApiPlan }>(
      `/orders/plans/${encodeURIComponent(id)}/lucky-positions`,
      { method: "POST", body: JSON.stringify(body) },
    ),

  // ထည့်ထားတဲ့ lucky tag ကို ပြန်ဖျက်တာ — user မသေး grab ထားတဲ့ order ပဲ
  // backend က ခွင့်တယ်၊ ကျန်တာက 409 နဲ့ တားတယ်။
  adminRemoveLuckyPosition: (id: string, orderNumber: number) =>
    request<{ plan: ApiPlan }>(
      `/orders/plans/${encodeURIComponent(id)}/lucky-positions/${orderNumber}`,
      { method: "DELETE" },
    ),

  adminListOwners: () => request<{ owners: ApiAdminUser[] }>("/auth/owners"),

  adminCreateOwner: (body: {
    name: string;
    phone: string;
    password: string;
  }) =>
    request<{ owner: ApiAdminUser }>("/auth/owners", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  adminCreateAnnouncement: (body: {
    title: string;
    content: string;
    recipientId?: string | null;
  }) =>
    // Owner ရဲ့ "All users" က downline တစ်ယောက်ချင်း row ခွဲရေးလို့ announcement
    // တစ်ခုတည်း ပြန်မရဘူး — created count ပြန်တယ်။
    request<{ announcement?: ApiAnnouncement; created?: number }>(
      "/announcements",
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    ),

  adminListAnnouncements: (audience?: "all" | "personal") =>
    request<{ announcements: ApiAnnouncement[] }>(
      `/announcements${audience ? `?audience=${audience}` : ""}`,
    ),

  // ---- Support ----
  startConversation: (input: { subject?: string }) =>
    request<{ conversation: unknown }>("/support/conversations", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  myConversations: () =>
    request<{ conversations: unknown[]; total: number }>(
      "/support/conversations",
    ),

  getConversation: (id: string) =>
    request<{ conversation: unknown; messages: unknown[] }>(
      `/support/conversations/${id}`,
    ),

  sendSupportMessage: (id: string, input: { body: string }) =>
    request<{ message: unknown }>(`/support/conversations/${id}/messages`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  closeConversation: (id: string) =>
    request<{ conversation: unknown }>(
      `/support/conversations/${id}/close`,
      { method: "POST", body: JSON.stringify({}) },
    ),

  adminListConversations: (params?: {
    search?: string;
    status?: string;
    participant?: "users" | "guests";
    page?: number;
    limit?: number;
  }) => {
    const query = new URLSearchParams();
    if (params?.search) query.set("search", params.search);
    if (params?.status) query.set("status", params.status);
    if (params?.participant) query.set("participant", params.participant);
    if (params?.page) query.set("page", String(params.page));
    if (params?.limit) query.set("limit", String(params.limit));
    const qs = query.toString();

    return request<{
      conversations: unknown[];
      total: number;
      counts?: { all: number; users: number; guests: number };
    }>(`/support/admin/conversations${qs ? `?${qs}` : ""}`);
  },

  adminGetConversation: (id: string) =>
    request<{ conversation: unknown; messages: unknown[] }>(
      `/support/admin/conversations/${id}`,
    ),

  adminMarkConversationRead: (id: string) =>
    request<{ conversation: unknown }>(
      `/support/admin/conversations/${id}/read`,
      { method: "POST", body: JSON.stringify({}) },
    ),

  adminSendMessage: (id: string, body: string) =>
    request<{ message: unknown }>(`/support/admin/conversations/${id}/messages`, {
      method: "POST",
      body: JSON.stringify({ body }),
    }),

  adminCloseConversation: (id: string) =>
    request<{ conversation: unknown }>(
      `/support/admin/conversations/${id}/close`,
      { method: "POST", body: JSON.stringify({}) },
    ),

  adminReopenConversation: (id: string) =>
    request<{ conversation: unknown }>(
      `/support/admin/conversations/${id}/reopen`,
      { method: "POST", body: JSON.stringify({}) },
    ),

  adminDeleteConversation: (id: string) =>
    request<{ message: string }>(`/support/admin/conversations/${id}`, {
      method: "DELETE",
      body: JSON.stringify({}),
    }),

  adminOnlineStatus: () =>
    request<{ online: unknown }>("/support/admin/online"),

  uploadAuth: (purpose: "product" | "deposit-proof" | "wallet-qr") =>
    request<{
      token: string;
      expire: number;
      signature: string;
      publicKey: string;
      urlEndpoint: string;
      folder: string;
    }>(`/uploads/auth?purpose=${encodeURIComponent(purpose)}`),
};
