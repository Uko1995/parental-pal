import type { ParentInvoiceInterface } from "@/models/ParentInvoice";
import { UserRepository } from "@/lib/UserRepository";
import { emailTemplates, sendEmail } from "@/lib/email-service";
import {
  getBankTransferDetails,
  type BankTransferDetails,
} from "@/lib/bank-transfer-details";
import { formatServiceTypeLabel } from "@/lib/booking-revenue-stats";

export interface ParentInvoiceEmailResult {
  success: boolean;
  sentTo?: string;
  error?: string;
}

function uniqueChildNames(invoice: ParentInvoiceInterface): string[] {
  return [
    ...new Set(
      invoice.lineItems
        .map((item) => item.childName.trim())
        .filter(Boolean),
    ),
  ];
}

function invoiceServiceType(invoice: ParentInvoiceInterface): string {
  const types = [
    ...new Set(
      invoice.lineItems
        .map((item) => item.serviceType.trim())
        .filter(Boolean),
    ),
  ];
  if (types.length === 1) return types[0];
  if (types.length > 1) return types.map(formatServiceTypeLabel).join(", ");
  return "sessions";
}

function invoiceDateRange(invoice: ParentInvoiceInterface): {
  startDate?: string;
  endDate?: string;
} {
  const dates = invoice.lineItems
    .map((item) => item.date)
    .filter(Boolean)
    .sort();
  if (!dates.length) return {};
  return { startDate: dates[0], endDate: dates[dates.length - 1] };
}

function formatLineDescription(
  item: ParentInvoiceInterface["lineItems"][number],
): string {
  const parts = [
    item.date || undefined,
    item.childName || undefined,
    item.serviceType ? formatServiceTypeLabel(item.serviceType) : undefined,
    item.description || undefined,
  ].filter(Boolean);
  return parts.join(" — ");
}

export function resolveParentInvoiceDueDate(
  invoice: Pick<ParentInvoiceInterface, "paymentDueDate" | "createdAt">,
): Date {
  if (invoice.paymentDueDate) {
    return new Date(invoice.paymentDueDate);
  }
  const fallback = invoice.createdAt
    ? new Date(invoice.createdAt)
    : new Date();
  fallback.setDate(fallback.getDate() + 7);
  return fallback;
}

export function buildParentInvoiceEmail(
  invoice: ParentInvoiceInterface,
  parentName: string,
  bankTransfer?: BankTransferDetails,
): { subject: string; html: string; text: string } {
  const payUrl = `${process.env.NEXTAUTH_URL || ""}/profile?tab=invoices`;
  const children = uniqueChildNames(invoice).map((name) => ({ name }));
  const schedule = invoiceDateRange(invoice);
  const items = invoice.lineItems.map((item) => ({
    description: formatLineDescription(item),
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    total: item.total,
  }));

  return emailTemplates.invoice(parentName, {
    invoiceNumber: invoice.invoiceNumber,
    bookingId: invoice.invoiceNumber,
    referenceLabel: "Invoice",
    invoiceDate: invoice.createdAt ? new Date(invoice.createdAt) : new Date(),
    dueDate: resolveParentInvoiceDueDate(invoice),
    serviceType: invoiceServiceType(invoice),
    children,
    schedule,
    items,
    subtotal: invoice.subtotal,
    totalAmount: invoice.totalAmount,
    currency: invoice.currency === "NGN" ? "₦" : invoice.currency,
    paymentInstructions:
      "Please pay this invoice from your profile. Payment is due 5 days before your last session.",
    payUrl,
    bankTransfer,
    narrationReference: `Invoice ${invoice.invoiceNumber}`,
  });
}

export async function sendParentInvoiceEmail(
  invoice: ParentInvoiceInterface,
): Promise<ParentInvoiceEmailResult> {
  try {
    const parent = await UserRepository.findById(invoice.userId);
    const parentEmail = parent?.userData?.user?.email?.trim() || "";
    if (!parentEmail) {
      return { success: false, error: "Parent email not found" };
    }

    const parentName =
      parent?.userData?.user?.name?.trim() || "Valued Customer";
    const template = buildParentInvoiceEmail(
      invoice,
      parentName,
      await getBankTransferDetails(),
    );
    const result = await sendEmail({
      to: parentEmail,
      subject: template.subject,
      html: template.html,
      text: template.text,
    });

    if (!result.success) {
      return {
        success: false,
        sentTo: parentEmail,
        error: result.error || "Failed to send invoice email",
      };
    }

    return { success: true, sentTo: parentEmail };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to send invoice email",
    };
  }
}
