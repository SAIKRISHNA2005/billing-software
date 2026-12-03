import { describe, it, expect } from 'vitest';
import {
  parseToPaise,
  addPaise,
  subPaise,
  sumPaise,
  paiseToDecimalString,
  paiseToRupeesNumber,
  MAX_SAFE_PAISE,
  MAX_WHOLE_RUPEES,
} from './finance';
import { validatePaymentAmount, calculatePaymentStatus } from './paymentsHelper';

describe('Phase 8 Integer-Paise Finance Utility', () => {
  it('parses whole numbers, 1 decimal place, and 2 decimal places accurately', () => {
    expect(parseToPaise('100')).toBe(10000);
    expect(parseToPaise('100.00')).toBe(10000);
    expect(parseToPaise('125.5')).toBe(12550);
    expect(parseToPaise('125.50')).toBe(12550);
    expect(parseToPaise('0.01')).toBe(1);
    expect(parseToPaise('0.1')).toBe(10);
    expect(parseToPaise('0')).toBe(0);
    expect(parseToPaise('  250.75  ')).toBe(25075);
  });

  it('validates Indian comma grouping strictly', () => {
    expect(parseToPaise('1,000')).toBe(100000);
    expect(parseToPaise('10,000')).toBe(1000000);
    expect(parseToPaise('1,00,000')).toBe(10000000);
    expect(parseToPaise('12,34,567')).toBe(123456700);
    expect(parseToPaise('12,34,567.89')).toBe(123456789);

    expect(() => parseToPaise('1,00')).toThrow(/Indian comma grouping/);
    expect(() => parseToPaise('12,3456')).toThrow(/Indian comma grouping/);
    expect(() => parseToPaise('1,2,345')).toThrow(/Indian comma grouping/);
    expect(() => parseToPaise('12,34,56,7890')).toThrow(/Indian comma grouping/);
    expect(() => parseToPaise('100,000')).toThrow(/Indian comma grouping/);
  });

  it('rejects null, undefined, empty, whitespace, currency symbols, invalid chars, and >2 decimals', () => {
    expect(() => parseToPaise(null)).toThrow(/FINANCIAL_VALIDATION_ERROR/);
    expect(() => parseToPaise(undefined)).toThrow(/FINANCIAL_VALIDATION_ERROR/);
    expect(() => parseToPaise('')).toThrow(/FINANCIAL_VALIDATION_ERROR/);
    expect(() => parseToPaise('   ')).toThrow(/FINANCIAL_VALIDATION_ERROR/);
    expect(() => parseToPaise('₹100')).toThrow(/FINANCIAL_VALIDATION_ERROR/);
    expect(() => parseToPaise('$100.00')).toThrow(/FINANCIAL_VALIDATION_ERROR/);
    expect(() => parseToPaise('100abc')).toThrow(/FINANCIAL_VALIDATION_ERROR/);
    expect(() => parseToPaise('1e5')).toThrow(/FINANCIAL_VALIDATION_ERROR/);
    expect(() => parseToPaise('100.123')).toThrow(/More than two decimal places/);
    expect(() => parseToPaise('100.')).toThrow(/FINANCIAL_VALIDATION_ERROR/);
    expect(() => parseToPaise('.50')).toThrow(/FINANCIAL_VALIDATION_ERROR/);
  });

  it('enforces negative amount rules and zero rules', () => {
    expect(() => parseToPaise('-50.00')).toThrow(/Negative amounts/);
    expect(parseToPaise('-50.00', { allowNegative: true })).toBe(-5000);
    expect(() => parseToPaise('0', { allowZero: false })).toThrow(/greater than zero/);
  });

  it('rejects values exceeding max safe paise and verifies lossless rupee storage round-trip', () => {
    expect(parseToPaise('999999999999.99')).toBe(MAX_SAFE_PAISE);
    expect(() => parseToPaise('1000000000000.00')).toThrow(/exceeds maximum/);
    expect(() => parseToPaise('90071992547409.91')).toThrow(/exceeds maximum/);
    expect(() => parseToPaise('99999999999999999')).toThrow(/exceeds maximum/);
    expect(() => addPaise(MAX_SAFE_PAISE, 1)).toThrow(/overflow/);
    expect(() => subPaise(-MAX_SAFE_PAISE, 1)).toThrow(/overflow/);

    for (const sample of ['0.01', '0.10', '1.15', '20.30', '999.99', '1,00,000.01', '999999999999.99']) {
      const p1 = parseToPaise(sample);
      const storedNum = paiseToRupeesNumber(p1);
      const p2 = parseToPaise(storedNum);
      expect(p2).toBe(p1);
    }
  });

  it('performs exact integer-paise arithmetic with zero floating-point drift', () => {
    // Classic 0.1 + 0.2 !== 0.3 case
    const sum = addPaise(parseToPaise('0.1'), parseToPaise('0.2'));
    expect(sum).toBe(30);
    expect(paiseToDecimalString(sum)).toBe('0.30');
    expect(paiseToRupeesNumber(sum)).toBe(0.3);

    // Classic 19.99 + 0.01 + 100.05
    const total = sumPaise([
      parseToPaise('19.99'),
      parseToPaise('0.01'),
      parseToPaise('100.05'),
    ]);
    expect(total).toBe(12005);
    expect(paiseToDecimalString(total)).toBe('120.05');

    // Subtraction without float drift
    const rem = subPaise(parseToPaise('1000.10'), parseToPaise('999.90'));
    expect(rem).toBe(20);
    expect(paiseToDecimalString(rem)).toBe('0.20');
  });

  it('validates payment amounts and status in exact integer paise', () => {
    expect(validatePaymentAmount('100.00', '50.00', '150.00')).toEqual({ valid: true });
    expect(validatePaymentAmount('100.01', '50.00', '150.00').valid).toBe(false);
    expect(calculatePaymentStatus('150.00', '150.00')).toBe('PAID');
    expect(calculatePaymentStatus('50.00', '150.00')).toBe('PARTIAL');
    expect(calculatePaymentStatus('0.00', '150.00')).toBe('UNPAID');
  });
});
