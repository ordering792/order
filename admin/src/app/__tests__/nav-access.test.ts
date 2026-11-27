import { visibleNavItems } from "@/app/layout";

const hrefs = (isAdmin: boolean) => visibleNavItems(isAdmin).map((item) => item.href);

describe("staff menu gating", () => {
  it("shows Support to owners — they answer guests and their downline", () => {
    expect(hrefs(false)).toContain("/support");
    expect(hrefs(true)).toContain("/support");
  });

  it("keeps Owners admin-only", () => {
    expect(hrefs(false)).not.toContain("/owners");
    expect(hrefs(true)).toContain("/owners");
  });

  it("gives an owner every surface he works in", () => {
    expect(hrefs(false)).toEqual(
      expect.arrayContaining([
        "/",
        "/users",
        "/products",
        "/transactions",
        "/plans",
        "/support",
        "/wallet",
        "/announcements",
      ])
    );
    expect(hrefs(false)).toHaveLength(8);
  });

  it("shows the full menu to an admin", () => {
    expect(hrefs(true)).toHaveLength(hrefs(false).length + 1);
  });
});
