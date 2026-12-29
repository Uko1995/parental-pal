import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ParentInvoiceInterface } from "@/models/ParentInvoice";
import { ObjectId } from "mongodb";
import {
  buildParentInvoiceEmail,
  resolveParentInvoiceDueDate,
} from "./parent-invoice-emails";

const invoice = {
  _id: new ObjectId(),
  userId: new ObjectId(),
  invoiceNumber: "PINV-123",
  status: "pending_payment",
  lineItems: [
    {
      date: "2026-10-10",
      childName: "Ada",
      serviceType: "tutoring",
      description: "Math session",
      quantity: 1,
      unitPrice: 15000,
      total: 15000,
      sessionKind: "future",
    },
    {
      date: "2026-10-12",
      childName: "Ada",
      serviceType: "tutoring",
      description: "English session",
      quantity: 2,
      unitPrice: 15000,
      total: 30000,
      sessionKind: "future",
    },
  ],
  subtotal: 45000,
  totalAmount: 45000,
  currency: "NGN",
  paymentDueDate: "2026-10-07",
  payment: { status: "pending" },
  createdAt: new Date("2026-10-01"),
  updatedAt: new Date("2026-10-01"),
} as ParentInvoiceInterface;

describe("parent invoice emails", () => {
  it("uses the stored payment due date", () => {
    const due = resolveParentInvoiceDueDate(invoice);
    assert.equal(due.getFullYear(), 2026);
    assert.equal(due.getMonth(), 9);
    assert.equal(due.getDate(), 7);
  });

  it("builds invoice email content for session line items", () => {
    const email = buildParentInvoiceEmail(invoice, "Jane Doe");
    assert.match(email.subject, /PINV-123/);
    assert.match(email.html, /Invoice/);
    assert.match(email.html, /Ada/);
    assert.match(email.html, /Math session/);
    assert.match(email.html, /English session/);
    assert.match(email.html, /₦45,000/);
    assert.match(email.html, /Pay from Profile → Invoices/);
    assert.match(email.html, /profile\?tab=invoices/);
    assert.match(email.text, /PINV-123/);
    assert.match(email.text, /Pay from Profile → Invoices/);
  });
});
