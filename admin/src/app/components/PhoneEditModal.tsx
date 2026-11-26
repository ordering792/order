"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { useT } from "@/lib/i18n";

// Backend (utils/phone.normalizePhone) နဲ့ တစ်ပြေးညီ: space/dash ဖယ်တယ်၊ leading +
// ကို ထားတယ်။ Login က ဒီပုံစံနဲ့ exact lookup လုပ်တယ် — ဒါကြောင့် 09… ကို +959…
// လို ပြောင်းသိမ်းရင် user က ဝင်လို့မရတော့ဘူး (modal hint မှာ ဒါပဲ ပြတယ်)။
function normalizePhone(value: string) {
  const trimmed = value.trim();
  const digits = trimmed.replace(/\D/g, "");

  if (!digits) return trimmed;
  return trimmed.startsWith("+") ? `+${digits}` : digits;
}

// E.164 အနံ — backend က ဒီ regex မှာပဲ 400 ပြန်တယ်။
const PHONE = /^\+?\d{5,15}$/;

interface PhoneEditModalProps {
  userName: string;
  currentPhone: string;
  onSubmit: (phone: string) => Promise<void>;
  onClose: () => void;
}

export default function PhoneEditModal({
  userName,
  currentPhone,
  onSubmit,
  onClose,
}: PhoneEditModalProps) {
  const t = useT();
  const [phone, setPhone] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const value = normalizePhone(phone);
  // Format ပြည့်ရုံ — နံပါတ်အဟောင်းအတိုင်းဆို Save မပိတ်ဘူး၊ နှိပ်ရင် အောက်က
  // message ကို ပြတယ် (WalletAddressModal ဒဿမ: ခလုတ် တိတ်ဆိတ်မပိတ်စေချင်)။
  const canSubmit = !saving && PHONE.test(value);

  const submit = async () => {
    if (!PHONE.test(value)) {
      setError(t("admin.users.phoneInvalid"));
      return;
    }

    if (value === normalizePhone(currentPhone)) {
      setError(t("admin.users.phoneUnchanged"));
      return;
    }

    setError("");
    setSaving(true);

    try {
      await onSubmit(value);
    } catch (err) {
      // နံပါတ်ထပ်တဲ့ 409 ကို server message အတိုင်း ဒီမှာပဲ ပြတယ် —
      // ရိုက်ထားတာ မပျောက်ဘူး ပြောင်းရိုက်လို့ရအောင်။
      setError(err instanceof Error ? err.message : "Failed");
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 px-4 py-6">
      <div className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl">
        <div className="mb-3 flex items-start justify-between gap-3">
          <h2 className="text-sm font-bold text-slate-800">
            {t("admin.users.phoneTitle", { name: userName })}
          </h2>
          <button
            onClick={onClose}
            className="rounded p-1 text-slate-400 transition hover:text-slate-600"
          >
            <X size={16} />
          </button>
        </div>

        <p className="mb-3 flex items-center justify-between gap-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
          <span>{t("admin.users.phoneCurrent")}</span>
          <span className="break-all font-mono text-[11px] text-slate-500">
            {currentPhone || t("admin.wallet.notSet")}
          </span>
        </p>

        <label className="block text-xs font-semibold text-slate-500">
          {t("admin.field.phone")}
          <input
            data-testid="phone-input"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            maxLength={20}
            inputMode="tel"
            autoComplete="off"
            spellCheck={false}
            placeholder="09xxxxxxxxx"
            className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm text-slate-700 outline-none focus:border-[#ff6600]"
          />
          {PHONE.test(value) && value !== normalizePhone(currentPhone) && (
            <span className="mt-1 block font-mono text-[11px] font-normal text-slate-500">
              {t("admin.users.phoneWillSave", { value })}
            </span>
          )}
          <span className="mt-1 block text-[11px] font-normal text-slate-400">
            {t("admin.users.phoneHint")}
          </span>
        </label>

        {error && (
          <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-600">
            {error}
          </p>
        )}

        <div className="mt-4 flex justify-end gap-2">
          <button
            onClick={onClose}
            className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-bold text-slate-600 transition hover:bg-slate-50"
          >
            {t("admin.cancel")}
          </button>
          <button
            onClick={submit}
            disabled={!canSubmit}
            className="rounded-lg bg-[#ff6600] px-4 py-2 text-xs font-bold text-white transition hover:bg-orange-600 disabled:opacity-50"
          >
            {t("admin.save")}
          </button>
        </div>
      </div>
    </div>
  );
}
