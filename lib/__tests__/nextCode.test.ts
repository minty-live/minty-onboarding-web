import { describe, expect, it } from "vitest";

import { nextCodes } from "../nextCode";

// The server's next free code (minty_shared.accounts.next_code) knows only the saved accounts; a
// row added, edited or ticked on the screen is held until Save & Next (the user, 2026-12-21: two
// adds both offered 6901).
describe("nextCodes", () => {
  it("keeps the server's code when the screen holds nothing new", () => {
    expect(nextCodes({ expense: "6913" }, [{ code: "6912", type: "expense" }])).toEqual({
      expense: "6913",
    });
  });

  it("moves past a held row of the type", () => {
    const rows = [
      { code: "6912", type: "expense" },
      { code: "6913", type: "expense" },
    ];
    expect(nextCodes({ expense: "6913", sales: "4023" }, rows)).toEqual({
      expense: "6914",
      sales: "4023",
    });
  });

  it("leaves the catch-alls (ending 998 or 999) out, as the server does", () => {
    const rows = [
      { code: "6912", type: "expense" },
      { code: "6998", type: "expense" },
      { code: "6999", type: "expense" },
    ];
    expect(nextCodes({ expense: "6913" }, rows).expense).toBe("6913");
  });

  it("skips a code any row on the screen holds, whatever its type", () => {
    const rows = [
      { code: "401", type: "expense" },
      { code: "402", type: "sales" },
    ];
    expect(nextCodes({ expense: "400" }, rows).expense).toBe("403");
  });

  it("keeps the server's padding for short codes", () => {
    expect(nextCodes({ bank: "090" }, [{ code: "090", type: "bank" }]).bank).toBe("091");
  });
});
