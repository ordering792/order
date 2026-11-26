const router = require("express").Router();
const controller = require("../controllers/supportController");
const { auth, adminOnly } = require("../middleware/authMiddleware");
const { guestOrAuth } = require("../middleware/guestOrAuth");

router.post("/conversations", guestOrAuth, controller.startConversation);
router.get("/conversations", guestOrAuth, controller.listMyConversations);
router.get("/conversations/:id", guestOrAuth, controller.getConversation);
router.post("/conversations/:id/messages", guestOrAuth, controller.sendMessage);
router.post(
  "/conversations/:id/close",
  guestOrAuth,
  controller.closeConversation,
);

// Support inbox က admin သီးသန့်။ Owner က သူ့ downline user တွေရဲ့ ticket
// တောင် မဖတ်/မဖြေရ — customer တွေရဲ့ မေးစာက admin ဆီပဲ ရောက်တယ်။
router.get(
  "/admin/conversations",
  auth,
  adminOnly,
  controller.adminListConversations,
);
router.get(
  "/admin/conversations/:id",
  auth,
  adminOnly,
  controller.adminGetConversation,
);
router.post(
  "/admin/conversations/:id/messages",
  auth,
  adminOnly,
  controller.adminSendMessage,
);
router.post(
  "/admin/conversations/:id/close",
  auth,
  adminOnly,
  controller.adminCloseConversation,
);
router.post(
  "/admin/conversations/:id/reopen",
  auth,
  adminOnly,
  controller.adminReopenConversation,
);
router.post(
  "/admin/conversations/:id/read",
  auth,
  adminOnly,
  controller.adminMarkRead,
);

// Admin only
router.delete(
  "/admin/conversations/:id",
  auth,
  adminOnly,
  controller.adminDeleteConversation,
);
router.get("/admin/online", auth, adminOnly, controller.getOnlineStatus);

module.exports = router;
