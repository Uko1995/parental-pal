import { ObjectId } from "mongodb";
import type { CartInterface, CartItemInterface } from "@/models/Cart";
import ProductRepository from "@/lib/ProductRepository";
import { productOffersFormat } from "@/lib/product-promotions";

export interface GuestCartItemInput {
  productId?: string;
  orderType?: string;
  quantity?: number;
}

export type GuestCartBuildResult =
  | { ok: true; cart: CartInterface }
  | { ok: false; error: string; status: number };

function normalizeQuantity(quantity: unknown): number {
  const parsed = Number(quantity);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.min(Math.floor(parsed), 50);
}

export async function buildGuestCart(
  rawItems: unknown,
  couponCode?: string,
): Promise<GuestCartBuildResult> {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return { ok: false, error: "Your cart is empty", status: 400 };
  }

  const items: CartItemInterface[] = [];

  for (const raw of rawItems as GuestCartItemInput[]) {
    const productId = String(raw?.productId || "").trim();
    const orderType = raw?.orderType;
    if (!productId || !ObjectId.isValid(productId)) {
      return { ok: false, error: "Cart contains an invalid product", status: 400 };
    }
    if (orderType !== "softcopy" && orderType !== "paperback") {
      return { ok: false, error: "Cart contains an invalid product format", status: 400 };
    }

    const product = await ProductRepository.getProductById(productId);
    if (!product || product.status !== "active") {
      return {
        ok: false,
        error: "A product in your cart is no longer available",
        status: 400,
      };
    }

    if (!productOffersFormat(product, orderType)) {
      return {
        ok: false,
        error:
          orderType === "paperback"
            ? `"${product.title}" paperback is not available`
            : `"${product.title}" PDF is not available`,
        status: 400,
      };
    }

    const quantity = normalizeQuantity(raw.quantity);
    if (orderType === "paperback" && product.stock.paperback < quantity) {
      return {
        ok: false,
        error: `"${product.title}" paperback is out of stock`,
        status: 400,
      };
    }

    const unitPrice =
      orderType === "softcopy"
        ? product.pricing.softcopy.price
        : product.pricing.paperback.price;

    items.push({
      productId: product._id!,
      productTitle: product.title,
      productSlug: product.slug,
      productThumbnail: product.thumbnail,
      author: product.author,
      orderType,
      unitPrice,
      quantity,
      productCategory: product.category,
      addedAt: new Date(),
    });
  }

  const now = new Date();
  const cart: CartInterface = {
    userId: new ObjectId(),
    items,
    createdAt: now,
    updatedAt: now,
  };

  const normalizedCoupon = couponCode?.trim().toUpperCase();
  if (normalizedCoupon) {
    cart.couponCode = normalizedCoupon;
  }

  return { ok: true, cart };
}
