export interface CustomChargeItem {
  name: string;
  amount: number;
}

export interface BillChargeItem {
  sNo?: number;
  description: string;
  descriptionHtml?: string;
  freightFormula?: string;
  freightCharges?: number | null;
  otherFormula?: string;
  otherCharges?: number | null;
  haltingFormula?: string;
  haltingCharges?: number | null;
  advance?: number | null;
  customCharges?: CustomChargeItem[];
  rate?: number | null;
  amount: number;
}

export interface BillContainerRow {
  vehicleNumber: string;
  containerNumber: string;
  sealNumber?: string;
  enquiryRef?: string;
}

export interface BillData {
  id: string;
  billNumber: string;
  billDate: string; // Formatted as DD-MM-YYYY
  rawDate?: string;
  financialYear: string;
  status: string;

  // Billed To Section
  client: {
    id?: string;
    name: string;
    address: string;
    gstin?: string;
    pan?: string;
  };

  // Company Details
  company: {
    id?: string;
    name: string;
    address: string;
    gstin: string;
    pan: string;
    phone?: string;
    email?: string;
    bankName?: string;
    accountNo?: string;
    ifscCode?: string;
    branch?: string;
  };

  // Bill Details Section
  loadType: 'Import' | 'Export' | 'Empty' | 'Offload' | 'Flatrack' | string;
  loadTypes?: string[];
  containerFrom: string;
  containerTo: string;
  routeText: string;

  truckCount20: number;
  truckCount40: number;

  truckNumbers: string[];
  containerNumbers: string[];
  containersTable?: BillContainerRow[];

  // Dynamic Charges Table
  charges: BillChargeItem[];

  // Column Totals
  totals: {
    freightTotal: number;
    otherChargesTotal: number;
    haltingTotal: number;
    advanceTotal: number;
    rateTotal?: number;
    subtotal?: number;
    taxAmount?: number;
    paidAmount?: number;
    pendingAmount?: number;
    outstandingAmount?: number;
    grandTotal: number;
  };

  /**
   * Authoritative source used for invoice financial figures.
   * - PERSISTED_BILL_ITEMS: processed bill using persisted bill_items snapshot
   * - PERSISTED_BILL_HEADER_FALLBACK: historical processed bill lacking bill_items, using persisted bill header totals
   * - DRAFT_DERIVED_FROM_ENQUIRY: mutable draft / unbilled preview derived from enquiry fields
   */
  snapshotSource?: 'PERSISTED_BILL_ITEMS' | 'PERSISTED_BILL_HEADER_FALLBACK' | 'DRAFT_DERIVED_FROM_ENQUIRY';
  snapshotWarning?: string;
  balanceReconciliationConflict?: boolean;
  storedOutstandingAmount?: number;
  paymentStatus?: string;

  // Number to words
  totalInWords: string;

  // Static Asset Overrides (optional base64 or file paths)
  assets?: {
    headerImage?: string;
    sealImage?: string;
    signatureImage?: string;
    sealAndSignatureImage?: string;
  };
}
