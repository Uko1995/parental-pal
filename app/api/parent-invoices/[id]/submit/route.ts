import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { UserRepository } from "@/lib/UserRepository";
import { ParentInvoiceRepository } from "@/lib/ParentInvoiceRepository";
import { validateParentInvoiceLineItems } from "@/lib/parent-invoice";
import { sendParentInvoiceEmail } from "@/lib/parent-invoice-emails";

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const session = await auth();
  if (!session?.user?.email) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const user = await UserRepository.findByEmail(session.user.email);
  if (!user?._id) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  const invoice = await ParentInvoiceRepository.findById(id);
  if (!invoice) {
    return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
  }

  if (invoice.userId.toString() !== user._id.toString()) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  if (invoice.status !== "draft" && invoice.status !== "rejected") {
    return NextResponse.json(
      { error: "Invoice cannot be submitted in its current state" },
      { status: 400 },
    );
  }

  const validation = validateParentInvoiceLineItems(invoice.lineItems);
  if (!validation.ok) {
    return NextResponse.json({ errors: validation.errors }, { status: 400 });
  }

  const updated = await ParentInvoiceRepository.update(id, {
    status: "pending_payment",
    approval: {
      submittedAt: invoice.approval?.submittedAt ?? new Date(),
      rejectionReason: undefined,
    },
  });

  if (!updated) {
    return NextResponse.json(
      { error: "Failed to submit invoice" },
      { status: 500 },
    );
  }

  const emailResult = await sendParentInvoiceEmail(updated);

  return NextResponse.json({
    success: true,
    invoice: updated,
    emailSent: emailResult.success,
    sentTo: emailResult.sentTo,
    emailWarning: emailResult.success
      ? undefined
      : emailResult.error || "Invoice submitted, but the email could not be sent",
  });
}
