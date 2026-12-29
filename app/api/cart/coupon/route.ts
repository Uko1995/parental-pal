import { NextRequest, NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { auth } from "@/auth";
import CartRepository from "@/lib/CartRepository";
import CouponRepository from "@/lib/CouponRepository";
import ProductRepository from "@/lib/ProductRepository";
import {
  BDG_SOFTCOPY_UNIT_PRICE,
  GH2026_SOFTCOPY_UNIT_PRICE,
  getCartPromoDisplay,
  isBdgEligibleCategory,
  isBdgPromoCode,
  isGh2026PromoCode,
  isGirlsHangout2026Product,
} from "@/lib/product-promotions";
import { CACHE_TAGS } from "@/lib/cache-config";
import { buildGuestCart } from "@/lib/guest-cart";
import type { CartInterface } from "@/models/Cart";

// POST /api/cart/coupon - Apply coupon to cart
export async function POST(request: NextRequest) {
  try {
    const session = await auth();
    const userId = session?.user?.id ?? null;
    const body = await request.json();

    if (!body.code) {
      return NextResponse.json(
        { success: false, error: "Coupon code is required" },
        { status: 400 }
      );
    }

    let cart: CartInterface;
    if (userId) {
      cart = await CartRepository.getOrCreateCart(userId);
    } else {
      const guestCart = await buildGuestCart(body.items);
      if (!guestCart.ok) {
        return NextResponse.json(
          { success: false, error: guestCart.error },
          { status: guestCart.status },
        );
      }
      cart = guestCart.cart;
    }

    if (cart.items.length === 0) {
      return NextResponse.json(
        { success: false, error: "Your cart is empty" },
        { status: 400 }
      );
    }

    const code = String(body.code).trim().toUpperCase();

    if (isGh2026PromoCode(code)) {
      const hasEligibleItem = cart.items.some(
        (item) =>
          item.orderType === "softcopy" &&
          isGirlsHangout2026Product({
            slug: item.productSlug,
            title: item.productTitle,
          }),
      );

      if (!hasEligibleItem) {
        return NextResponse.json(
          {
            success: false,
            error: "This promo code applies to the Girls Hangout 2026 PDF only.",
          },
          { status: 400 },
        );
      }

      const updatedCart = userId
        ? await CartRepository.applyCoupon(
            userId,
            code,
            GH2026_SOFTCOPY_UNIT_PRICE,
            "fixed",
          )
        : {
            ...cart,
            couponCode: code,
            couponDiscount: GH2026_SOFTCOPY_UNIT_PRICE,
            couponType: "fixed" as const,
          };

      if (!updatedCart) {
        return NextResponse.json(
          { success: false, error: "Failed to apply promo" },
          { status: 500 },
        );
      }

      const totals = CartRepository.calculateTotals(updatedCart);
      const promoDisplay = getCartPromoDisplay(code);

      revalidateTag(CACHE_TAGS.CART);

      return NextResponse.json({
        success: true,
        message: promoDisplay.promoMessage,
        data: {
          couponCode: code,
          discountType: "fixed",
          discountValue: GH2026_SOFTCOPY_UNIT_PRICE,
          discountAmount: totals.discount,
          ...promoDisplay,
          ...totals,
        },
      });
    }

    if (isBdgPromoCode(code)) {
      let hasEligibleItem = false;

      for (const item of cart.items) {
        const product = await ProductRepository.getProductById(item.productId);
        if (
          item.orderType === "softcopy" &&
          product &&
          isBdgEligibleCategory(product.category) &&
          !isGirlsHangout2026Product(product)
        ) {
          hasEligibleItem = true;
          break;
        }
      }

      if (!hasEligibleItem) {
        return NextResponse.json(
          {
            success: false,
            error:
              "This promo applies to softcopy story books in your cart only.",
          },
          { status: 400 },
        );
      }

      const updatedCart = userId
        ? await CartRepository.applyCoupon(
            userId,
            code,
            BDG_SOFTCOPY_UNIT_PRICE,
            "fixed",
          )
        : {
            ...cart,
            couponCode: code,
            couponDiscount: BDG_SOFTCOPY_UNIT_PRICE,
            couponType: "fixed" as const,
          };

      if (!updatedCart) {
        return NextResponse.json(
          { success: false, error: "Failed to apply promo" },
          { status: 500 },
        );
      }

      const totals = CartRepository.calculateTotals(updatedCart);
      const promoDisplay = getCartPromoDisplay(code);

      revalidateTag(CACHE_TAGS.CART);

      return NextResponse.json({
        success: true,
        message: promoDisplay.promoMessage,
        data: {
          couponCode: code,
          discountType: "fixed",
          discountValue: BDG_SOFTCOPY_UNIT_PRICE,
          discountAmount: totals.discount,
          ...promoDisplay,
          ...totals,
        },
      });
    }

    const validation = await CouponRepository.validateCoupon(
      body.code,
      userId,
      cart,
    );

    if (!validation.valid) {
      return NextResponse.json(
        { success: false, error: validation.error },
        { status: 400 },
      );
    }

    const updatedCart = userId
      ? await CartRepository.applyCoupon(
          userId,
          validation.coupon!.code,
          validation.coupon!.discountValue,
          validation.coupon!.discountType,
        )
      : {
          ...cart,
          couponCode: validation.coupon!.code,
          couponDiscount: validation.coupon!.discountValue,
          couponType: validation.coupon!.discountType,
        };

    if (!updatedCart) {
      return NextResponse.json(
        { success: false, error: "Failed to apply coupon" },
        { status: 500 },
      );
    }

    const totals = await CartRepository.calculateTotalsWithPromotions(
      updatedCart,
      userId,
    );
    const promoDisplay = getCartPromoDisplay(validation.coupon!.code);

    revalidateTag(CACHE_TAGS.CART);

    return NextResponse.json({
      success: true,
      message: totals.autoPromotion
        ? totals.couponError
        : `Coupon applied! You save ₦${totals.discount.toLocaleString()}`,
      data: {
        couponCode: validation.coupon!.code,
        discountType: validation.coupon!.discountType,
        discountValue: validation.coupon!.discountValue,
        discountAmount: totals.discount,
        ...promoDisplay,
        ...totals,
      },
    });
  } catch (error) {
    console.error("Error applying coupon:", error);
    return NextResponse.json(
      { success: false, error: "Failed to apply coupon" },
      { status: 500 }
    );
  }
}

// DELETE /api/cart/coupon - Remove coupon from cart
export async function DELETE() {
  try {
    const session = await auth();
    const userId = session?.user?.id ?? null;

    if (!userId) {
      return NextResponse.json({
        success: true,
        message: "Coupon removed",
      });
    }

    const cart = await CartRepository.removeCoupon(userId);

    if (!cart) {
      return NextResponse.json(
        { success: false, error: "Failed to remove coupon" },
        { status: 500 }
      );
    }

    const totals = await CartRepository.calculateTotalsWithPromotions(
      cart,
      userId,
    );

    // Invalidate cart cache immediately
    revalidateTag(CACHE_TAGS.CART);

    return NextResponse.json({
      success: true,
      message: "Coupon removed",
      data: totals,
    });
  } catch (error) {
    console.error("Error removing coupon:", error);
    return NextResponse.json(
      { success: false, error: "Failed to remove coupon" },
      { status: 500 }
    );
  }
}
