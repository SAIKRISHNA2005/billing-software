'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Form,
  Input,
  InputNumber,
  DatePicker,
  Select,
  Button,
  Card,
  Row,
  Col,
  Typography,
  Alert,
  Space,
  Divider,
  Modal,
  message,
  AutoComplete,
  Steps,
  Tag,
  Collapse,
  Badge,
  Descriptions,
  Grid,
  App,
} from 'antd';
import {
  SaveOutlined,
  ClockCircleOutlined,
  DollarOutlined,
  CarOutlined,
  InfoCircleOutlined,
  LockOutlined,
  UnlockOutlined,
  WarningOutlined,
  ArrowLeftOutlined,
  ArrowRightOutlined,
  CheckCircleOutlined,
  UserOutlined,
  FileTextOutlined,
  WalletOutlined,
  CompassOutlined,
  EditOutlined,
  PlusOutlined,
  DeleteOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { useRouter } from 'next/navigation';
import { AsyncMasterSelect } from '@/components/common/AsyncMasterSelect';
import { computeVendorPayable } from '@/lib/utils/vendorFinance';
import { formatCurrencyINR, formatDate } from '@/lib/utils/format';
import { isValidVehicleNumber, isValidDriverPhone } from '@/lib/utils/masterValidation';
import { isValidContainerNumber } from '@/lib/utils/enquiryValidation';
import { apiClient } from '@/lib/api/client';
import { ActionConfirmPopover } from '@/components/common/ActionConfirmPopover';
import { extractContainersFromEnquiry, cleanEnquiryComments, embedContainersInComments } from '@/lib/utils/enquiryContainers';
import { useAutoSaveDraft } from '@/hooks/useAutoSaveDraft';
import { DraftRecoveryBanner } from '@/components/common/DraftRecoveryBanner';

const { Title, Text, Paragraph } = Typography;
const { useBreakpoint } = Grid;

export interface EnquiryFormProps {
  initialValues?: Record<string, any>;
  isEdit?: boolean;
  onSubmit: (values: Record<string, any>, options?: { idempotencyKey?: string }) => Promise<void>;
  loading?: boolean;
}

export interface ContainerDetail {
  containerNumber?: string;
  sealNumber?: string;
  vehicleNumber?: string;
  driverName?: string;
  driverPhone?: string;
}

const STEPS = [
  { key: 'basic', title: 'Basic Details', textTitle: 'Basic Details', icon: <InfoCircleOutlined /> },
  {
    key: 'client',
    textTitle: 'Client / Party',
    title: (
      <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', lineHeight: 1.15 }}>
        <span>Client /</span>
        <span>Party</span>
      </span>
    ),
    icon: <UserOutlined />,
  },
  {
    key: 'container',
    textTitle: 'Vehicle & Container',
    title: (
      <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', lineHeight: 1.15 }}>
        <span>Vehicle &amp;</span>
        <span>Container</span>
      </span>
    ),
    icon: <CarOutlined />,
  },
  { key: 'movement', title: 'Gate Movement', textTitle: 'Gate Movement', icon: <ClockCircleOutlined /> },
  { key: 'charges', title: 'Charges', textTitle: 'Charges', icon: <DollarOutlined /> },
  { key: 'vendor', title: 'Vendor Details', textTitle: 'Vendor Details', icon: <WalletOutlined /> },
  {
    key: 'route',
    textTitle: 'Route & Invoicing',
    title: (
      <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', lineHeight: 1.15 }}>
        <span>Route &amp;</span>
        <span>Invoicing</span>
      </span>
    ),
    icon: <CompassOutlined />,
  },
  { key: 'review', title: 'Review', textTitle: 'Review', icon: <CheckCircleOutlined /> },
];

export const EnquiryForm: React.FC<EnquiryFormProps> = ({
  initialValues,
  isEdit = false,
  onSubmit,
  loading = false,
}) => {
  const [form] = Form.useForm();
  const router = useRouter();
  const { modal } = App.useApp();
  const screens = useBreakpoint();
  const isMobile = !screens.md;

  // Active step index (0 to 7)
  const [currentStep, setCurrentStep] = useState(0);

  // Guard for billed enquiries
  const initialStage = initialValues?.stage || 'COMPLETED';
  const isBilledStage = initialStage === 'BILLING' || initialStage === 'PROCESSED';
  const [isUnlocked, setIsUnlocked] = useState(!isBilledStage);

  // Unsaved changes tracking
  const [isDirty, setIsDirty] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [selectedLabels, setSelectedLabels] = useState<{
    company?: string;
    client?: string;
    vendor?: string;
  }>({
    company: initialValues?.companyName,
    client: initialValues?.clientName,
    vendor: initialValues?.vendorName,
  });

  // Expandable sections inside steps
  const [showExtraAddress, setShowExtraAddress] = useState(false);

  // AutoComplete options for vehicle, driver, container
  const [vehicleOptions, setVehicleOptions] = useState<{ value: string; label: string; item?: any }[]>([]);
  const [driverOptions, setDriverOptions] = useState<{ value: string; label: string; item?: any }[]>([]);
  const [containerOptions, setContainerOptions] = useState<{ value: string; label: string; item?: any }[]>([]);

  // Direct reactive state for container count (guarantees instantaneous UI updates)
  const [containersCount, setContainersCount] = useState<number>(1);
  const watchedLoadingType = Form.useWatch('loadingType', form);
  const watchedContainerSize = Form.useWatch('containerSize', form);
  const watchedCompanyId = Form.useWatch('companyId', form);
  const watchedClientId = Form.useWatch('clientId', form);
  const watchedVendorId = Form.useWatch('vendorId', form);
  const watchedPaidStatus = Form.useWatch('paidStatus', form);

  const loadingType = (watchedLoadingType !== undefined ? watchedLoadingType : form.getFieldValue('loadingType')) || 'Import';
  const containerSize = (watchedContainerSize !== undefined ? watchedContainerSize : form.getFieldValue('containerSize')) || '40 FT';
  const companyId = watchedCompanyId !== undefined ? watchedCompanyId : form.getFieldValue('companyId');
  const clientId = watchedClientId !== undefined ? watchedClientId : form.getFieldValue('clientId');
  const vendorId = watchedVendorId !== undefined ? watchedVendorId : form.getFieldValue('vendorId');
  const paidStatus = (watchedPaidStatus !== undefined ? watchedPaidStatus : form.getFieldValue('paidStatus')) || 'Unpaid';

  // Watch money fields with fallback to form.getFieldValue for unmounted steps
  const watchedFreight = Form.useWatch('freightAmount', form);
  const watchedAdvance = Form.useWatch('advanceAmount', form);
  const watchedExtraAdvance = Form.useWatch('extraAdvance', form);
  const watchedDiesel = Form.useWatch('dieselAmount', form);
  const watchedHaltingDays = Form.useWatch('haltingDays', form);
  const watchedHaltingAmount = Form.useWatch('haltingAmount', form);
  const watchedOtherCharges = Form.useWatch('otherCharges', form);
  const watchedBonus = Form.useWatch('bonus', form);

  const freightAmount = Number(watchedFreight !== undefined ? watchedFreight : (form.getFieldValue('freightAmount') ?? 0)) || 0;
  const advanceAmount = Number(watchedAdvance !== undefined ? watchedAdvance : (form.getFieldValue('advanceAmount') ?? 0)) || 0;
  const extraAdvance = Number(watchedExtraAdvance !== undefined ? watchedExtraAdvance : (form.getFieldValue('extraAdvance') ?? 0)) || 0;
  const dieselAmount = Number(watchedDiesel !== undefined ? watchedDiesel : (form.getFieldValue('dieselAmount') ?? 0)) || 0;
  const haltingDays = parseInt(String(watchedHaltingDays !== undefined ? watchedHaltingDays : (form.getFieldValue('haltingDays') ?? 0)), 10) || 0;
  const haltingAmount = Number(watchedHaltingAmount !== undefined ? watchedHaltingAmount : (form.getFieldValue('haltingAmount') ?? 0)) || 0;
  const otherCharges = Number(watchedOtherCharges !== undefined ? watchedOtherCharges : (form.getFieldValue('otherCharges') ?? 0)) || 0;
  const bonus = Number(watchedBonus !== undefined ? watchedBonus : (form.getFieldValue('bonus') ?? 0)) || 0;

  // Additional containers state (for container 2..N)
  const [extraContainers, setExtraContainers] = useState<ContainerDetail[]>([]);

  // Function to sync containers count and extraContainers array synchronously
  const syncContainersCount = useCallback((newTotal: number) => {
    const total = Math.max(1, Math.min(15, newTotal));
    setContainersCount(total);
    form.setFieldsValue({ noOfContainers: total });

    const targetExtra = total - 1;
    setExtraContainers((prev) => {
      if (prev.length === targetExtra) return prev;
      if (prev.length < targetExtra) {
        const next = [...prev];
        for (let i = prev.length; i < targetExtra; i++) {
          next.push({
            containerNumber: '',
            sealNumber: '',
            vehicleNumber: '',
            driverName: '',
            driverPhone: '',
          });
        }
        return next;
      }
      return prev.slice(0, targetExtra);
    });
  }, [form]);

  // Handler: Add another container directly from button click
  const handleAddContainer = () => {
    setExtraContainers((prev) => {
      const next = [
        ...prev,
        {
          containerNumber: '',
          sealNumber: '',
          vehicleNumber: '',
          driverName: '',
          driverPhone: '',
        },
      ];
      const newTotal = next.length + 1;
      setContainersCount(newTotal);
      form.setFieldsValue({ noOfContainers: newTotal });
      return next;
    });
    setIsDirty(true);
  };

  // Handler: Remove a specific container
  const handleRemoveContainer = (indexToRemove: number) => {
    setExtraContainers((prev) => {
      const next = prev.filter((_, i) => i !== indexToRemove);
      const newTotal = next.length + 1;
      setContainersCount(newTotal);
      form.setFieldsValue({ noOfContainers: newTotal });
      return next;
    });
    setIsDirty(true);
  };

  // Synchronize 20FT / 40FT Truck Counts in Section 7 based on Section 1 containerSize & containersCount
  useEffect(() => {
    const count = parseInt(String(containersCount || 1), 10) || 1;
    const sizeStr = String(containerSize || '');
    if (sizeStr.includes('20')) {
      form.setFieldsValue({
        truckCount20: count,
        truckCount40: 0,
      });
    } else if (sizeStr.includes('40')) {
      form.setFieldsValue({
        truckCount20: 0,
        truckCount40: count,
      });
    }
  }, [containerSize, containersCount, form]);

  // Live vendor payable computation (official formula: D7)
  const vendorFinance = useMemo(() => {
    return computeVendorPayable({
      advanceAmount,
      extraAdvance,
      dieselAmount,
      haltingAmount,
      bonus,
    });
  }, [advanceAmount, extraAdvance, dieselAmount, haltingAmount, bonus]);

  // Dynamic Custom Charges state (pairs of Custom Charge Name and Value)
  const [customCharges, setCustomCharges] = useState<{ name: string; amount: number }[]>([]);

  const handleNumCustomChargesChange = (count: number) => {
    const targetCount = Math.max(0, count);
    form.setFieldsValue({ numCustomCharges: targetCount });
    setCustomCharges((prev) => {
      if (prev.length === targetCount) return prev;
      if (prev.length < targetCount) {
        const next = [...prev];
        for (let i = prev.length; i < targetCount; i++) {
          next.push({ name: '', amount: 0 });
        }
        return next;
      }
      return prev.slice(0, targetCount);
    });
  };

  const handleAddCustomCharge = () => {
    setCustomCharges((prev) => {
      const next = [...prev, { name: '', amount: 0 }];
      form.setFieldsValue({ numCustomCharges: next.length });
      return next;
    });
  };

  const handleRemoveCustomCharge = (index: number) => {
    setCustomCharges((prev) => {
      const next = prev.filter((_, i) => i !== index);
      form.setFieldsValue({ numCustomCharges: next.length });
      return next;
    });
  };

  const handleCustomChargeChange = (index: number, field: 'name' | 'amount', value: any) => {
    setCustomCharges((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], [field]: value };
      return next;
    });
  };

  const customChargesTotal = useMemo(() => {
    return customCharges.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
  }, [customCharges]);

  // Client total charges including custom charges
  const clientTotalCharges = useMemo(() => {
    const f = Number(freightAmount) || 0;
    const h = Number(haltingAmount) || 0;
    const o = Number(otherCharges) || 0;
    const c = customChargesTotal;
    return Math.round((f + h + o + c) * 100) / 100;
  }, [freightAmount, haltingAmount, otherCharges, customChargesTotal]);

  const draft = useAutoSaveDraft({
    formType: 'enquiry',
    entityId: isEdit ? (initialValues?.id ? String(initialValues.id) : null) : null,
    form,
    baseUpdatedAt: isEdit ? (initialValues?.updatedAt ? String(initialValues.updatedAt) : null) : null,
    extraData: {
      customCharges,
      extraContainers,
      containersCount,
      currentStep,
    },
    onRestoreExtra: (extra) => {
      if (Array.isArray(extra.customCharges)) {
        setCustomCharges(extra.customCharges as { name: string; amount: number }[]);
      }
      if (Array.isArray(extra.extraContainers)) {
        setExtraContainers(extra.extraContainers as ContainerDetail[]);
      }
      if (typeof extra.containersCount === 'number' && extra.containersCount >= 1) {
        setContainersCount(extra.containersCount);
      }
      if (typeof extra.currentStep === 'number' && extra.currentStep >= 0 && extra.currentStep < STEPS.length) {
        setCurrentStep(extra.currentStep);
      }
      setIsDirty(true);
    },
  });

  // Persist wizard step transitions and non-Form.Item state (extraContainers, customCharges)
  useEffect(() => {
    if (!isDirty) return;
    draft.scheduleSave();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentStep, extraContainers, customCharges, containersCount]);

  // Load type-ahead lookup suggestions on mount
  useEffect(() => {
    async function loadLookups() {
      try {
        const [vRes, dRes, cRes] = await Promise.all([
          apiClient.get<any>('/master/vehicles?lookup=true&limit=100'),
          apiClient.get<any>('/master/drivers?lookup=true&limit=100'),
          apiClient.get<any>('/master/containers?lookup=true&limit=100'),
        ]);

        if (vRes.data?.success && Array.isArray(vRes.data?.data)) {
          setVehicleOptions(
            vRes.data.data.map((item: any) => ({
              value: item.vehicleNumber || item.label,
              label: `${item.label || item.vehicleNumber}${item.vendorName ? ` (${item.vendorName})` : ''}`,
              item,
            }))
          );
        }

        if (dRes.data?.success && Array.isArray(dRes.data?.data)) {
          setDriverOptions(
            dRes.data.data.map((item: any) => ({
              value: item.name,
              label: `${item.name} (${item.phone})`,
              item,
            }))
          );
        }

        if (cRes.data?.success && Array.isArray(cRes.data?.data)) {
          setContainerOptions(
            cRes.data.data.map((item: any) => {
              const baseLabel = String(item.label || item.containerNumber || '').trim();
              const typeText = item.containerType ? String(item.containerType).trim() : '';
              const label =
                typeText && !baseLabel.toUpperCase().includes(typeText.toUpperCase())
                  ? `${baseLabel} (${typeText})`
                  : baseLabel;
              return {
                value: item.containerNumber || item.label,
                label,
                item,
              };
            })
          );
        }
      } catch (err) {
        console.error('Failed to load asset lookups', err);
      }
    }
    loadLookups();
  }, []);

  // Format initial values into form
  useEffect(() => {
    let active = true;
    if (initialValues) {
      const formatted: Record<string, any> = { ...initialValues };

      if (initialValues.date) {
        formatted.date = dayjs(initialValues.date, 'DD-MM-YYYY').isValid()
          ? dayjs(initialValues.date, 'DD-MM-YYYY')
          : dayjs(initialValues.date);
      } else {
        formatted.date = dayjs();
      }

      if (initialValues.bookingDate) {
        formatted.bookingDate = dayjs(initialValues.bookingDate, 'DD-MM-YYYY').isValid()
          ? dayjs(initialValues.bookingDate, 'DD-MM-YYYY')
          : dayjs(initialValues.bookingDate);
      }

      if (initialValues.paymentDate) {
        formatted.paymentDate = dayjs(initialValues.paymentDate, 'DD-MM-YYYY').isValid()
          ? dayjs(initialValues.paymentDate, 'DD-MM-YYYY')
          : dayjs(initialValues.paymentDate);
      }

      if (initialValues.amountReceivedDate) {
        formatted.amountReceivedDate = dayjs(initialValues.amountReceivedDate, 'DD-MM-YYYY').isValid()
          ? dayjs(initialValues.amountReceivedDate, 'DD-MM-YYYY')
          : dayjs(initialValues.amountReceivedDate);
      }

      if (initialValues.shipmentDate) {
        formatted.shipmentDate = dayjs(initialValues.shipmentDate, 'DD-MM-YYYY').isValid()
          ? dayjs(initialValues.shipmentDate, 'DD-MM-YYYY')
          : dayjs(initialValues.shipmentDate);
      }

      if (initialValues.invoiceDate) {
        formatted.invoiceDate = dayjs(initialValues.invoiceDate, 'DD-MM-YYYY').isValid()
          ? dayjs(initialValues.invoiceDate, 'DD-MM-YYYY')
          : dayjs(initialValues.invoiceDate);
      }

      // Movement gate times
      const mov = initialValues.movement || {};
      const timeKeys = [
        'companyInTime',
        'companyOutTime',
        'printInTime',
        'printOutTime',
        'portInTime',
        'portOutTime',
      ];
      timeKeys.forEach((key) => {
        const val = mov[key] || initialValues[key];
        if (val) {
          formatted[key] = dayjs(val, 'DD-MM-YYYY hh:mm A').isValid()
            ? dayjs(val, 'DD-MM-YYYY hh:mm A')
            : dayjs(val).isValid()
            ? dayjs(val)
            : undefined;
        }
      });

      // Default containerSize & noOfContainers
      if (!formatted.noOfContainers) formatted.noOfContainers = 1;
      if (!formatted.containerSize) formatted.containerSize = '40 FT';
      if (!formatted.loadingType) formatted.loadingType = 'Import';
      if (!formatted.movementStatus) formatted.movementStatus = mov.movementStatus || 'NOT_MOVED';
      if (!formatted.shippingStatus) formatted.shippingStatus = mov.shippingStatus || 'PENDING';
      if (!formatted.paidStatus) formatted.paidStatus = 'Unpaid';
      // DEF-6: Hydrate Client Billing Rate from freightAmount when backend schema omits billAmount
      if (
        (formatted.billAmount === undefined || formatted.billAmount === null || formatted.billAmount === '') &&
        formatted.freightAmount !== undefined &&
        formatted.freightAmount !== null &&
        formatted.freightAmount !== ''
      ) {
        formatted.billAmount = Number(formatted.freightAmount) || 0;
      }
      // DEF-6: Hydrate Payment Mode from alternate saved keys without clobbering explicit values
      if (!formatted.paymentType) {
        const savedMode = initialValues.paymentType || initialValues.paymentMode || initialValues.paidMode;
        if (savedMode) formatted.paymentType = savedMode;
      }

      // Clean comments for UI display
      if (formatted.comments) {
        formatted.comments = cleanEnquiryComments(formatted.comments);
      }

      // Multiple containers restore using robust extractor
      let nextContainersCount = 1;
      let nextExtraContainers: ContainerDetail[] = [];
      const extractedAllContainers = extractContainersFromEnquiry(initialValues);
      if (extractedAllContainers.length > 1) {
        nextExtraContainers = extractedAllContainers.slice(1);
        formatted.noOfContainers = extractedAllContainers.length;
        nextContainersCount = extractedAllContainers.length;
        // Ensure primary fields reflect container 1 if present
        if (!formatted.containerNumber && extractedAllContainers[0].containerNumber) {
          formatted.containerNumber = extractedAllContainers[0].containerNumber;
        }
        if (!formatted.vehicleNumber && extractedAllContainers[0].vehicleNumber) {
          formatted.vehicleNumber = extractedAllContainers[0].vehicleNumber;
        }
        if (!formatted.sealNumber && extractedAllContainers[0].sealNumber) {
          formatted.sealNumber = extractedAllContainers[0].sealNumber;
        }
      } else if (Array.isArray(initialValues.containers) && initialValues.containers.length > 1) {
        nextExtraContainers = initialValues.containers.slice(1);
        formatted.noOfContainers = initialValues.containers.length;
        nextContainersCount = initialValues.containers.length;
      } else if (formatted.noOfContainers && Number(formatted.noOfContainers) > 1) {
        const count = parseInt(String(formatted.noOfContainers), 10) || 1;
        nextContainersCount = count;
        const extras: ContainerDetail[] = [];
        for (let i = 1; i < count; i++) {
          extras.push({
            containerNumber: '',
            sealNumber: '',
            vehicleNumber: '',
            driverName: '',
            driverPhone: '',
          });
        }
        nextExtraContainers = extras;
      } else {
        // defaults already 1 / []
      }

      // Custom charges restore
      let restoredCustom: { name: string; amount: number }[] = [];
      if (Array.isArray(initialValues.customCharges)) {
        restoredCustom = initialValues.customCharges;
      } else if (typeof initialValues.customCharges === 'string' && initialValues.customCharges.trim()) {
        try {
          const parsed = JSON.parse(initialValues.customCharges);
          if (Array.isArray(parsed)) restoredCustom = parsed;
        } catch (parseErr) {
        console.warn('[EnquiryForm] Invalid initial customCharges JSON:', parseErr);
      }
      }
      formatted.numCustomCharges = restoredCustom.length;

      form.setFieldsValue(formatted);
      queueMicrotask(() => {
        if (!active) return;
        setContainersCount(nextContainersCount);
        setExtraContainers(nextExtraContainers);
        if (restoredCustom.length > 0) {
          setCustomCharges(restoredCustom);
        }
      });
    } else {
      // Default new enquiry
      const currentYear = new Date().getFullYear();
      const defaultInvoiceNum = `INV-${currentYear}-001`;
      form.setFieldsValue({
        date: dayjs(),
        loadingType: 'Import',
        containerSize: '40 FT',
        noOfContainers: 1,
        truckCount20: 0,
        truckCount40: 1,
        invoiceDate: dayjs(),
        invoiceNumber: defaultInvoiceNum,
        freightAmount: 0,
        dieselAmount: 0,
        advanceAmount: 0,
        extraAdvance: 0,
        haltingDays: 0,
        haltingAmount: 0,
        otherCharges: 0,
        numCustomCharges: 0,
        bonus: 0,
        paidStatus: 'Unpaid',
        movementStatus: 'NOT_MOVED',
        shippingStatus: 'PENDING',
        paymentType: 'Cash',
      });

      // Preview live sequential invoice number from server
      apiClient.get<any>('/enquiries/next-number')
        .then((res) => {
          if (active && res.data?.success && res.data.data?.nextInvoiceNumber) {
            form.setFieldsValue({
              invoiceNumber: res.data.data.nextInvoiceNumber,
            });
          }
        })
        .catch(() => {
          // Keep default INV-YYYY-001
        });
    }
    return () => {
      active = false;
    };
  }, [initialValues, form]);

  // Warn on window reload if dirty
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);

  // "Set now" helper for movement times
  const handleSetNow = (fieldName: string) => {
    form.setFieldsValue({ [fieldName]: dayjs() });
    setIsDirty(true);
    message.success(`Set ${fieldName} to current time`);
  };

  // Handle vehicle selected from auto-complete (do not silently auto-assign vendorId — DEF-6)
  const handleSelectVehicle = (_value: string, _option: any) => {
    void _value;
    void _option;
  };

  // Handle driver selected from auto-complete
  const handleSelectDriver = (value: string, option: any) => {
    if (option.item?.phone !== undefined && option.item?.phone !== null) {
      form.setFieldsValue({
        driverName: option.item.name,
        driverPhone: String(option.item.phone).trim(),
      });
    }
  };

  // Handle client selection and pre-fill address/GST if available
  const handleClientChange = (_clientId: string, item?: any) => {
    setSelectedLabels((prev) => ({ ...prev, client: item?.label || undefined }));
    if (item) {
      if (item.address && !form.getFieldValue('clientAddress')) {
        form.setFieldsValue({ clientAddress: item.address });
      }
      if (item.gstin && !form.getFieldValue('clientGstin')) {
        form.setFieldsValue({ clientGstin: item.gstin });
      }
      if (item.companyId && !form.getFieldValue('companyId')) {
        form.setFieldsValue({ companyId: item.companyId });
      }
    }
  };

  // Validate fields for the given step
  const validateStep = async (stepIndex: number): Promise<boolean> => {
    try {
      if (stepIndex === 0) {
        await form.validateFields(['date', 'loadingType', 'companyId', 'containerSize', 'noOfContainers']);
      } else if (stepIndex === 1) {
        await form.validateFields(['clientId']);
      } else if (stepIndex === 2) {
        await form.validateFields(['vehicleNumber', 'driverPhone', 'containerNumber']);
      } else if (stepIndex === 3) {
        // Validate gate time chronological constraints (Out >= In)
        const values = form.getFieldsValue();
        const pairs = [
          ['companyInTime', 'companyOutTime', 'Factory Gate'],
          ['printInTime', 'printOutTime', 'Print Gate'],
          ['portInTime', 'portOutTime', 'Port Gate'],
        ];
        for (const [inKey, outKey, label] of pairs) {
          const inVal = values[inKey];
          const outVal = values[outKey];
          if (inVal && outVal && dayjs.isDayjs(inVal) && dayjs.isDayjs(outVal)) {
            if (outVal.isBefore(inVal)) {
              message.error(`${label}: Out-time cannot be earlier than In-time`);
              return false;
            }
          }
        }
      } else if (stepIndex === 4) {
        await form.validateFields(['freightAmount']);
      }
      return true;
    } catch {
      return false;
    }
  };

  // Step navigation
  const handleNext = async () => {
    const isValid = await validateStep(currentStep);
    if (!isValid) {
      message.error('Please complete required fields before continuing');
      return;
    }
    if (currentStep < STEPS.length - 1) {
      setCurrentStep((prev) => prev + 1);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handlePrev = () => {
    if (currentStep > 0) {
      setCurrentStep((prev) => prev - 1);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleStepClick = (targetStep: number) => {
    setCurrentStep(targetStep);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Form submission handler
  const handleFinish = async () => {
    setSubmitError(null);
    try {
      const allFormValues = form.getFieldsValue(true);
      if (!allFormValues.companyId) {
        message.warning('Please select an Operating Company in Section 1');
        setCurrentStep(0);
        return;
      }
      if (!allFormValues.clientId) {
        message.warning('Please select a Client in Section 2');
        setCurrentStep(1);
        return;
      }

      const values = { ...allFormValues, ...form.getFieldsValue() };
      const formatted: Record<string, any> = { ...values };

      // Dates formatting
      if (values.date && dayjs.isDayjs(values.date)) {
        formatted.date = values.date.format('DD-MM-YYYY');
      }
      if (values.bookingDate && dayjs.isDayjs(values.bookingDate)) {
        formatted.bookingDate = values.bookingDate.format('DD-MM-YYYY');
      }
      if (values.paymentDate && dayjs.isDayjs(values.paymentDate)) {
        formatted.paymentDate = values.paymentDate.format('DD-MM-YYYY');
      }
      if (values.amountReceivedDate && dayjs.isDayjs(values.amountReceivedDate)) {
        formatted.amountReceivedDate = values.amountReceivedDate.format('DD-MM-YYYY');
      }
      if (values.shipmentDate && dayjs.isDayjs(values.shipmentDate)) {
        formatted.shipmentDate = values.shipmentDate.format('DD-MM-YYYY');
      }
      if (values.invoiceDate && dayjs.isDayjs(values.invoiceDate)) {
        formatted.invoiceDate = values.invoiceDate.format('DD-MM-YYYY');
      } else if (!formatted.invoiceDate) {
        formatted.invoiceDate = dayjs().format('DD-MM-YYYY');
      }

      if (values.invoiceNumber && String(values.invoiceNumber).trim()) {
        formatted.invoiceNumber = String(values.invoiceNumber).trim();
      } else {
        formatted.invoiceNumber = `INV-${new Date().getFullYear()}-001`;
      }

      // Format movement gate times to DD-MM-YYYY hh:mm A
      const timeKeys = [
        'companyInTime',
        'companyOutTime',
        'printInTime',
        'printOutTime',
        'portInTime',
        'portOutTime',
      ];
      timeKeys.forEach((k) => {
        if (values[k] && dayjs.isDayjs(values[k])) {
          formatted[k] = values[k].format('DD-MM-YYYY hh:mm A');
        } else if (!values[k]) {
          formatted[k] = '';
        }
      });

      // Ensure numeric fields and promote billAmount -> freightAmount when freightAmount is unset/zero
      const parsedFreight = Number(values.freightAmount) || 0;
      const parsedBill = Number(values.billAmount) || 0;
      formatted.freightAmount = parsedFreight > 0 ? parsedFreight : parsedBill;
      delete formatted.billAmount;
      if (values.paymentType) {
        formatted.paymentType = values.paymentType;
      }
      formatted.dieselAmount = Number(values.dieselAmount) || 0;
      formatted.advanceAmount = Number(values.advanceAmount) || 0;
      formatted.extraAdvance = Number(values.extraAdvance) || 0;
      formatted.haltingDays = parseInt(String(values.haltingDays || '0'), 10) || 0;
      formatted.haltingAmount = Number(values.haltingAmount) || 0;
      formatted.otherCharges = Number(values.otherCharges) || 0;
      formatted.bonus = Number(values.bonus) || 0;

      // Map and clean custom charges
      const validCustomCharges = (customCharges || [])
        .filter((c) => (c.name && c.name.trim()) || Number(c.amount) > 0)
        .map((c) => ({
          name: c.name.trim() || 'Custom Charge',
          amount: Number(c.amount) || 0,
        }));
      formatted.customCharges = validCustomCharges;
      formatted.numCustomCharges = validCustomCharges.length;
      formatted.amountPaid = Number(values.amountPaid) || 0;
      formatted.amountReceived = Number(values.amountReceived) || 0;
      formatted.truckCount20 = parseInt(String(values.truckCount20 || '0'), 10) || 0;
      formatted.truckCount40 = parseInt(String(values.truckCount40 || '0'), 10) || 0;
      const hasMovementTimes = timeKeys.some((k) => Boolean(formatted[k]));
      formatted.noOfContainers = parseInt(String(containersCount || values.noOfContainers || '1'), 10) || 1;
      formatted.stage =
        values.stage ||
        initialValues?.stage ||
        (hasMovementTimes ? 'COMPLETED' : 'ENQUIRY_CREATED');
      formatted.movementStatus =
        values.movementStatus ||
        initialValues?.movement?.movementStatus ||
        (hasMovementTimes ? 'MOVED' : 'NOT_MOVED');
      formatted.shippingStatus =
        values.shippingStatus ||
        initialValues?.movement?.shippingStatus ||
        (hasMovementTimes ? 'COMPLETED' : 'PENDING');

      // Clean uppercase assets for primary container
      if (formatted.vehicleNumber !== undefined && formatted.vehicleNumber !== null) {
        formatted.vehicleNumber = String(formatted.vehicleNumber).replace(/[\s-]/g, '').toUpperCase();
      }
      if (formatted.containerNumber !== undefined && formatted.containerNumber !== null) {
        formatted.containerNumber = String(formatted.containerNumber).replace(/[\s-]/g, '').toUpperCase();
      }
      if (formatted.driverPhone !== undefined && formatted.driverPhone !== null) {
        formatted.driverPhone = String(formatted.driverPhone).replace(/[\s-]/g, '');
      }

      // Clean extra containers array
      const allContainersList = [
        {
          containerNumber: formatted.containerNumber || '',
          sealNumber: formatted.sealNumber || '',
          vehicleNumber: formatted.vehicleNumber || '',
          driverName: formatted.driverName || '',
          driverPhone: formatted.driverPhone || '',
        },
        ...extraContainers.map((c) => ({
          containerNumber: String(c.containerNumber || '').replace(/[\s-]/g, '').toUpperCase(),
          sealNumber: String(c.sealNumber || ''),
          vehicleNumber: String(c.vehicleNumber || '').replace(/[\s-]/g, '').toUpperCase(),
          driverName: String(c.driverName || ''),
          driverPhone: String(c.driverPhone || '').replace(/[\s-]/g, ''),
        })),
      ];
      formatted.containers = allContainersList;
      formatted.comments = embedContainersInComments(formatted.comments, allContainersList);

      const idempotencyKey = await draft.beginSubmission();
      if (!idempotencyKey) return;
      try {
        await onSubmit(formatted, { idempotencyKey });
        await draft.markSubmissionSuccess();
        setIsDirty(false);
      } catch (submitErr: any) {
        await draft.markSubmissionFailure(submitErr);
        const errMsg = submitErr?.response?.data?.message || submitErr?.message || 'Failed to save enquiry';
        setSubmitError(errMsg);
        throw submitErr;
      }
    } catch (err: any) {
      const errMsg = err?.response?.data?.message || err?.message || 'Please check form fields for errors';
      setSubmitError(errMsg);
      message.error(errMsg);
    }
  };

  // Confirm Unlock for Billing/Processed stage
  const handleRequestUnlock = () => {
    modal.confirm({
      title: 'Override Billing Lock?',
      icon: <WarningOutlined style={{ color: '#C58A2A' }} />,
      content: (
        <div>
          <p>
            This enquiry is currently in <strong>{initialStage}</strong> stage.
          </p>
          <p>
            Modifying critical fields (such as Company, Client, Loading Type, or Freight Amount) may cause
            discrepancies with existing invoices or draft bills.
          </p>
          <p>Are you sure you want to unlock editing anyway?</p>
        </div>
      ),
      okText: 'Yes, Unlock Fields',
      okType: 'danger',
      cancelText: 'Cancel',
      onOk() {
        setIsUnlocked(true);
        message.warning('Billing fields unlocked for editing');
      },
    });
  };

  const handleCancel = () => {
    if (isDirty) {
      modal.confirm({
        title: 'Discard Unsaved Changes?',
        content: 'You have modified fields in this enquiry. Navigating away will lose these changes.',
        okText: 'Yes, Discard',
        okType: 'danger',
        cancelText: 'Stay on Page',
        onOk() {
          router.back();
        },
      });
    } else {
      router.back();
    }
  };

  return (
    <Form
      form={form}
      layout="vertical"
      preserve={true}
      onFinish={handleFinish}
      onValuesChange={(changedValues) => {
        setIsDirty(true);
        if (isUnlocked && Object.prototype.hasOwnProperty.call(changedValues, 'billAmount')) {
          form.setFieldsValue({ freightAmount: changedValues.billAmount ?? 0 });
        } else if (Object.prototype.hasOwnProperty.call(changedValues, 'freightAmount')) {
          form.setFieldsValue({ billAmount: changedValues.freightAmount ?? 0 });
        }
        draft.scheduleSave();
      }}
      requiredMark="optional"
    >
      <DraftRecoveryBanner
        status={draft.status}
        statusMessage={draft.statusMessage}
        recoverableDraft={draft.recoverableDraft}
        hasServerConflict={draft.hasServerConflict}
        onResume={draft.resumeDraft}
        onDiscard={draft.discardDraft}
      />
      {/* Read-only notification if in billing stage and locked */}
      {isBilledStage && (
        <Alert
          message={
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>
                <LockOutlined style={{ marginRight: 8 }} />
                This enquiry is at stage <strong>{initialStage}</strong>. Financial and billing fields are protected.
              </span>
              {!isUnlocked ? (
                <Button size="small" type="primary" danger icon={<UnlockOutlined />} onClick={handleRequestUnlock}>
                  Edit Anyway
                </Button>
              ) : (
                <Text type="danger">
                  <UnlockOutlined /> Unlocked for modification
                </Text>
              )}
            </div>
          }
          type={isUnlocked ? 'warning' : 'info'}
          showIcon={false}
          style={{ marginBottom: 20 }}
        />
      )}

      {/* PROGRESS STEPPER HEADER */}
      <Card
        style={{
          marginBottom: 24,
          borderRadius: 4,
          borderColor: '#D4DAD9',
          boxShadow: '0 1px 3px rgba(23, 42, 58, 0.06)',
          backgroundColor: '#ffffff',
        }}
        bodyStyle={{ padding: isMobile ? '16px' : '20px 24px' }}
      >
        {isMobile ? (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <Text strong style={{ fontSize: 14, color: '#17324D', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Step {currentStep + 1} of {STEPS.length}: {STEPS[currentStep].textTitle || (typeof STEPS[currentStep].title === 'string' ? STEPS[currentStep].title : '')}
              </Text>
              <Tag color="blue">{`Step ${currentStep + 1} / ${STEPS.length}`}</Tag>
            </div>
            <div style={{ display: 'flex', gap: 4 }}>
              {STEPS.map((s, idx) => (
                <div
                  key={s.key}
                  onClick={() => handleStepClick(idx)}
                  style={{
                    flex: 1,
                    height: 4,
                    borderRadius: 2,
                    backgroundColor:
                      idx === currentStep ? '#17324D' : idx < currentStep ? '#3F6F4A' : '#D4DAD9',
                    cursor: idx <= currentStep ? 'pointer' : 'default',
                    transition: 'all 0.3s',
                  }}
                  title={s.textTitle || (typeof s.title === 'string' ? s.title : undefined)}
                />
              ))}
            </div>
          </div>
        ) : (
          <Steps
            current={currentStep}
            onChange={handleStepClick}
            size="small"
            items={STEPS.map((s, idx) => ({
              title: s.title,
              icon: s.icon,
              status: idx === currentStep ? 'process' : idx < currentStep ? 'finish' : 'wait',
            }))}
          />
        )}
      </Card>

      {/* ========================================================================= */}
      {/* STEP 0: BASIC ENQUIRY */}
      {/* ========================================================================= */}
      {currentStep === 0 && (
        <Card
          title={
            <Space>
              <InfoCircleOutlined style={{ color: '#365A73' }} />
              <span style={{ textTransform: 'uppercase', fontSize: 13, letterSpacing: '0.04em', fontWeight: 700, color: '#17324D' }}>BASIC CONSIGNMENT DETAILS</span>
            </Space>
          }
          style={{ marginBottom: 24, borderRadius: 4, borderColor: '#D4DAD9', boxShadow: '0 1px 3px rgba(23, 42, 58, 0.06)' }}
        >
          <Paragraph type="secondary" style={{ marginBottom: 20 }}>
            Capture the fundamental parameters to initialize the transport job.
          </Paragraph>

          <Row gutter={24}>
            <Col xs={24} sm={12} md={8}>
              <Form.Item
                name="date"
                label="Creation Date"
                rules={[{ required: true, message: 'Creation date is required' }]}
              >
                <DatePicker format="DD-MM-YYYY" style={{ width: '100%' }} disabled={!isUnlocked} />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={8}>
              <Form.Item
                name="loadingType"
                label="Type / Loading Type"
                rules={[{ required: true, message: 'Please select loading type' }]}
              >
                <Select
                  placeholder="Select Type"
                  disabled={!isUnlocked}
                  options={[
                    { value: 'Import', label: 'Import' },
                    { value: 'Export', label: 'Export' },
                    { value: 'Empty', label: 'Empty' },
                    { value: 'Offload', label: 'Offload' },
                    { value: 'Flattrack', label: 'Flatrack' },
                  ]}
                />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={8}>
              <Form.Item
                name="containerSize"
                label="Container Size"
                rules={[{ required: true, message: 'Please select container size' }]}
              >
                <Select
                  placeholder="Select Size"
                  options={[
                    { value: '20 FT', label: '20 FT' },
                    { value: '40 FT', label: '40 FT' },
                  ]}
                />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={12}>
              <Form.Item
                name="companyId"
                label="Operating Company"
                rules={[{ required: true, message: 'Please select an operating company' }]}
                extra="Select company entity raising or managing this transport trip."
              >
                <AsyncMasterSelect
                  entity="companies"
                  placeholder="Search company..."
                  disabled={!isUnlocked}
                  fallbackLabel={selectedLabels.company || initialValues?.companyName}
                  onChange={(_val, item) => setSelectedLabels((prev) => ({ ...prev, company: item?.label }))}
                  onLabelResolved={(lbl) => setSelectedLabels((prev) => ({ ...prev, company: lbl }))}
                />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={12}>
              <Form.Item
                name="noOfContainers"
                label="No. of Containers"
                rules={[{ required: true, message: 'Please select number of containers' }]}
                extra="Dynamically creates container & vehicle assignment cards in Section 3."
              >
                <Select
                  placeholder="Select count (1-15)"
                  value={containersCount}
                  onChange={(val) => {
                    syncContainersCount(Number(val));
                    setIsDirty(true);
                  }}
                  options={Array.from({ length: 15 }, (_, i) => ({
                    value: i + 1,
                    label: `${i + 1} Container${i > 0 ? 's' : ''}`,
                  }))}
                />
              </Form.Item>
            </Col>
          </Row>

          {isEdit && (
            <>
              <Divider style={{ margin: '16px 0' }} />
              <Row gutter={24}>
                <Col xs={24} sm={12} md={6}>
                  <Form.Item label="Enquiry ID">
                    <Input value={initialValues?.id} readOnly disabled style={{ background: '#f5f5f5' }} />
                  </Form.Item>
                </Col>
                <Col xs={24} sm={12} md={6}>
                  <Form.Item label="Transaction Number">
                    <Input value={initialValues?.transactionNumber} readOnly disabled style={{ background: '#f5f5f5' }} />
                  </Form.Item>
                </Col>
              </Row>
            </>
          )}
        </Card>
      )}

      {/* ========================================================================= */}
      {/* STEP 1: CLIENT & BOOKING */}
      {/* ========================================================================= */}
      {currentStep === 1 && (
        <Card
          title={
            <Space>
              <UserOutlined style={{ color: '#365A73' }} />
              <span style={{ textTransform: 'uppercase', fontSize: 13, letterSpacing: '0.04em', fontWeight: 700, color: '#17324D' }}>CLIENT & BOOKING</span>
            </Space>
          }
          style={{ marginBottom: 24, borderRadius: 4, borderColor: '#D4DAD9', boxShadow: '0 1px 3px rgba(23, 42, 58, 0.06)' }}
        >
          <Paragraph type="secondary" style={{ marginBottom: 20 }}>
            Specify the client, booking reference number, delivery address, and tax information.
          </Paragraph>

          <Row gutter={24}>
            <Col xs={24} sm={12} md={12}>
              <Form.Item
                name="clientId"
                label="Client Name"
                rules={[{ required: true, message: 'Please select a client' }]}
                extra="Select client or click '+ Add New Client' inside the dropdown."
              >
                <AsyncMasterSelect
                  entity="clients"
                  placeholder="Search or add client..."
                  disabled={!isUnlocked}
                  fallbackLabel={selectedLabels.client || initialValues?.clientName}
                  onChange={handleClientChange}
                  onLabelResolved={(lbl) => setSelectedLabels((prev) => ({ ...prev, client: lbl }))}
                />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={12}>
              <Form.Item name="bookingNumber" label="Booking Number">
                <Input placeholder="e.g. 31614465" />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={8}>
              <Form.Item name="bookingDate" label="Booking Date">
                <DatePicker format="DD-MM-YYYY" style={{ width: '100%' }} />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={8}>
              <Form.Item name="weight" label="Cargo Weight">
                <Input placeholder="e.g. 24,500 KG" />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={8}>
              <Form.Item name="billAmount" label="Client Billing Rate / Amount (INR)">
                <InputNumber style={{ width: '100%' }} min={0} precision={2} prefix="₹" placeholder="Rate / Bill" disabled={!isUnlocked} />
              </Form.Item>
            </Col>

            <Col xs={24}>
              <Form.Item name="clientAddress" label="Client Address">
                <Input.TextArea rows={2} placeholder="Primary Delivery / Billing Address" />
              </Form.Item>
            </Col>

            {/* EXPANDABLE ADDITIONAL CLIENT / TAX DETAILS */}
            <Col xs={24} style={{ marginBottom: 16 }}>
              <Button
                type="link"
                style={{ padding: 0 }}
                onClick={() => setShowExtraAddress((prev) => !prev)}
              >
                {showExtraAddress ? '▲ Hide detailed address & tax lines' : '▼ Add more address details (Lines 1-3, PAN, GST)'}
              </Button>
            </Col>

            {showExtraAddress && (
              <>
                <Col xs={24} sm={12} md={8}>
                  <Form.Item name="clientAdd1" label="Address Line 1">
                    <Input placeholder="Door / Suite / Building" />
                  </Form.Item>
                </Col>

                <Col xs={24} sm={12} md={8}>
                  <Form.Item name="clientAdd2" label="Address Line 2">
                    <Input placeholder="Street / Industrial Area" />
                  </Form.Item>
                </Col>

                <Col xs={24} sm={12} md={8}>
                  <Form.Item name="clientAdd3" label="Address Line 3">
                    <Input placeholder="City, State, Pincode" />
                  </Form.Item>
                </Col>

                <Col xs={24} sm={12} md={12}>
                  <Form.Item name="clientPan" label="PAN Number">
                    <Input placeholder="10-character PAN (e.g. ABCDE1234F)" maxLength={10} />
                  </Form.Item>
                </Col>

                <Col xs={24} sm={12} md={12}>
                  <Form.Item name="clientGstin" label="Client GST Number">
                    <Input placeholder="15-character GSTIN (e.g. 33AAAAA0000A1Z5)" maxLength={15} />
                  </Form.Item>
                </Col>
              </>
            )}

            <Col xs={24}>
              <Form.Item name="comments" label="Comments / Instructions">
                <Input.TextArea rows={2} placeholder="Operational notes, special handling instructions, etc." />
              </Form.Item>
            </Col>
          </Row>
        </Card>
      )}

      {/* ========================================================================= */}
      {/* STEP 2: CONTAINER & VEHICLE */}
      {/* ========================================================================= */}
      {currentStep === 2 && (
        <Card
          title={
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <Space>
                <CarOutlined style={{ color: '#365A73' }} />
                <span style={{ textTransform: 'uppercase', fontSize: 13, letterSpacing: '0.04em', fontWeight: 700, color: '#17324D' }}>
                  CONTAINER &amp; VEHICLE DETAILS
                </span>
              </Space>
              <Space>
                <Tag style={{ background: '#EEF3F6', color: '#17324D', border: '1px solid #D4DAD9', fontSize: 12 }}>
                  {containersCount} Container{containersCount > 1 ? 's' : ''} Configured
                </Tag>
                <Button
                  size="small"
                  type="primary"
                  icon={<PlusOutlined />}
                  onClick={handleAddContainer}
                  disabled={containersCount >= 15}
                >
                  + Add Container {containersCount + 1}
                </Button>
              </Space>
            </div>
          }
          style={{ marginBottom: 24, borderRadius: 4, borderColor: '#D4DAD9', boxShadow: '0 1px 3px rgba(23, 42, 58, 0.06)' }}
        >
          <Paragraph type="secondary" style={{ marginBottom: 20 }}>
            Enter container numbers, vehicle numbers, and driver details for each container ({containersCount} container{containersCount > 1 ? 's' : ''} configured). Details for Container 1 are below; additional containers appear dynamically as added.
          </Paragraph>

          {/* CONTAINER 1 (PRIMARY CONTAINER) */}
          <Card
            type="inner"
            title={
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <Space>
                  <Badge count={1} style={{ backgroundColor: '#17324D' }} />
                  <span style={{ fontWeight: 600 }}>Container 1 (Primary Job Record)</span>
                </Space>
                <Tag color="blue">Primary</Tag>
              </div>
            }
            style={{ marginBottom: 16, borderColor: '#D4DAD9', backgroundColor: '#fafafa', borderRadius: 4 }}
          >
            <Row gutter={24}>
              <Col xs={24} sm={12} md={6}>
                <Form.Item
                  name="containerNumber"
                  label="Container 1 Number"
                  extra="Format: 4 letters + 7 digits (e.g. MSCU1234567)"
                  rules={[
                    {
                      validator: (_, val) => {
                        const str = val === undefined || val === null ? '' : String(val);
                        if (!str.trim()) return Promise.resolve();
                        if (isValidContainerNumber(str)) return Promise.resolve();
                        return Promise.reject(new Error('Format: 4 letters + 7 digits (e.g. MSCU1234567)'));
                      },
                    },
                  ]}
                >
                  <AutoComplete
                    options={containerOptions}
                    placeholder="MSCU1234567"
                    filterOption={(input, option) =>
                      (option?.label ?? '').toLowerCase().includes(input.toLowerCase())
                    }
                  />
                </Form.Item>
              </Col>

              <Col xs={24} sm={12} md={6}>
                <Form.Item name="sealNumber" label="Seal Number">
                  <Input placeholder="e.g. HLK5678711" />
                </Form.Item>
              </Col>

              <Col xs={24} sm={12} md={6}>
                <Form.Item
                  name="vehicleNumber"
                  label="Vehicle Number"
                  extra="Format: TN04AB1234"
                  rules={[
                    {
                      validator: (_, val) => {
                        const str = val === undefined || val === null ? '' : String(val);
                        if (!str.trim()) return Promise.resolve();
                        if (isValidVehicleNumber(str)) return Promise.resolve();
                        return Promise.reject(new Error('Invalid vehicle format (e.g. TN04AB1234)'));
                      },
                    },
                  ]}
                >
                  <AutoComplete
                    options={vehicleOptions}
                    placeholder="TN04AB1234"
                    onSelect={handleSelectVehicle}
                    filterOption={(input, option) =>
                      (option?.label ?? '').toLowerCase().includes(input.toLowerCase())
                    }
                  />
                </Form.Item>
              </Col>

              <Col xs={24} sm={12} md={6}>
                <Form.Item name="driverName" label="Driver Name">
                  <AutoComplete
                    options={driverOptions}
                    placeholder="Full name"
                    onSelect={handleSelectDriver}
                    filterOption={(input, option) =>
                      (option?.label ?? '').toLowerCase().includes(input.toLowerCase())
                    }
                  />
                </Form.Item>
              </Col>

              <Col xs={24} sm={12} md={6}>
                <Form.Item
                  name="driverPhone"
                  label="Driver Mobile"
                  extra="10 digits starting with 6-9"
                  rules={[
                    {
                      validator: (_, val) => {
                        const str = val === undefined || val === null ? '' : String(val);
                        if (!str.trim()) return Promise.resolve();
                        if (isValidDriverPhone(str)) return Promise.resolve();
                        return Promise.reject(new Error('10 digits starting with 6-9'));
                      },
                    },
                  ]}
                >
                  <Input placeholder="9876543210" maxLength={10} />
                </Form.Item>
              </Col>
            </Row>
          </Card>

          {/* DYNAMIC ADDITIONAL CONTAINERS (CONTAINERS 2..N) */}
          {extraContainers.map((c, idx) => {
            const num = idx + 2;
            const isFilled = Boolean(c.containerNumber || c.vehicleNumber);
            return (
              <Card
                key={`container-${idx}`}
                type="inner"
                title={
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Space>
                      <Badge count={num} style={{ backgroundColor: '#2563EB' }} />
                      <span style={{ fontWeight: 600 }}>Container {num}</span>
                      {c.containerNumber && (
                        <Tag style={{ background: '#EEF3F6', color: '#17324D', border: '1px solid #D4DAD9', fontFamily: 'monospace' }}>
                          {c.containerNumber}
                        </Tag>
                      )}
                      {c.vehicleNumber && (
                        <Tag style={{ background: '#ECEFEE', color: '#1E2933', border: '1px solid #D4DAD9', fontFamily: 'monospace' }}>
                          {c.vehicleNumber}
                        </Tag>
                      )}
                    </Space>
                    <Space>
                      <Tag style={isFilled ? { background: '#EBF4ED', color: '#3F6F4A', border: '1px solid #D4DAD9' } : { background: '#FDF6E8', color: '#9E6B1D', border: '1px solid #D4DAD9' }}>
                        {isFilled ? '✓ Configured' : '○ Pending'}
                      </Tag>
                      <Button
                        size="small"
                        type="text"
                        danger
                        icon={<DeleteOutlined />}
                        onClick={() => handleRemoveContainer(idx)}
                      >
                        Remove
                      </Button>
                    </Space>
                  </div>
                }
                style={{ marginBottom: 16, borderColor: '#D4DAD9', backgroundColor: '#fafafa', borderRadius: 4 }}
              >
                <Row gutter={24}>
                  <Col xs={24} sm={12} md={6}>
                    <Form.Item label={`Container ${num} Number`} extra="Format: 4 letters + 7 digits">
                      <AutoComplete
                        options={containerOptions}
                        value={c.containerNumber}
                        placeholder="e.g. HLBU2126820"
                        filterOption={(input, option) =>
                          (option?.label ?? '').toLowerCase().includes(input.toLowerCase())
                        }
                        onChange={(val) => {
                          const upper = (val || '').toUpperCase();
                          setExtraContainers((prev) => {
                            const copy = [...prev];
                            copy[idx] = { ...copy[idx], containerNumber: upper };
                            return copy;
                          });
                          setIsDirty(true);
                        }}
                      />
                    </Form.Item>
                  </Col>

                  <Col xs={24} sm={12} md={6}>
                    <Form.Item label="Seal Number">
                      <Input
                        value={c.sealNumber}
                        placeholder="Seal number"
                        onChange={(e) => {
                          const val = e.target.value;
                          setExtraContainers((prev) => {
                            const copy = [...prev];
                            copy[idx] = { ...copy[idx], sealNumber: val };
                            return copy;
                          });
                          setIsDirty(true);
                        }}
                      />
                    </Form.Item>
                  </Col>

                  <Col xs={24} sm={12} md={6}>
                    <Form.Item label="Vehicle Number" extra="Format: TN04AB1234">
                      <AutoComplete
                        options={vehicleOptions}
                        value={c.vehicleNumber}
                        placeholder="e.g. TN20BZ4732"
                        filterOption={(input, option) =>
                          (option?.label ?? '').toLowerCase().includes(input.toLowerCase())
                        }
                        onSelect={(val) => {
                          const upper = (val || '').toUpperCase();
                          setExtraContainers((prev) => {
                            const copy = [...prev];
                            copy[idx] = { ...copy[idx], vehicleNumber: upper };
                            return copy;
                          });
                          setIsDirty(true);
                        }}
                        onChange={(val) => {
                          const upper = (val || '').toUpperCase();
                          setExtraContainers((prev) => {
                            const copy = [...prev];
                            copy[idx] = { ...copy[idx], vehicleNumber: upper };
                            return copy;
                          });
                          setIsDirty(true);
                        }}
                      />
                    </Form.Item>
                  </Col>

                  <Col xs={24} sm={12} md={6}>
                    <Form.Item label="Driver Name">
                      <AutoComplete
                        options={driverOptions}
                        value={c.driverName}
                        placeholder="Driver name"
                        filterOption={(input, option) =>
                          (option?.label ?? '').toLowerCase().includes(input.toLowerCase())
                        }
                        onSelect={(val, option) => {
                          setExtraContainers((prev) => {
                            const copy = [...prev];
                            copy[idx] = {
                              ...copy[idx],
                              driverName: option.item?.name || val,
                              driverPhone: option.item?.phone || copy[idx].driverPhone,
                            };
                            return copy;
                          });
                          setIsDirty(true);
                        }}
                        onChange={(val) => {
                          setExtraContainers((prev) => {
                            const copy = [...prev];
                            copy[idx] = { ...copy[idx], driverName: val };
                            return copy;
                          });
                          setIsDirty(true);
                        }}
                      />
                    </Form.Item>
                  </Col>

                  <Col xs={24} sm={12} md={6}>
                    <Form.Item label="Driver Mobile" extra="10 digits starting with 6-9">
                      <Input
                        value={c.driverPhone}
                        placeholder="9876543210"
                        maxLength={10}
                        onChange={(e) => {
                          const val = e.target.value;
                          setExtraContainers((prev) => {
                            const copy = [...prev];
                            copy[idx] = { ...copy[idx], driverPhone: val };
                            return copy;
                          });
                          setIsDirty(true);
                        }}
                      />
                    </Form.Item>
                  </Col>
                </Row>
              </Card>
            );
          })}

          {/* ADD CONTAINER PROMINENT ACTION CARD */}
          {containersCount < 15 && (
            <div
              onClick={handleAddContainer}
              style={{
                border: '2px dashed #93C5FD',
                borderRadius: 4,
                padding: '16px',
                textAlign: 'center',
                backgroundColor: '#F8FAFC',
                cursor: 'pointer',
                transition: 'all 0.2s ease',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                marginTop: 8,
              }}
            >
              <PlusOutlined style={{ color: '#2563EB', fontSize: 16 }} />
              <span style={{ color: '#1D4ED8', fontWeight: 600, fontSize: 14 }}>
                + Add Container {containersCount + 1} &amp; Vehicle Details
              </span>
            </div>
          )}
        </Card>
      )}

      {/* ========================================================================= */}
      {/* STEP 3: MOVEMENT & GATE TIMES */}
      {/* ========================================================================= */}
      {currentStep === 3 && (
        <Card
          title={
            <Space>
              <ClockCircleOutlined style={{ color: '#365A73' }} />
              <span style={{ textTransform: 'uppercase', fontSize: 13, letterSpacing: '0.04em', fontWeight: 700, color: '#17324D' }}>MOVEMENT & GATE TIMES</span>
            </Space>
          }
          style={{ marginBottom: 24, borderRadius: 4, borderColor: '#D4DAD9', boxShadow: '0 1px 3px rgba(23, 42, 58, 0.06)' }}
        >
          <Paragraph type="secondary" style={{ marginBottom: 20 }}>
            Track checkpoint timestamps across factory, print/customs, and port terminals.
          </Paragraph>

          {/* CHECKPOINT 1: FACTORY / COMPANY */}
          <Card type="inner" title="1. Factory / Company Gate" style={{ marginBottom: 16 }}>
            <Row gutter={24}>
              <Col xs={24} sm={12}>
                <Form.Item label="Factory Gate-In">
                  <Space.Compact style={{ width: '100%' }}>
                    <Form.Item name="companyInTime" noStyle>
                      <DatePicker showTime format="DD-MM-YYYY hh:mm A" style={{ width: '100%' }} />
                    </Form.Item>
                    <Button onClick={() => handleSetNow('companyInTime')}>Set now</Button>
                  </Space.Compact>
                </Form.Item>
              </Col>

              <Col xs={24} sm={12}>
                <Form.Item label="Factory Gate-Out">
                  <Space.Compact style={{ width: '100%' }}>
                    <Form.Item name="companyOutTime" noStyle>
                      <DatePicker showTime format="DD-MM-YYYY hh:mm A" style={{ width: '100%' }} />
                    </Form.Item>
                    <Button onClick={() => handleSetNow('companyOutTime')}>Set now</Button>
                  </Space.Compact>
                </Form.Item>
              </Col>
            </Row>
          </Card>

          {/* CHECKPOINT 2: PRINT / CUSTOMS */}
          <Card type="inner" title="2. Print / Customs Gate" style={{ marginBottom: 16 }}>
            <Row gutter={24}>
              <Col xs={24} sm={12}>
                <Form.Item label="Print Gate-In">
                  <Space.Compact style={{ width: '100%' }}>
                    <Form.Item name="printInTime" noStyle>
                      <DatePicker showTime format="DD-MM-YYYY hh:mm A" style={{ width: '100%' }} />
                    </Form.Item>
                    <Button onClick={() => handleSetNow('printInTime')}>Set now</Button>
                  </Space.Compact>
                </Form.Item>
              </Col>

              <Col xs={24} sm={12}>
                <Form.Item label="Print Gate-Out">
                  <Space.Compact style={{ width: '100%' }}>
                    <Form.Item name="printOutTime" noStyle>
                      <DatePicker showTime format="DD-MM-YYYY hh:mm A" style={{ width: '100%' }} />
                    </Form.Item>
                    <Button onClick={() => handleSetNow('printOutTime')}>Set now</Button>
                  </Space.Compact>
                </Form.Item>
              </Col>
            </Row>
          </Card>

          {/* CHECKPOINT 3: PORT TERMINAL */}
          <Card type="inner" title="3. Port Terminal Gate" style={{ marginBottom: 16 }}>
            <Row gutter={24}>
              <Col xs={24} sm={12}>
                <Form.Item label="Port Gate-In">
                  <Space.Compact style={{ width: '100%' }}>
                    <Form.Item name="portInTime" noStyle>
                      <DatePicker showTime format="DD-MM-YYYY hh:mm A" style={{ width: '100%' }} />
                    </Form.Item>
                    <Button onClick={() => handleSetNow('portInTime')}>Set now</Button>
                  </Space.Compact>
                </Form.Item>
              </Col>

              <Col xs={24} sm={12}>
                <Form.Item label="Port Gate-Out">
                  <Space.Compact style={{ width: '100%' }}>
                    <Form.Item name="portOutTime" noStyle>
                      <DatePicker showTime format="DD-MM-YYYY hh:mm A" style={{ width: '100%' }} />
                    </Form.Item>
                    <Button onClick={() => handleSetNow('portOutTime')}>Set now</Button>
                  </Space.Compact>
                </Form.Item>
              </Col>
            </Row>
          </Card>

          {/* STATUSES & BONUS */}
          <Row gutter={24}>
            <Col xs={24} sm={12} md={8}>
              <Form.Item name="shippingStatus" label="Shipping Status">
                <Select
                  options={[
                    { value: 'PENDING', label: 'Pending' },
                    { value: 'IN_PROGRESS', label: 'In Progress' },
                    { value: 'COMPLETED', label: 'Completed' },
                  ]}
                />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={8}>
              <Form.Item name="movementStatus" label="Movement Status">
                <Select
                  options={[
                    { value: 'NOT_MOVED', label: 'Not Moved' },
                    { value: 'MOVED', label: 'Moved' },
                    { value: 'Cancelled', label: 'Cancelled' },
                  ]}
                />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={8}>
              <Form.Item name="bonus" label="Bonus / Trip Incentive (INR)">
                <InputNumber style={{ width: '100%' }} min={0} precision={2} prefix="₹" placeholder="0.00" />
              </Form.Item>
            </Col>
          </Row>
        </Card>
      )}

      {/* ========================================================================= */}
      {/* STEP 4: FREIGHT & CHARGES */}
      {/* ========================================================================= */}
      {currentStep === 4 && (
        <Card
          title={
            <Space>
              <DollarOutlined style={{ color: '#365A73' }} />
              <span style={{ textTransform: 'uppercase', fontSize: 13, letterSpacing: '0.04em', fontWeight: 700, color: '#17324D' }}>CHARGES & FINANCIALS</span>
            </Space>
          }
          style={{ marginBottom: 24, borderRadius: 4, borderColor: '#D4DAD9', boxShadow: '0 1px 3px rgba(23, 42, 58, 0.06)' }}
        >
          <Paragraph type="secondary" style={{ marginBottom: 20 }}>
            Record billing freight charges to client and advances/fuel given for transport operations.
          </Paragraph>

          <Row gutter={24}>
            <Col xs={24} sm={12} md={8}>
              <Form.Item
                name="freightAmount"
                label="Freight Amount (INR)"
                rules={[{ required: true, message: 'Freight amount is required' }]}
                extra="Base transport charge to client"
              >
                <InputNumber
                  style={{ width: '100%' }}
                  min={0}
                  precision={2}
                  prefix="₹"
                  disabled={!isUnlocked}
                />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={8}>
              <Form.Item
                name="advanceAmount"
                label="Advance Cash (INR)"
                tooltip="Shared field (Option B): included in Vendor Trip Payable (Rule D7) and pre-filled as 'Less: Advance Amount Paid' on auto-draft Customer Bills. Review bill line items before saving."
              >
                <InputNumber style={{ width: '100%' }} min={0} precision={2} prefix="₹" />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={8}>
              <Form.Item
                name="extraAdvance"
                label="Extra Advance (INR)"
                tooltip="Shared field (Option B): included in Vendor Trip Payable (Rule D7) and pre-filled as 'Less: Extra Advance Paid' on auto-draft Customer Bills. Review bill line items before saving."
              >
                <InputNumber style={{ width: '100%' }} min={0} precision={2} prefix="₹" />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={8}>
              <Form.Item name="dieselAmount" label="Diesel Advance (INR)">
                <InputNumber style={{ width: '100%' }} min={0} precision={2} prefix="₹" />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={8}>
              <Form.Item name="haltingDays" label="Halting No. of Days">
                <InputNumber style={{ width: '100%' }} min={0} precision={0} placeholder="Days" />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={8}>
              <Form.Item name="haltingAmount" label="Halting Amount (INR)">
                <InputNumber style={{ width: '100%' }} min={0} precision={2} prefix="₹" />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={8}>
              <Form.Item name="otherCharges" label="Other Charges (INR)">
                <InputNumber style={{ width: '100%' }} min={0} precision={2} prefix="₹" />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={8}>
              <Form.Item
                name="numCustomCharges"
                label="No. of Custom Charges"
                extra="Specifies number of custom charge pairs"
              >
                <InputNumber
                  style={{ width: '100%' }}
                  min={0}
                  max={20}
                  precision={0}
                  placeholder="e.g. 1, 2, 3..."
                  onChange={(val) => handleNumCustomChargesChange(Number(val) || 0)}
                />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={8}>
              <Form.Item name="paidStatus" label="Paid Status">
                <Select
                  options={[
                    { value: 'Unpaid', label: 'Unpaid' },
                    { value: 'Partial', label: 'Partial' },
                    { value: 'Paid', label: 'Paid' },
                  ]}
                />
              </Form.Item>
            </Col>

            {(paidStatus === 'Paid' || paidStatus === 'Partial') && (
              <>
                <Col xs={24} sm={12} md={8}>
                  <Form.Item name="amountReceived" label="Amount Received (INR)">
                    <InputNumber style={{ width: '100%' }} min={0} precision={2} prefix="₹" />
                  </Form.Item>
                </Col>

                <Col xs={24} sm={12} md={8}>
                  <Form.Item name="amountReceivedDate" label="Amount Received Date">
                    <DatePicker format="DD-MM-YYYY" style={{ width: '100%' }} />
                  </Form.Item>
                </Col>
              </>
            )}
          </Row>

          {/* DYNAMIC CUSTOM CHARGES PAIRS (Name + Value) */}
          {customCharges.length > 0 && (
            <div
              style={{
                marginTop: 8,
                marginBottom: 20,
                padding: '16px 20px',
                border: '1px dashed #B8C4CE',
                borderRadius: 6,
                background: '#F8FAFB',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <Space>
                  <DollarOutlined style={{ color: '#17324D' }} />
                  <Text strong style={{ fontSize: 13, color: '#17324D', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Custom Charges ({customCharges.length} Pair{customCharges.length > 1 ? 's' : ''})
                  </Text>
                </Space>
                <Button
                  size="small"
                  type="dashed"
                  icon={<PlusOutlined />}
                  onClick={handleAddCustomCharge}
                >
                  Add Custom Charge
                </Button>
              </div>

              {customCharges.map((charge, idx) => (
                <Row gutter={16} key={idx} style={{ marginBottom: 12, alignItems: 'flex-start' }}>
                  <Col xs={24} sm={11} md={11}>
                    <Form.Item
                      label={`Custom Charge ${idx + 1} Name`}
                      style={{ marginBottom: 0 }}
                      required
                    >
                      <Input
                        placeholder="e.g. Toll Fee, Weighment, Escort"
                        value={charge.name}
                        onChange={(e) => handleCustomChargeChange(idx, 'name', e.target.value)}
                      />
                    </Form.Item>
                  </Col>
                  <Col xs={20} sm={10} md={10}>
                    <Form.Item
                      label={`Custom Charge ${idx + 1} Value (INR)`}
                      style={{ marginBottom: 0 }}
                      required
                    >
                      <InputNumber
                        style={{ width: '100%' }}
                        min={0}
                        precision={2}
                        prefix="₹"
                        placeholder="0.00"
                        value={charge.amount}
                        onChange={(val) => handleCustomChargeChange(idx, 'amount', Number(val) || 0)}
                      />
                    </Form.Item>
                  </Col>
                  <Col xs={4} sm={3} md={3} style={{ display: 'flex', alignItems: 'flex-end', paddingTop: 28 }}>
                    <Button
                      danger
                      type="text"
                      icon={<DeleteOutlined />}
                      onClick={() => handleRemoveCustomCharge(idx)}
                      title="Remove Charge Pair"
                    >
                      Remove
                    </Button>
                  </Col>
                </Row>
              ))}
            </div>
          )}

          {/* LIVE CHARGE SUMMARY CARD */}
          <div
            style={{
              marginTop: 16,
              padding: '16px 20px',
              backgroundColor: '#ECEFEE',
              border: '1px solid #D4DAD9',
              borderRadius: 4,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16, marginBottom: 12 }}>
              <div>
                <Text type="secondary" style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600, color: '#5F6B73' }}>
                  Live Charge Summary
                </Text>
                <div style={{ display: 'flex', gap: 24, marginTop: 4, flexWrap: 'wrap' }}>
                  <div>
                    <Text type="secondary" style={{ fontSize: 12 }}>Client Bill Total</Text>
                    <Title level={4} style={{ margin: 0, color: '#17324D', fontVariantNumeric: 'tabular-nums' }}>
                      {formatCurrencyINR(clientTotalCharges)}
                    </Title>
                  </div>
                  <div>
                    <Text type="secondary" style={{ fontSize: 12 }}>Vendor Total Payable</Text>
                    <Title level={4} style={{ margin: 0, color: '#3F6F4A', fontVariantNumeric: 'tabular-nums' }}>
                      {formatCurrencyINR(vendorFinance.totalPayable)}
                    </Title>
                  </div>
                </div>
              </div>

              <Space size="small" wrap>
                <Tag style={{ background: '#EEF3F6', color: '#17324D', border: '1px solid #D4DAD9', fontVariantNumeric: 'tabular-nums' }}>Freight: {formatCurrencyINR(freightAmount)}</Tag>
                <Tag style={{ background: '#FDF6E8', color: '#9E6B1D', border: '1px solid #D4DAD9', fontVariantNumeric: 'tabular-nums' }}>Advance: {formatCurrencyINR(advanceAmount + extraAdvance)}</Tag>
                <Tag style={{ background: '#FDF6E8', color: '#C58A2A', border: '1px solid #D4DAD9', fontVariantNumeric: 'tabular-nums' }}>Diesel: {formatCurrencyINR(dieselAmount)}</Tag>
                <Tag style={{ background: '#ECEFEE', color: '#34424C', border: '1px solid #D4DAD9', fontVariantNumeric: 'tabular-nums' }}>Halting: {formatCurrencyINR(haltingAmount)}</Tag>
                {otherCharges > 0 && <Tag style={{ background: '#ECEFEE', color: '#5F6B73', border: '1px solid #D4DAD9', fontVariantNumeric: 'tabular-nums' }}>Other: {formatCurrencyINR(otherCharges)}</Tag>}
                {customCharges.map((cc, i) => (
                  (cc.name || Number(cc.amount) > 0) && (
                    <Tag key={i} color="cyan" style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {cc.name || `Custom ${i + 1}`}: {formatCurrencyINR(cc.amount || 0)}
                    </Tag>
                  )
                ))}
              </Space>
            </div>
            <Text type="secondary" style={{ fontSize: 12 }}>
              * Calculated using official unified business formula: Vendor Total Payable = Advance + Extra Advance + Diesel + Halting + Bonus.
            </Text>
          </div>
        </Card>
      )}

      {/* ========================================================================= */}
      {/* STEP 5: VENDOR & PAYMENT */}
      {/* ========================================================================= */}
      {currentStep === 5 && (
        <Card
          title={
            <Space>
              <WalletOutlined style={{ color: '#365A73' }} />
              <span style={{ textTransform: 'uppercase', fontSize: 13, letterSpacing: '0.04em', fontWeight: 700, color: '#17324D' }}>VENDOR & PAYMENT</span>
            </Space>
          }
          style={{ marginBottom: 24, borderRadius: 4, borderColor: '#D4DAD9', boxShadow: '0 1px 3px rgba(23, 42, 58, 0.06)' }}
        >
          <Paragraph type="secondary" style={{ marginBottom: 20 }}>
            Associate an external transport vendor and manage fleet disbursement records.
          </Paragraph>

          <Row gutter={24}>
            <Col xs={24} sm={12} md={12}>
              <Form.Item
                name="vendorId"
                label="Associated Vendor (Optional)"
                extra="Select if trip is outsourced to a third-party transporter."
              >
                <AsyncMasterSelect
                  entity="vendors"
                  placeholder="Search or add vendor..."
                  allowClear
                  fallbackLabel={selectedLabels.vendor || initialValues?.vendorName}
                  onChange={(_val, item) => setSelectedLabels((prev) => ({ ...prev, vendor: item?.label }))}
                  onLabelResolved={(lbl) => setSelectedLabels((prev) => ({ ...prev, vendor: lbl }))}
                />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={12}>
              <Form.Item name="vendorDriverName" label="Driver Name (Vendor Trip)">
                <Input placeholder="Driver operating vendor vehicle" />
              </Form.Item>
            </Col>

            {vendorId ? (
              <>
                <Col xs={24} sm={12} md={8}>
                  <Form.Item name="amountPaid" label="Amount Paid to Vendor (INR)">
                    <InputNumber style={{ width: '100%' }} min={0} precision={2} prefix="₹" />
                  </Form.Item>
                </Col>

                <Col xs={24} sm={12} md={8}>
                  <Form.Item name="paymentType" label="Payment Mode">
                    <Select
                      options={[
                        { value: 'Cash', label: 'Cash' },
                        { value: 'Online', label: 'Online / Bank Transfer' },
                        { value: 'Cheque', label: 'Cheque' },
                        { value: 'UPI', label: 'UPI' },
                      ]}
                    />
                  </Form.Item>
                </Col>

                <Col xs={24} sm={12} md={8}>
                  <Form.Item name="paymentDate" label="Payment Date">
                    <DatePicker format="DD-MM-YYYY" style={{ width: '100%' }} />
                  </Form.Item>
                </Col>

                <Col xs={24}>
                  <div
                    style={{
                      padding: '12px 16px',
                      backgroundColor: '#f5f5f5',
                      borderRadius: 6,
                      border: '1px dashed #d9d9d9',
                    }}
                  >
                    <Space size="large" wrap>
                      <div>
                        <Text type="secondary" style={{ fontSize: 12 }}>Vendor Total Payable</Text>
                        <div style={{ fontWeight: 600, color: '#3F6F4A', fontSize: 15 }}>{formatCurrencyINR(vendorFinance.totalPayable)}</div>
                      </div>
                      <div>
                        <Text type="secondary" style={{ fontSize: 12 }}>Halting ({haltingDays} days)</Text>
                        <div style={{ fontWeight: 600, fontSize: 15 }}>{formatCurrencyINR(haltingAmount)}</div>
                      </div>
                      <div>
                        <Text type="secondary" style={{ fontSize: 12 }}>Extra Advance</Text>
                        <div style={{ fontWeight: 600, fontSize: 15 }}>{formatCurrencyINR(extraAdvance)}</div>
                      </div>
                    </Space>
                  </div>
                </Col>
              </>
            ) : (
              <Col xs={24}>
                <Alert
                  type="info"
                  showIcon
                  message="Internal Fleet Operation"
                  description="No vendor is currently associated. The trip will be recorded as operated by your internal fleet. Select a vendor above if outsourcing."
                />
              </Col>
            )}
          </Row>
        </Card>
      )}

      {/* ========================================================================= */}
      {/* STEP 6: ROUTE & DOCUMENTS */}
      {/* ========================================================================= */}
      {currentStep === 6 && (
        <Card
          title={
            <Space>
              <CompassOutlined style={{ color: '#365A73' }} />
              <span style={{ textTransform: 'uppercase', fontSize: 13, letterSpacing: '0.04em', fontWeight: 700, color: '#17324D' }}>ROUTE & DOCUMENTS</span>
            </Space>
          }
          style={{ marginBottom: 24, borderRadius: 4, borderColor: '#D4DAD9', boxShadow: '0 1px 3px rgba(23, 42, 58, 0.06)' }}
        >
          <Paragraph type="secondary" style={{ marginBottom: 20 }}>
            Specify shipment route and cross-reference invoice and truck metrics.
          </Paragraph>

          <Row gutter={24}>
            <Col xs={24} sm={12} md={8}>
              <Form.Item name="shipmentDate" label="Shipment Date">
                <DatePicker format="DD-MM-YYYY" style={{ width: '100%' }} />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={8}>
              <Form.Item name="containerFrom" label="Container From Address">
                <Input placeholder="e.g. ZIRCON CFS" />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={8}>
              <Form.Item name="containerTo" label="Container To Address">
                <Input placeholder="e.g. GODREJ-AMBATTUR" />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={6}>
              <Form.Item
                name="invoiceNumber"
                label="Invoice Number"
                extra={`Auto-generated: INV-${new Date().getFullYear()}-001 (auto-increments if blank)`}
              >
                <Input placeholder={`INV-${new Date().getFullYear()}-001`} />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={6}>
              <Form.Item name="invoiceDate" label="Invoice Date">
                <DatePicker format="DD-MM-YYYY" style={{ width: '100%' }} />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={6}>
              <Form.Item
                name="truckCount20"
                label="20 FT Truck Count"
                extra="Auto-fed from Section 1 Container Size & Count"
              >
                <InputNumber style={{ width: '100%' }} min={0} precision={0} placeholder="0" />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={6}>
              <Form.Item
                name="truckCount40"
                label="40 FT Truck Count"
                extra="Auto-fed from Section 1 Container Size & Count"
              >
                <InputNumber style={{ width: '100%' }} min={0} precision={0} placeholder="0" />
              </Form.Item>
            </Col>
          </Row>
        </Card>
      )}

      {/* ========================================================================= */}
      {/* STEP 7: REVIEW & SUBMIT */}
      {/* ========================================================================= */}
      {currentStep === 7 && (
        <div>
          <Card
            title={
              <Space>
                <CheckCircleOutlined style={{ color: '#3F6F4A' }} />
                <span style={{ textTransform: 'uppercase', fontSize: 13, letterSpacing: '0.04em', fontWeight: 700, color: '#17324D' }}>REVIEW & SUBMIT</span>
              </Space>
            }
            style={{ marginBottom: 24, borderRadius: 4, borderColor: '#D4DAD9', boxShadow: '0 1px 3px rgba(23, 42, 58, 0.06)' }}
          >
            <Paragraph type="secondary" style={{ marginBottom: 20 }}>
              Review all entered information across the 7 sections before saving to the database.
            </Paragraph>

            <Space direction="vertical" size="middle" style={{ width: '100%' }}>
              {/* 1. Basic Enquiry Summary */}
              <Card
                size="small"
                type="inner"
                title="1. Basic Enquiry"
                extra={
                  <Button type="link" size="small" icon={<EditOutlined />} onClick={() => setCurrentStep(0)}>
                    Edit
                  </Button>
                }
              >
                <Descriptions column={{ xs: 1, sm: 2, md: 4 }} size="small">
                  <Descriptions.Item label="Date">{formatDate(form.getFieldValue('date'))}</Descriptions.Item>
                  <Descriptions.Item label="Type">
                    <Tag style={{ background: '#EEF3F6', color: '#17324D', border: '1px solid #D4DAD9' }}>{loadingType}</Tag>
                  </Descriptions.Item>
                  <Descriptions.Item label="Size">{containerSize}</Descriptions.Item>
                  <Descriptions.Item label="Containers">{containersCount}</Descriptions.Item>
                  <Descriptions.Item label="Company">
                    {selectedLabels.company || initialValues?.companyName || companyId || '-'}
                  </Descriptions.Item>
                </Descriptions>
              </Card>

              {/* 2. Client & Booking Summary */}
              <Card
                size="small"
                type="inner"
                title="2. Client & Booking"
                extra={
                  <Button type="link" size="small" icon={<EditOutlined />} onClick={() => setCurrentStep(1)}>
                    Edit
                  </Button>
                }
              >
                <Descriptions column={{ xs: 1, sm: 2, md: 3 }} size="small">
                  <Descriptions.Item label="Client">
                    {selectedLabels.client || initialValues?.clientName || clientId || '-'}
                  </Descriptions.Item>
                  <Descriptions.Item label="Booking No">{form.getFieldValue('bookingNumber') || '-'}</Descriptions.Item>
                  <Descriptions.Item label="Booking Date">{formatDate(form.getFieldValue('bookingDate'))}</Descriptions.Item>
                  <Descriptions.Item label="Weight">{form.getFieldValue('weight') || '-'}</Descriptions.Item>
                  <Descriptions.Item label="Rate / Bill">{formatCurrencyINR(form.getFieldValue('billAmount'))}</Descriptions.Item>
                  <Descriptions.Item label="Address">{form.getFieldValue('clientAddress') || '-'}</Descriptions.Item>
                  {form.getFieldValue('clientGstin') && (
                    <Descriptions.Item label="GSTIN">{form.getFieldValue('clientGstin')}</Descriptions.Item>
                  )}
                </Descriptions>
              </Card>

              {/* 3. Container & Vehicles Summary */}
              <Card
                size="small"
                type="inner"
                title={`3. Containers & Vehicles (${containersCount} Container${containersCount > 1 ? 's' : ''})`}
                extra={
                  <Button type="link" size="small" icon={<EditOutlined />} onClick={() => setCurrentStep(2)}>
                    Edit
                  </Button>
                }
              >
                <Descriptions column={{ xs: 1, sm: 2, md: 3 }} size="small" title="Container 1 (Primary)">
                  <Descriptions.Item label="Container No">{form.getFieldValue('containerNumber') || '-'}</Descriptions.Item>
                  <Descriptions.Item label="Seal No">{form.getFieldValue('sealNumber') || '-'}</Descriptions.Item>
                  <Descriptions.Item label="Vehicle No">
                    {form.getFieldValue('vehicleNumber') ? (
                      <Tag style={{ background: '#EEF3F6', color: '#17324D', border: '1px solid #D4DAD9', fontFamily: 'monospace' }}>{form.getFieldValue('vehicleNumber')}</Tag>
                    ) : (
                      '-'
                    )}
                  </Descriptions.Item>
                  <Descriptions.Item label="Driver">{form.getFieldValue('driverName') || '-'}</Descriptions.Item>
                  <Descriptions.Item label="Mobile">{form.getFieldValue('driverPhone') || '-'}</Descriptions.Item>
                </Descriptions>

                {extraContainers.map((c, i) => (
                  <div key={i} style={{ marginTop: 12, borderTop: '1px dashed #eee', paddingTop: 8 }}>
                    <Descriptions column={{ xs: 1, sm: 2, md: 3 }} size="small" title={`Container ${i + 2}`}>
                      <Descriptions.Item label="Container No">{c.containerNumber || '-'}</Descriptions.Item>
                      <Descriptions.Item label="Seal No">{c.sealNumber || '-'}</Descriptions.Item>
                      <Descriptions.Item label="Vehicle No">{c.vehicleNumber || '-'}</Descriptions.Item>
                      <Descriptions.Item label="Driver">{c.driverName || '-'}</Descriptions.Item>
                      <Descriptions.Item label="Mobile">{c.driverPhone || '-'}</Descriptions.Item>
                    </Descriptions>
                  </div>
                ))}
              </Card>

              {/* 4. Movement Summary */}
              <Card
                size="small"
                type="inner"
                title="4. Movement & Gate Times"
                extra={
                  <Button type="link" size="small" icon={<EditOutlined />} onClick={() => setCurrentStep(3)}>
                    Edit
                  </Button>
                }
              >
                <Descriptions column={{ xs: 1, sm: 2, md: 3 }} size="small">
                  <Descriptions.Item label="Factory In">
                    {form.getFieldValue('companyInTime') ? dayjs(form.getFieldValue('companyInTime')).format('DD-MM-YYYY hh:mm A') : '-'}
                  </Descriptions.Item>
                  <Descriptions.Item label="Factory Out">
                    {form.getFieldValue('companyOutTime') ? dayjs(form.getFieldValue('companyOutTime')).format('DD-MM-YYYY hh:mm A') : '-'}
                  </Descriptions.Item>
                  <Descriptions.Item label="Port In">
                    {form.getFieldValue('portInTime') ? dayjs(form.getFieldValue('portInTime')).format('DD-MM-YYYY hh:mm A') : '-'}
                  </Descriptions.Item>
                  <Descriptions.Item label="Port Out">
                    {form.getFieldValue('portOutTime') ? dayjs(form.getFieldValue('portOutTime')).format('DD-MM-YYYY hh:mm A') : '-'}
                  </Descriptions.Item>
                  <Descriptions.Item label="Shipping Status">
                    <Tag style={{ background: '#EEF3F6', color: '#365A73', border: '1px solid #D4DAD9' }}>{form.getFieldValue('shippingStatus') || 'PENDING'}</Tag>
                  </Descriptions.Item>
                  <Descriptions.Item label="Movement Status">
                    <Tag style={{ background: '#FDF6E8', color: '#9E6B1D', border: '1px solid #D4DAD9' }}>{form.getFieldValue('movementStatus') || 'NOT_MOVED'}</Tag>
                  </Descriptions.Item>
                  <Descriptions.Item label="Bonus">{formatCurrencyINR(bonus)}</Descriptions.Item>
                </Descriptions>
              </Card>

              {/* 5. Freight & Charges Summary */}
              <Card
                size="small"
                type="inner"
                title="5. Freight & Charges"
                extra={
                  <Button type="link" size="small" icon={<EditOutlined />} onClick={() => setCurrentStep(4)}>
                    Edit
                  </Button>
                }
              >
                <Descriptions column={{ xs: 1, sm: 2, md: 4 }} size="small">
                  <Descriptions.Item label="Freight">{formatCurrencyINR(freightAmount)}</Descriptions.Item>
                  <Descriptions.Item label="Advance (Vendor / Bill Draft)">{formatCurrencyINR(advanceAmount)}</Descriptions.Item>
                  <Descriptions.Item label="Extra Advance (Vendor / Bill Draft)">{formatCurrencyINR(extraAdvance)}</Descriptions.Item>
                  <Descriptions.Item label="Diesel">{formatCurrencyINR(dieselAmount)}</Descriptions.Item>
                  <Descriptions.Item label={`Halting (${haltingDays}d)`}>
                    {formatCurrencyINR(haltingAmount)}
                  </Descriptions.Item>
                  <Descriptions.Item label="Other Charges">{formatCurrencyINR(otherCharges)}</Descriptions.Item>
                  {customCharges.map((cc, i) => (
                    (cc.name || Number(cc.amount) > 0) && (
                      <Descriptions.Item key={`cc-${i}`} label={cc.name || `Custom ${i + 1}`}>
                        {formatCurrencyINR(cc.amount || 0)}
                      </Descriptions.Item>
                    )
                  ))}
                  <Descriptions.Item label="Gross Client Total">
                    <strong style={{ color: '#17324D', fontVariantNumeric: 'tabular-nums' }}>{formatCurrencyINR(clientTotalCharges)}</strong>
                  </Descriptions.Item>
                  <Descriptions.Item label="Net Suggested Billable">
                    <strong style={{ color: '#15803D', fontVariantNumeric: 'tabular-nums' }}>
                      {formatCurrencyINR(Math.max(0, clientTotalCharges - advanceAmount - extraAdvance))}
                    </strong>
                  </Descriptions.Item>
                  <Descriptions.Item label="Vendor Payable">
                    <strong style={{ color: '#3F6F4A', fontVariantNumeric: 'tabular-nums' }}>{formatCurrencyINR(vendorFinance.totalPayable)}</strong>
                  </Descriptions.Item>
                </Descriptions>
              </Card>

              {/* 6. Vendor & Payment Summary */}
              <Card
                size="small"
                type="inner"
                title="6. Vendor & Fleet Provider"
                extra={
                  <Button type="link" size="small" icon={<EditOutlined />} onClick={() => setCurrentStep(5)}>
                    Edit
                  </Button>
                }
              >
                <Descriptions column={{ xs: 1, sm: 2, md: 3 }} size="small">
                  <Descriptions.Item label="Transporter">
                    {vendorId ? (selectedLabels.vendor || initialValues?.vendorName || vendorId) : 'N/A (Internal Fleet)'}
                  </Descriptions.Item>
                  <Descriptions.Item label="Paid Mode">
                    {vendorId ? (form.getFieldValue('paymentType') || '-') : 'N/A'}
                  </Descriptions.Item>
                  <Descriptions.Item label="Amount Disbursed">
                    {formatCurrencyINR(form.getFieldValue('amountPaid'))}
                  </Descriptions.Item>
                </Descriptions>
              </Card>

              {/* 7. Route & Documents Summary */}
              <Card
                size="small"
                type="inner"
                title="7. Route & Documents"
                extra={
                  <Button type="link" size="small" icon={<EditOutlined />} onClick={() => setCurrentStep(6)}>
                    Edit
                  </Button>
                }
              >
                <Descriptions column={{ xs: 1, sm: 2, md: 3 }} size="small">
                  <Descriptions.Item label="Route">
                    {form.getFieldValue('containerFrom') || form.getFieldValue('containerTo')
                      ? `${form.getFieldValue('containerFrom') || 'Origin'} ➔ ${form.getFieldValue('containerTo') || 'Destination'}`
                      : '-'}
                  </Descriptions.Item>
                  <Descriptions.Item label="Shipment Date">{formatDate(form.getFieldValue('shipmentDate'))}</Descriptions.Item>
                  <Descriptions.Item label="Invoice No">{form.getFieldValue('invoiceNumber') || `INV-${new Date().getFullYear()}-001 (Auto-generated)`}</Descriptions.Item>
                  <Descriptions.Item label="20 FT Trucks">{form.getFieldValue('truckCount20') || 0}</Descriptions.Item>
                  <Descriptions.Item label="40 FT Trucks">{form.getFieldValue('truckCount40') || 0}</Descriptions.Item>
                </Descriptions>
              </Card>
            </Space>
          </Card>
        </div>
      )}

      {/* ========================================================================= */}
      {/* FORM ACTION FOOTER (STICKY) */}
      {/* ========================================================================= */}
      {submitError && (
        <Alert
          type="error"
          showIcon
          closable
          onClose={() => setSubmitError(null)}
          message="Failed to save enquiry"
          description={submitError}
          style={{ marginBottom: 16 }}
        />
      )}
      <Card
        style={{
          position: 'sticky',
          bottom: 16,
          zIndex: 10,
          boxShadow: '0 -2px 10px rgba(0,0,0,0.06)',
          borderRadius: 8,
        }}
        bodyStyle={{ padding: '12px 20px' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
          <Button onClick={handleCancel} disabled={loading}>
            Cancel
          </Button>

          <Space size="middle">
            {currentStep > 0 && (
              <Button icon={<ArrowLeftOutlined />} onClick={handlePrev} disabled={loading}>
                Previous
              </Button>
            )}

            {currentStep < STEPS.length - 1 ? (
              <Button type="primary" onClick={handleNext} disabled={loading}>
                Continue <ArrowRightOutlined />
              </Button>
            ) : (
              <ActionConfirmPopover
                title={isEdit ? 'Save Changes to Enquiry?' : 'Are you sure you want to create enquiry?'}
                description={
                  isEdit
                    ? 'All updated movement times, charges, and notes will be saved.'
                    : 'A new transport consignment job will be registered with atomic tracking numbers.'
                }
                okText={isEdit ? 'Yes, Save' : 'Yes, Create'}
                cancelText="No, Cancel"
                onConfirm={async () => {
                  try {
                    await form.validateFields();
                    await handleFinish();
                  } catch (err: any) {
                    const firstErr = err?.errorFields?.[0]?.errors?.[0];
                    message.error(firstErr || 'Please complete all required fields before saving enquiry.');
                  }
                }}
                disabled={loading}
                loading={loading}
                placement="topRight"
              >
                <Button
                  type="primary"
                  icon={<SaveOutlined />}
                  loading={loading}
                  size="large"
                  style={{ backgroundColor: '#3F6F4A', borderColor: '#3F6F4A', fontWeight: 600, borderRadius: 4 }}
                >
                  {isEdit ? '✓ Save Changes' : '✓ Create Enquiry'}
                </Button>
              </ActionConfirmPopover>
            )}
          </Space>
        </div>
      </Card>
    </Form>
  );
};
