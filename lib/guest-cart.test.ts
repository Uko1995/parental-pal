import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildGuestCart } from "./guest-cart";

describe("guest-cart", () => {
  it("rejects an empty cart", async () => {
    const result = await buildGuestCart([]);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error, "Your cart is empty");
    }
  });

  it("rejects invalid product ids", async () => {
    const result = await buildGuestCart([
      { productId: "not-an-id", orderType: "softcopy", quantity: 1 },
    ]);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.error, /invalid product/i);
    }
  });
});
