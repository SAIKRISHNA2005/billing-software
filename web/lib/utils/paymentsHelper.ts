import { parseToPaise, subPaise, paiseToDecimalString } from './finance';

export interface BillPaymentItem {
  id: string;
  billId: string;
  amount: number;
  paymentDate: string;
  paymentMode: string;
}

export function validatePaymentAmount(
  newAmount: number | string,
  currentPaid: number | string,
  billTotal: number | string
): { valid: boolean; error?: string } {
  let newPaise: number;
  let paidPaise: number;
  let totalPaise: number;
  try {
    newPaise = parseToPaise(newAmount, { allowNegative: false, allowZero: false });
    paidPaise = parseToPaise(currentPaid ?? 0, { allowNegative: false, allowZero: true });
    totalPaise = parseToPaise(billTotal ?? 0, { allowNegative: false, allowZero: true });
  } catch (err: any) {
    return { valid: false, error: err?.message || 'Payment amount must be greater than zero' };
  }

  const remainingPaise = subPaise(totalPaise, paidPaise);
  if (newPaise > remainingPaise) {
    return {
      valid: false,
      error: `Payment amount (₹${paiseToDecimalString(newPaise)}) exceeds remaining balance (₹${paiseToDecimalString(Math.max(0, remainingPaise))})`,
    };
  }

  return { valid: true };
}

export function calculatePaymentStatus(totalPaid: number | string, billTotal: number | string): 'UNPAID' | 'PARTIAL' | 'PAID' {
  const paidPaise = parseToPaise(totalPaid ?? 0, { allowNegative: false, allowZero: true });
  const totalPaise = parseToPaise(billTotal ?? 0, { allowNegative: false, allowZero: true });
  if (paidPaise >= totalPaise && totalPaise > 0) return 'PAID';
  if (paidPaise > 0) return 'PARTIAL';
  return 'UNPAID';
}
