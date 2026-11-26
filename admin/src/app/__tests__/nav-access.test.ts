import { visibleNavItems } from "@/app/layout";

const hrefs = (isAdmin: boolean) =>
  visibleNavItems(isAdmin).map((item) => item.href);

describe("staff menu gating", () => {
  // Owner က သူ့ downline ကို Users/Announcements မှာ ကိုင်တွယ်နိုင်ပေမယ့်
  // Support inbox က admin သီးသန့် — menu မှာပါ မပေါ်ဘူး။
  it("keeps Support out of the owner menu", () => {
    expect(hrefs(false)).not.toContain("/support");
    expect(hrefs(true)).toContain("/support");
  });

  it("keeps Owners admin-only", () => {
    expect(hrefs(false)).not.toContain("/owners");
    expect(hrefs(true)).toContain("/owners");
  });

  it("leaves the surfaces an owner still works in", () => {
    expect(hrefs(false)).toEqual(
      expect.arrayContaining(["/", "/users", "/announcements"]),
    );
  });
});
