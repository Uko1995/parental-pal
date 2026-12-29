import type { BookingInterface } from "@/models/Booking";
import type { ParentInvoiceInterface } from "@/models/ParentInvoice";
import type { UserInterface } from "@/models/User";
import { BookingRepository } from "@/lib/BookingRepository";
import { ParentInvoiceRepository } from "@/lib/ParentInvoiceRepository";
import { UserRepository } from "@/lib/UserRepository";
import { addDays, formatLocalDate } from "@/lib/booking-calendar";
import { formatPaymentDueDateLine } from "@/lib/booking-payment-due";
import {
  resolveBookingParentEmail,
  resolveBookingParentName,
} from "@/lib/booking-parent-email";
import { formatServiceTypeLabel } from "@/lib/booking-revenue-stats";
import { emailTemplates, sendEmail } from "@/lib/email-service";
import {
  getBankTransferDetails,
  type BankTransferDetails,
} from "@/lib/bank-transfer-details";

export type PaymentReminderType = "4_day" | "1_day";

export const REMINDER_OFFSETS: ReadonlyArray<{
  type: PaymentReminderType;
  days: number;
}> = [
  { type: "4_day", days: 4 },
  { type: "1_day", days: 1 },
];

export interface PaymentReminderSummary {
  sent: number;
  skipped: number;
  errors: number;
  details: Array<{
    bookingId?: string;
    invoiceId?: string;
    type: PaymentReminderType;
    ok: boolean;
    reason?: string;
  }>;
}

export function getTargetDueDatesForToday(today: Date): {
  fourDayDue: string;
  oneDayDue: string;
} {
  const todayStr = formatLocalDate(today);
  return {
    fourDayDue: addDays(todayStr, 4),
    oneDayDue: addDays(todayStr, 1),
  };
}

export function getDueDateForReminderType(
  today: Date,
  reminderType: PaymentReminderType,
): string {
  const offsets = getTargetDueDatesForToday(today);
  return reminderType === "4_day" ? offsets.fourDayDue : offsets.oneDayDue;
}

export function getDaysRemainingForReminderType(
  reminderType: PaymentReminderType,
): number {
  return reminderType === "4_day" ? 4 : 1;
}

export function wasReminderAlreadySent(
  record: Pick<BookingInterface, "paymentReminders">,
  reminderType: PaymentReminderType,
): boolean {
  if (reminderType === "4_day") {
    return Boolean(record.paymentReminders?.fourDaySentAt);
  }
  return Boolean(record.paymentReminders?.oneDaySentAt);
}

export function isEligibleForPaymentReminder(
  booking: BookingInterface,
  reminderType: PaymentReminderType,
  parentEmail: string,
): { ok: true } | { ok: false; reason: string } {
  if (booking.payment?.status !== "pending") {
    return { ok: false, reason: "payment not pending" };
  }
  if (!booking.payment.paymentDueDate) {
    return { ok: false, reason: "missing due date" };
  }
  if ((booking.pricing?.totalAmount ?? 0) <= 0) {
    return { ok: false, reason: "zero amount" };
  }
  if (booking.status === "cancelled" || booking.status === "completed") {
    return { ok: false, reason: "booking inactive" };
  }
  if (wasReminderAlreadySent(booking, reminderType)) {
    return { ok: false, reason: "already sent" };
  }
  if (!parentEmail) {
    return { ok: false, reason: "missing parent email" };
  }
  return { ok: true };
}

const PAYABLE_INVOICE_STATUSES = new Set(["pending_payment", "approved"]);

export function isEligibleForInvoicePaymentReminder(
  invoice: ParentInvoiceInterface,
  reminderType: PaymentReminderType,
  parentEmail: string,
): { ok: true } | { ok: false; reason: string } {
  if (invoice.payment?.status === "paid" || invoice.status === "paid") {
    return { ok: false, reason: "payment not pending" };
  }
  if (!PAYABLE_INVOICE_STATUSES.has(invoice.status)) {
    return { ok: false, reason: "invoice inactive" };
  }
  if (!invoice.paymentDueDate) {
    return { ok: false, reason: "missing due date" };
  }
  if ((invoice.totalAmount ?? 0) <= 0) {
    return { ok: false, reason: "zero amount" };
  }
  if (wasReminderAlreadySent(invoice, reminderType)) {
    return { ok: false, reason: "already sent" };
  }
  if (!parentEmail) {
    return { ok: false, reason: "missing parent email" };
  }
  return { ok: true };
}

export function buildPaymentReminderEmail(
  booking: BookingInterface,
  parentName: string,
  daysRemaining: number,
  bankTransfer?: BankTransferDetails,
): { subject: string; html: string; text: string } {
  const profileUrl = `${process.env.NEXTAUTH_URL || ""}/profile?tab=payments`;
  const serviceLabel = formatServiceTypeLabel(booking.serviceType);
  const amount = booking.pricing?.totalAmount ?? 0;
  const dueDate = booking.payment?.paymentDueDate;
  const dueLine = formatPaymentDueDateLine(dueDate);

  return emailTemplates.paymentReminder({
    parentName,
    serviceLabel,
    amount,
    dueDate: dueDate || "",
    dueLine,
    daysRemaining,
    profileUrl,
    bankTransfer,
    narrationReference: booking._id
      ? `Booking #${booking._id.toString()} (${serviceLabel})`
      : serviceLabel,
  });
}

function invoiceServiceLabel(invoice: ParentInvoiceInterface): string {
  const types = [
    ...new Set(
      (invoice.lineItems || [])
        .map((item) => item.serviceType.trim())
        .filter(Boolean),
    ),
  ];
  if (types.length === 1) return formatServiceTypeLabel(types[0]);
  if (types.length > 1) return types.map(formatServiceTypeLabel).join(", ");
  return "Session invoice";
}

export function buildInvoicePaymentReminderEmail(
  invoice: ParentInvoiceInterface,
  parentName: string,
  daysRemaining: number,
  bankTransfer?: BankTransferDetails,
): { subject: string; html: string; text: string } {
  const profileUrl = `${process.env.NEXTAUTH_URL || ""}/profile?tab=invoices`;
  const serviceLabel = invoiceServiceLabel(invoice);
  const dueDate = invoice.paymentDueDate;
  const dueLine = formatPaymentDueDateLine(dueDate);

  return emailTemplates.paymentReminder({
    parentName,
    serviceLabel,
    amount: invoice.totalAmount ?? 0,
    dueDate: dueDate || "",
    dueLine,
    daysRemaining,
    profileUrl,
    bankTransfer,
    narrationReference: `Invoice ${invoice.invoiceNumber} (${serviceLabel})`,
    ctaLabel: "Pay from Profile → Invoices",
    paymentCopy:
      "Please complete payment for this invoice. Payment is due 5 days before your last session.",
  });
}

export async function findBookingsNeedingReminder(
  dueDate: string,
): Promise<BookingInterface[]> {
  return BookingRepository.findUnpaidByPaymentDueDate(dueDate);
}

export async function findInvoicesNeedingReminder(
  dueDate: string,
): Promise<ParentInvoiceInterface[]> {
  return ParentInvoiceRepository.findUnpaidByPaymentDueDate(dueDate);
}

export async function processPaymentReminders(
  today: Date = new Date(),
): Promise<PaymentReminderSummary> {
  const summary: PaymentReminderSummary = {
    sent: 0,
    skipped: 0,
    errors: 0,
    details: [],
  };
  const sentAt = formatLocalDate(today);
  const userCache = new Map<string, UserInterface | null>();
  const bankTransfer = await getBankTransferDetails();

  for (const { type, days } of REMINDER_OFFSETS) {
    const dueDate = getDueDateForReminderType(today, type);
    const bookings = await findBookingsNeedingReminder(dueDate);

    for (const booking of bookings) {
      const bookingId = booking._id?.toString() || "unknown";
      let user: UserInterface | null = null;
      if (booking.userId) {
        const userId = booking.userId.toString();
        if (!userCache.has(userId)) {
          userCache.set(userId, await UserRepository.findById(userId));
        }
        user = userCache.get(userId) ?? null;
      }

      const parentEmail = resolveBookingParentEmail(booking, user);
      const eligibility = isEligibleForPaymentReminder(
        booking,
        type,
        parentEmail,
      );

      if (!eligibility.ok) {
        summary.skipped += 1;
        summary.details.push({
          bookingId,
          type,
          ok: false,
          reason: eligibility.reason,
        });
        continue;
      }

      const parentName = resolveBookingParentName(booking, user);
      const template = buildPaymentReminderEmail(
        booking,
        parentName,
        days,
        bankTransfer,
      );
      const result = await sendEmail({
        to: parentEmail,
        subject: template.subject,
        html: template.html,
        text: template.text,
      });

      if (!result.success) {
        summary.errors += 1;
        summary.details.push({
          bookingId,
          type,
          ok: false,
          reason: result.error || "email send failed",
        });
        continue;
      }

      if (booking._id) {
        await BookingRepository.markPaymentReminderSent(
          booking._id,
          type,
          sentAt,
        );
      }

      summary.sent += 1;
      summary.details.push({ bookingId, type, ok: true });
    }

    const invoices = await findInvoicesNeedingReminder(dueDate);

    for (const invoice of invoices) {
      const invoiceId = invoice._id?.toString() || "unknown";
      let user: UserInterface | null = null;
      if (invoice.userId) {
        const userId = invoice.userId.toString();
        if (!userCache.has(userId)) {
          userCache.set(userId, await UserRepository.findById(userId));
        }
        user = userCache.get(userId) ?? null;
      }

      const parentEmail = user?.userData?.user?.email?.trim() || "";
      const eligibility = isEligibleForInvoicePaymentReminder(
        invoice,
        type,
        parentEmail,
      );

      if (!eligibility.ok) {
        summary.skipped += 1;
        summary.details.push({
          invoiceId,
          type,
          ok: false,
          reason: eligibility.reason,
        });
        continue;
      }

      const parentName =
        user?.userData?.user?.name?.trim() || "Valued Customer";
      const template = buildInvoicePaymentReminderEmail(
        invoice,
        parentName,
        days,
        bankTransfer,
      );
      const result = await sendEmail({
        to: parentEmail,
        subject: template.subject,
        html: template.html,
        text: template.text,
      });

      if (!result.success) {
        summary.errors += 1;
        summary.details.push({
          invoiceId,
          type,
          ok: false,
          reason: result.error || "email send failed",
        });
        continue;
      }

      if (invoice._id) {
        await ParentInvoiceRepository.markPaymentReminderSent(
          invoice._id,
          type,
          sentAt,
        );
      }

      summary.sent += 1;
      summary.details.push({ invoiceId, type, ok: true });
    }
  }

  return summary;
}
