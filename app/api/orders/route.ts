import { NextRequest, NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { auth } from "@/auth";
import OrderRepository from "@/lib/OrderRepository";
import ProductRepository from "@/lib/ProductRepository";
import { OrderInterface } from "@/models/Order";
import { v4 as uuidv4 } from "uuid";
import { CACHE_TAGS } from "@/lib/cache-config";
import { ObjectId } from "mongodb";
import CouponRepository from "@/lib/CouponRepository";
import { findAutoPromotionForPurchase } from "@/lib/product-auto-promotions";
import {
  productOffersFormat,
  resolveProductUnitPrice,
  validateSubmittedProductPromo,
} from "@/lib/product-promotions";

// GET /api/orders - Get all orders
export async function GET(request: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user?.email) {
      return NextResponse.json(
        { success: false, error: "Unauthorized" },
        { status: 401 }
      );
    }

    if (session.user.role !== "admin") {
      return NextResponse.json(
        { success: false, error: "Forbidden" },
        { status: 403 }
      );
    }

    const searchParams = request.nextUrl.searchParams;
    const status = searchParams.get("status") || undefined;
    const orderType = searchParams.get("orderType") || undefined;
    const customerEmail = searchParams.get("customerEmail") || undefined;

    const filters: {
      status?: string;
      orderType?: string;
      customerEmail?: string;
    } = {};

    if (status) filters.status = status;
    if (orderType) filters.orderType = orderType;
    if (customerEmail) filters.customerEmail = customerEmail;

    const orders = await OrderRepository.getAllOrders(filters);

    // Transform orders to match dashboard expectations
    const serializedOrders = orders.map((order) => ({
      ...order,
      _id: order._id?.toString(),
      userId: order.userId?.toString(),
      productId: order.productId.toString(),
      // Map orderType to type for dashboard compatibility
      type: order.orderType,
      // Create customerInfo object from flat fields
      customerInfo: {
        name: order.customerName,
        email: order.customerEmail,
        phone: order.customerPhone,
      },
      // Map payment.status "success" to "paid" for dashboard
      payment: {
        ...order.payment,
        status:
          order.payment.status === "success" ? "paid" : order.payment.status,
        paidAt: order.payment.paidAt?.toISOString(),
        amount: order.payment.amount,
        reference: order.payment.reference,
        provider: order.payment.method || "paystack",
      },
      delivery: order.delivery
        ? {
            ...order.delivery,
            estimatedDeliveryDate:
              order.delivery.estimatedDeliveryDate?.toISOString(),
            actualDeliveryDate:
              order.delivery.actualDeliveryDate?.toISOString(),
          }
        : undefined,
      download: order.download
        ? {
            ...order.download,
            expiresAt: order.download.tokenExpiry,
            token: order.download.downloadToken,
            downloadCount: order.download.downloadCount,
            maxDownloads: order.download.maxDownloads,
            tokenExpiry: order.download.tokenExpiry.toISOString(),
            lastDownloadAt: order.download.lastDownloadAt?.toISOString(),
          }
        : undefined,
      emailsSent: {
        orderConfirmation: order.emailsSent?.confirmation || false,
        downloadLink: order.emailsSent?.downloadLink || false,
      },
      createdAt: order.createdAt.toISOString(),
      updatedAt: order.updatedAt.toISOString(),
      paidAt: order.paidAt?.toISOString(),
      shippedAt: order.shippedAt?.toISOString(),
      deliveredAt: order.deliveredAt?.toISOString(),
      cancelledAt: order.cancelledAt?.toISOString(),
    }));

    return NextResponse.json({
      success: true,
      orders: serializedOrders,
    });
  } catch (error) {
    console.error("Error fetching orders:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch orders" },
      { status: 500 }
    );
  }
}

// POST /api/orders - Create a new order
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const session = await auth();

    // Validate required fields
    if (
      !body.productId ||
      !body.orderType ||
      !body.customerName ||
      !body.customerEmail ||
      !body.customerPhone
    ) {
      return NextResponse.json(
        { success: false, error: "Missing required fields" },
        { status: 400 }
      );
    }

    // Get product details
    const product = await ProductRepository.getProductById(body.productId);
    if (!product) {
      return NextResponse.json(
        { success: false, error: "Product not found" },
        { status: 404 }
      );
    }

    // Check product availability
    if (product.status !== "active") {
      return NextResponse.json(
        { success: false, error: "Product is not available" },
        { status: 400 }
      );
    }

    if (
      body.orderType !== "softcopy" &&
      body.orderType !== "paperback"
    ) {
      return NextResponse.json(
        { success: false, error: "Invalid product format" },
        { status: 400 },
      );
    }

    if (!productOffersFormat(product, body.orderType)) {
      return NextResponse.json(
        {
          success: false,
          error:
            body.orderType === "paperback"
              ? "Paperback is not available for this product"
              : "PDF is not available for this product",
        },
        { status: 400 },
      );
    }

    // Check stock for paperback
    if (body.orderType === "paperback") {
      const hasStock = await ProductRepository.checkStock(
        body.productId,
        "paperback",
        body.quantity || 1
      );
      if (!hasStock) {
        return NextResponse.json(
          { success: false, error: "Product is out of stock" },
          { status: 400 }
        );
      }

      // Validate delivery address
      if (!body.address || !body.city || !body.state || !body.country) {
        return NextResponse.json(
          {
            success: false,
            error: "Delivery address is required for paperback orders",
          },
          { status: 400 }
        );
      }
    }

    const quantity = body.quantity || 1;
    const promoCode = body.promoCode as string | undefined;

    if (promoCode) {
      const validation = validateSubmittedProductPromo({
        promoCode,
        orderType: body.orderType,
        productCategory: product.category,
        productSlug: product.slug,
        productTitle: product.title,
      });
      if (!validation.valid) {
        return NextResponse.json(
          { success: false, error: validation.error },
          { status: 400 },
        );
      }
    }

    const unitPrice = resolveProductUnitPrice({
      orderType: body.orderType,
      productCategory: product.category,
      productSlug: product.slug,
      productTitle: product.title,
      listSoftcopyPrice: product.pricing.softcopy.price,
      listPaperbackPrice: product.pricing.paperback.price,
      promoCode,
    });

    // Built-in promo codes (GH2026/BDG) take priority over automatic promos.
    const autoPromotion = promoCode
      ? null
      : await findAutoPromotionForPurchase({
          product,
          orderType: body.orderType,
          unitPrice,
          quantity,
          userId: session?.user?.id ?? null,
        });
    const totalAmount =
      unitPrice * quantity - (autoPromotion?.discountAmount ?? 0);

    // Generate unique reference for Paystack
    const paymentReference = `PAY-${Date.now()}-${uuidv4().slice(0, 8)}`;
    const idempotencyKey = uuidv4();

    // Build order data
    const orderData: Omit<
      OrderInterface,
      "_id" | "orderNumber" | "createdAt" | "updatedAt"
    > = {
      userId: session?.user?.id
        ? (session.user.id as unknown as import("mongodb").ObjectId)
        : undefined,
      customerEmail: body.customerEmail,
      customerName: body.customerName,
      customerPhone: body.customerPhone,
      productId: product._id!,
      productTitle: product.title,
      productThumbnail: product.thumbnail,
      orderType: body.orderType,
      unitPrice,
      quantity,
      totalAmount,
      currency: "NGN",
      payment: {
        reference: paymentReference,
        status: "pending",
        method: "card",
        amount: totalAmount,
        currency: "NGN",
      },
      status: "pending",
      emailsSent: {
        confirmation: false,
        downloadLink: false,
        shippingNotification: false,
        deliveryConfirmation: false,
      },
      customerNotes: body.customerNotes,
      idempotencyKey,
    };

    // Add delivery info for paperback
    if (body.orderType === "paperback") {
      const estimatedDeliveryDate = new Date();
      estimatedDeliveryDate.setDate(
        estimatedDeliveryDate.getDate() + product.pricing.paperback.deliveryDays
      );

      orderData.delivery = {
        address: body.address,
        city: body.city,
        state: body.state,
        postalCode: body.postalCode,
        country: body.country,
        deliveryNotes: body.deliveryNotes,
        estimatedDeliveryDate,
      };
    }

    const newOrder = await OrderRepository.createOrder(orderData);

    if (autoPromotion && newOrder._id) {
      try {
        await CouponRepository.recordUsage(
          new ObjectId(autoPromotion.couponId),
          autoPromotion.code,
          session?.user?.id ? new ObjectId(session.user.id) : null,
          { orderId: newOrder._id },
          autoPromotion.discountAmount,
        );
        revalidateTag(CACHE_TAGS.COUPONS);
      } catch (error) {
        console.error("Failed to record promo usage:", error);
      }
    }

    // Invalidate cache immediately
    revalidateTag(CACHE_TAGS.ORDERS);
    revalidateTag(CACHE_TAGS.PRODUCTS);
    revalidateTag(CACHE_TAGS.DASHBOARD);
    revalidateTag(CACHE_TAGS.ANALYTICS);

    return NextResponse.json(
      {
        success: true,
        data: {
          ...newOrder,
          _id: newOrder._id?.toString(),
          userId: newOrder.userId?.toString(),
          productId: newOrder.productId.toString(),
          createdAt: newOrder.createdAt.toISOString(),
          updatedAt: newOrder.updatedAt.toISOString(),
          download: newOrder.download
            ? {
                ...newOrder.download,
                tokenExpiry: newOrder.download.tokenExpiry.toISOString(),
              }
            : undefined,
        },
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("Error creating order:", error);
    return NextResponse.json(
      { success: false, error: "Failed to create order" },
      { status: 500 }
    );
  }
}
