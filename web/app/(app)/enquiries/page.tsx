'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  Table,
  Button,
  Input,
  Select,
  DatePicker,
  Space,
  Tag,
  Card,
  Typography,
  Tooltip,
  Popconfirm,
  message,
  Row,
  Col,
  Breadcrumb,
  Alert,
} from 'antd';
import { useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import {
  PlusOutlined,
  SearchOutlined,
  EyeOutlined,
  EditOutlined,
  DeleteOutlined,
  ReloadOutlined,
  FilterOutlined,
  FileTextOutlined,
  DownloadOutlined,
} from '@ant-design/icons';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import { apiClient } from '@/lib/api/client';
import { AsyncMasterSelect } from '@/components/common/AsyncMasterSelect';
import { formatCurrencyINR, formatDate } from '@/lib/utils/format';
import { STAGE_TAG_COLORS, STAGE_LABELS } from '@/lib/utils/enquiryValidation';
import { ActionConfirmPopover } from '@/components/common/ActionConfirmPopover';
import { RecordDetailPopover } from '@/components/common/RecordDetailPopover';
import { VehicleStatusToggle } from '@/components/common/VehicleStatusToggle';
import { exportToExcel } from '@/lib/utils/exportHelper';
import { useTheme } from '@/components/providers/ThemeContext';
import axios from 'axios';

const { Title, Paragraph, Text } = Typography;
const { RangePicker } = DatePicker;

interface EnquiryRow {
  id: string;
  enquiryNumber: number | string;
  transactionNumber: string;
  date: string;
  companyId: string;
  companyName?: string;
  clientId: string;
  clientName?: string;
  loadingType: string;
  vehicleId?: string;
  vehicleNumber?: string;
  driverId?: string;
  driverInfo?: string;
  containerId?: string;
  containerNumber?: string;
  sealNumber?: string;
  freightAmount?: number;
  advanceAmount?: number;
  haltingAmount?: number;
  otherCharges?: number;
  weight?: string;
  shipmentDate?: string;
  stage: string;
  billId?: string;
  updatedAt?: string;
  vehicleStatus?: boolean;
  movement?: {
    movementStatus?: string;
    shippingStatus?: string;
    updatedAt?: string;
  };
  vendorFinance?: {
    totalPayable?: number;
    balance?: number;
  };
}

export default function EnquiriesListPage() {
  const router = useRouter();
  const { isDark } = useTheme();
  const queryClient = useQueryClient();

  // Pagination & Sorting State (Cursor-based)
  const [cursorStack, setCursorStack] = useState<(string | null)[]>([null]);
  const [pageIndex, setPageIndex] = useState(0);
  const [pageSize, setPageSize] = useState(15);
  const [sortField, setSortField] = useState('enquiryNumber');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');

  const setPage = useCallback((p: number) => {
    if (p <= 1) {
      setCursorStack([null]);
      setPageIndex(0);
    }
  }, []);

  // Filter States
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [companyId, setCompanyId] = useState<string | undefined>();
  const [clientId, setClientId] = useState<string | undefined>();
  const [vendorId, setVendorId] = useState<string | undefined>();
  const [loadingType, setLoadingType] = useState<string | undefined>();
  const [stage, setStage] = useState<string | undefined>();
  const [dateRange, setDateRange] = useState<[string, string] | null>(null);
  const [vehicleStatusOverrides, setVehicleStatusOverrides] = useState<Record<string, boolean>>({});
  const [deleteTimeoutWarning, setDeleteTimeoutWarning] = useState<string | null>(null);
  const [hasBootstrapped, setHasBootstrapped] = useState(false);

  // Debounce search input (300ms) to avoid per-keystroke API storms and empty flashes
  useEffect(() => {
    const trimmed = search.trim();
    if (trimmed === debouncedSearch) return;
    const handle = setTimeout(() => {
      setDebouncedSearch(trimmed);
      setCursorStack([null]);
      setPageIndex(0);
    }, 300);
    return () => clearTimeout(handle);
  }, [search, debouncedSearch]);

  const currentCursor = cursorStack[pageIndex] ?? null;

  const handleToggleVehicleStatus = async (record: EnquiryRow, newStatus: boolean) => {
    const hadPrev = Object.prototype.hasOwnProperty.call(vehicleStatusOverrides, record.id);
    const prevVal = vehicleStatusOverrides[record.id];
    setVehicleStatusOverrides((prev) => ({
      ...prev,
      [record.id]: newStatus,
    }));

    const revert = () => {
      setVehicleStatusOverrides((prev) => {
        const next = { ...prev };
        if (hadPrev) next[record.id] = prevVal;
        else delete next[record.id];
        return next;
      });
    };

    try {
      let expectedUpdatedAt = record.movement?.updatedAt;
      if (!expectedUpdatedAt) {
        const enqRes = await axios.get(`/api/enquiries/${record.id}`);
        const enqData = enqRes.data?.data;
        expectedUpdatedAt = enqData?.movement?.updatedAt || enqData?.updatedAt;
      }
      if (!expectedUpdatedAt) {
        throw new Error('Movement version token is unavailable. Please refresh and retry.');
      }

      const res = await axios.patch(`/api/enquiries/${record.id}/movement`, {
        movementStatus: newStatus ? 'MOVED' : 'NOT_MOVED',
        shippingStatus: newStatus ? 'IN_PROGRESS' : 'PENDING',
        expectedUpdatedAt,
      });
      if (!res.data?.success) {
        throw new Error(res.data?.message || 'Failed to update vehicle movement status');
      }

      if (newStatus) {
        message.success(`Vehicle ${record.vehicleNumber ? record.vehicleNumber + ' ' : ''}marked as sent for work!`);
      } else {
        message.info(`Vehicle marked as not sent for work.`);
      }
      await queryClient.invalidateQueries({ queryKey: ['enquiries'] });
    } catch (err: any) {
      revert();
      message.error(err?.response?.data?.message || err?.message || 'Failed to update vehicle status');
    }
  };

  // Fetch enquiries via React Query with deterministic backend cursor
  const enquiriesQuery = useQuery({
    queryKey: [
      'enquiries',
      'list',
      {
        cursor: currentCursor,
        pageSize,
        sortField,
        sortOrder,
        search: debouncedSearch,
        companyId: companyId || null,
        clientId: clientId || null,
        vendorId: vendorId || null,
        loadingType: loadingType || null,
        stage: stage || null,
        dateFrom: dateRange?.[0] || null,
        dateTo: dateRange?.[1] || null,
      },
    ],
    queryFn: async ({ signal }) => {
      const query = new URLSearchParams({
        page: String(pageIndex + 1),
        limit: String(pageSize),
        sortField,
        sortOrder,
      });

      if (currentCursor) {
        query.set('cursor', currentCursor);
      }
      if (!hasBootstrapped && !currentCursor) {
        query.set('bootstrap', 'true');
      }
      if (debouncedSearch) query.set('search', debouncedSearch);
      if (companyId) query.set('companyId', companyId);
      if (clientId) query.set('clientId', clientId);
      if (vendorId) query.set('vendorId', vendorId);
      if (loadingType) query.set('loadingType', loadingType);
      if (stage) query.set('stage', stage);
      if (dateRange && dateRange[0] && dateRange[1]) {
        query.set('dateFrom', dateRange[0]);
        query.set('dateTo', dateRange[1]);
      }

      const res = await apiClient.get<any>(`/enquiries?${query.toString()}`, { signal });
      if (!res.data?.success || !res.data?.data) {
        const code = res.data?.errors?.[0]?.code;
        if (code === 'INVALID_CURSOR') {
          setCursorStack([null]);
          setPageIndex(0);
        }
        throw new Error(res.data?.message || 'Failed to load enquiries');
      }
      if (!hasBootstrapped) {
        setHasBootstrapped(true);
      }
      return res.data.data as {
        items: EnquiryRow[];
        total: number;
        nextCursor: string | null;
        hasMore: boolean;
      };
    },
    placeholderData: keepPreviousData,
    retry: (failureCount, err: any) => {
      const code = err?.response?.data?.errors?.[0]?.code;
      if (code === 'INVALID_CURSOR') return false;
      return failureCount < 1;
    },
  });

  useEffect(() => {
    if (!enquiriesQuery.isError) return;
    const err: any = enquiriesQuery.error;
    const code = err?.response?.data?.errors?.[0]?.code;
    if (code !== 'INVALID_CURSOR') return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      message.warning('Pagination cursor expired or invalid. Returned to first page.');
      setCursorStack([null]);
      setPageIndex(0);
    });
    return () => {
      active = false;
    };
  }, [enquiriesQuery.isError, enquiriesQuery.error]);

  const data = enquiriesQuery.data?.items || [];
  const nextCursor = enquiriesQuery.data?.nextCursor || null;
  const hasMore = Boolean(enquiriesQuery.data?.hasMore);
  const loading = enquiriesQuery.isLoading || enquiriesQuery.isFetching;
  const fetchEnquiries = useCallback(() => enquiriesQuery.refetch(), [enquiriesQuery]);

  // Handle Delete
  const handleDelete = async (id: string, record: EnquiryRow) => {
    if (record.billId || record.stage === 'BILLING' || record.stage === 'PROCESSED') {
      message.error('Cannot delete: This enquiry is already linked to a bill or processed.');
      return;
    }

    setDeleteTimeoutWarning(null);
    try {
      const qs = record.updatedAt
        ? `?expectedUpdatedAt=${encodeURIComponent(String(record.updatedAt))}`
        : '';
      const res = await apiClient.delete<any>(`/enquiries/${id}${qs}`);
      if (res.data.success) {
        message.success(`Enquiry ${record.transactionNumber || id} deleted successfully`);
        await queryClient.invalidateQueries({ queryKey: ['enquiries'] });
      } else {
        message.error(res.data.message || 'Failed to delete enquiry');
      }
    } catch (err: any) {
      const status = err?.response?.status;
      const errCode = err?.response?.data?.errors?.[0]?.code;
      const isTimeoutOrNetwork =
        status === 504 ||
        errCode === 'APPS_SCRIPT_TIMEOUT' ||
        err?.code === 'ECONNABORTED' ||
        !err?.response;
      if (isTimeoutOrNetwork) {
        const warnMsg =
          'Deletion timed out before confirmation. Refreshing the list to verify whether the enquiry was deleted—do not retry until you check.';
        setDeleteTimeoutWarning(warnMsg);
        message.warning({ content: warnMsg, duration: 8 });
        await queryClient.invalidateQueries({ queryKey: ['enquiries'] });
      } else {
        message.error(err.response?.data?.message || 'Failed to delete enquiry');
      }
    }
  };

  const resetFilters = () => {
    setSearch('');
    setDebouncedSearch('');
    setCompanyId(undefined);
    setClientId(undefined);
    setVendorId(undefined);
    setLoadingType(undefined);
    setStage(undefined);
    setDateRange(null);
    setPage(1);
  };

  const enquiryExportColumns = [
    { key: 'enquiryNumber', title: 'Enquiry No' },
    { key: 'transactionNumber', title: 'TXN Number' },
    { key: 'date', title: 'Date' },
    { key: 'companyName', title: 'Company' },
    { key: 'clientName', title: 'Client' },
    { key: 'loadingType', title: 'Loading Type' },
    { key: 'vehicleNumber', title: 'Vehicle No' },
    { key: 'driverInfo', title: 'Driver' },
    { key: 'containerNumber', title: 'Container No' },
    { key: 'sealNumber', title: 'Seal No' },
    { key: 'stage', title: 'Stage' },
    { key: 'freightAmount', title: 'Freight (INR)' },
    { key: 'advanceAmount', title: 'Advance (INR)' },
    { key: 'haltingAmount', title: 'Halting (INR)' },
    { key: 'otherCharges', title: 'Other Charges (INR)' },
    { key: 'billId', title: 'Bill / Invoice ID' },
  ];

  const handleExportFiltered = () => {
    if (data.length === 0) {
      message.warning('No enquiry records to export');
      return;
    }
    exportToExcel(data, enquiryExportColumns, `Enquiries_Filtered_${dayjs().format('YYYY-MM-DD')}`);
    message.success(`Exported ${data.length} filtered enquiry records to Excel`);
  };

  const handleExportAll = async () => {
    try {
      message.loading({ content: 'Fetching all enquiries for export...', key: 'exportEnq' });
      const res = await apiClient.get<any>('/enquiries?exportAll=true&limit=3000');
      const allItems = res.data?.data?.items || data;
      if (allItems.length === 0) {
        message.warning({ content: 'No enquiries available to export', key: 'exportEnq' });
        return;
      }
      exportToExcel(allItems, enquiryExportColumns, `Enquiries_ALL_${dayjs().format('YYYY-MM-DD')}`);
      message.success({ content: `Exported all ${allItems.length} enquiry records to Excel`, key: 'exportEnq' });
    } catch {
      if (data.length > 0) {
        exportToExcel(data, enquiryExportColumns, `Enquiries_ALL_${dayjs().format('YYYY-MM-DD')}`);
      } else {
        message.error({ content: 'Failed to fetch all enquiries for export', key: 'exportEnq' });
      }
    }
  };

  // Table Columns Definition
  const columns: ColumnsType<EnquiryRow> = [
    {
      title: 'Enquiry ID',
      dataIndex: 'enquiryNumber',
      key: 'enquiryNumber',
      width: 110,
      sorter: true,
      render: (enqNo, record) => (
        <RecordDetailPopover record={record} title={`Enquiry #ENQ-${enqNo}`}>
          <Link href={`/enquiries/${record.id}`} style={{ fontWeight: 600, color: isDark ? '#60A5FA' : '#17324D' }}>
            {`ENQ-${enqNo}`}
          </Link>
        </RecordDetailPopover>
      ),
    },
    {
      title: 'TXN No',
      dataIndex: 'transactionNumber',
      key: 'transactionNumber',
      width: 170,
      responsive: ['xl'],
      render: (val, record) => (
        <RecordDetailPopover record={record} title={`TXN ${val || record.id}`}>
          <Text copyable style={{ fontSize: 13, cursor: 'pointer' }}>
            {val || '-'}
          </Text>
        </RecordDetailPopover>
      ),
    },
    {
      title: 'Date',
      dataIndex: 'date',
      key: 'date',
      width: 110,
      render: (d) => formatDate(d),
    },
    {
      title: 'Company',
      dataIndex: 'companyName',
      key: 'companyName',
      width: 170,
      ellipsis: true,
      responsive: ['md'],
      render: (name, rec) => name || rec.companyId,
    },
    {
      title: 'Client',
      dataIndex: 'clientName',
      key: 'clientName',
      width: 170,
      ellipsis: true,
      responsive: ['md'],
      render: (name, rec) => name || rec.clientId,
    },
    {
      title: 'Type',
      dataIndex: 'loadingType',
      key: 'loadingType',
      width: 90,
      responsive: ['sm'],
      render: (type) => (
        <Tag color={type === 'Import' ? 'blue' : type === 'Export' ? 'orange' : 'purple'} style={{ fontWeight: 500 }}>
          {type}
        </Tag>
      ),
    },
    {
      title: 'Vehicle',
      dataIndex: 'vehicleNumber',
      key: 'vehicleNumber',
      width: 130,
      render: (veh) => (veh ? <Text strong>{veh}</Text> : <Text type="secondary">-</Text>),
    },
    {
      title: (
        <div style={{ textAlign: 'center' }}>
          <div>Vehicle Status</div>
          <div style={{ fontSize: 11, fontWeight: 'normal', color: '#6b7280' }}>Sent for work</div>
        </div>
      ),
      key: 'vehicleStatus',
      width: 140,
      align: 'center',
      render: (_, rec) => {
        const hasVehicle = Boolean(
          rec.vehicleNumber && rec.vehicleNumber !== '-' && String(rec.vehicleNumber).trim() !== ''
        );
        // Default to ON if vehicle details mentioned, OFF if not. User can toggle anytime.
        const isToggled =
          vehicleStatusOverrides[rec.id] !== undefined
            ? vehicleStatusOverrides[rec.id]
            : (rec.vehicleStatus !== undefined ? rec.vehicleStatus : hasVehicle);

        return (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}>
            <VehicleStatusToggle
              checked={isToggled}
              vehicleNumber={rec.vehicleNumber}
              onChange={(newVal) => handleToggleVehicleStatus(rec, newVal)}
            />
            <span
              style={{
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: 0.3,
                color: isToggled ? (isDark ? '#38BDF8' : '#17324D') : (isDark ? '#A1A1AA' : '#5F6B73'),
              }}
            >
              {isToggled ? 'SENT FOR WORK' : 'NOT ASSIGNED'}
            </span>
          </div>
        );
      },
    },
    {
      title: 'Container',
      dataIndex: 'containerNumber',
      key: 'containerNumber',
      width: 130,
      render: (con) => con || <Text type="secondary">-</Text>,
    },
    {
      title: 'Driver',
      dataIndex: 'driverInfo',
      key: 'driverInfo',
      width: 150,
      ellipsis: true,
      responsive: ['xl'],
      render: (drv) => drv || <Text type="secondary">-</Text>,
    },
    {
      title: 'Stage',
      dataIndex: 'stage',
      key: 'stage',
      width: 150,
      render: (s) => (
        <Tag color={STAGE_TAG_COLORS[s] || 'default'} style={{ fontWeight: 500 }}>
          {STAGE_LABELS[s] || s}
        </Tag>
      ),
    },
    {
      title: 'Movement',
      key: 'movementStatus',
      width: 110,
      responsive: ['lg'],
      render: (_, rec) => {
        const movStatus = rec.movement?.movementStatus || 'NOT_MOVED';
        return (
          <Tag color={movStatus === 'MOVED' ? 'green' : 'default'}>
            {movStatus === 'MOVED' ? 'Moved' : 'Not Moved'}
          </Tag>
        );
      },
    },
    {
      title: 'Shipping',
      key: 'shippingStatus',
      width: 120,
      responsive: ['lg'],
      render: (_, rec) => {
        const shipStatus = rec.movement?.shippingStatus || 'PENDING';
        let color = 'default';
        if (shipStatus === 'IN_PROGRESS') color = 'blue';
        if (shipStatus === 'COMPLETED') color = 'green';
        return <Tag color={color}>{shipStatus}</Tag>;
      },
    },
    {
      title: 'Freight',
      dataIndex: 'freightAmount',
      key: 'freightAmount',
      width: 120,
      align: 'right',
      responsive: ['xxl'],
      render: (val) => (val ? formatCurrencyINR(val) : '-'),
    },
    {
      title: 'Vendor Payable',
      key: 'vendorPayable',
      width: 130,
      align: 'right',
      render: (_, rec) => {
        const val = rec.vendorFinance?.totalPayable ?? 0;
        return <Text strong>{formatCurrencyINR(val)}</Text>;
      },
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 120,
      fixed: 'right',
      render: (_, record) => {
        const isBilled = record.billId || record.stage === 'BILLING' || record.stage === 'PROCESSED';

        return (
          <Space size="small">
            <RecordDetailPopover record={record} title={`Enquiry #ENQ-${record.enquiryNumber || record.id}`}>
              <Tooltip title="Quick View Popover">
                <Button
                  type="text"
                  icon={<EyeOutlined style={{ color: '#365A73' }} />}
                  aria-label={`View enquiry ${record.id}`}
                  size="small"
                />
              </Tooltip>
            </RecordDetailPopover>

            <Tooltip title="Edit Enquiry">
              <Button
                type="text"
                icon={<EditOutlined style={{ color: '#365A73' }} />}
                aria-label={`Edit enquiry ${record.id}`}
                size="small"
                onClick={() => router.push(`/enquiries/${record.id}/edit`)}
              />
            </Tooltip>

            <Tooltip title={isBilled ? 'Cannot delete billed enquiry' : 'Delete Enquiry'}>
              <ActionConfirmPopover
                title="Delete this transport enquiry?"
                description="Are you sure you want to delete this enquiry? It will soft-delete the record and remove linked movements."
                okText="Yes, Delete"
                cancelText="No, Keep It"
                disabled={Boolean(isBilled)}
                onConfirm={() => handleDelete(record.id, record)}
              >
                <Button
                  type="text"
                  danger
                  icon={<DeleteOutlined />}
                  aria-label={`Delete enquiry ${record.id}`}
                  size="small"
                  disabled={Boolean(isBilled)}
                />
              </ActionConfirmPopover>
            </Tooltip>
          </Space>
        );
      },
    },
  ];

  return (
    <div style={{ maxWidth: 1400, margin: '0 auto', paddingBottom: 40 }}>
      {/* Breadcrumb Navigation */}
      <Breadcrumb
        items={[
          { title: <Link href="/dashboard">Dashboard</Link> },
          { title: 'Enquiries' },
          { title: 'View / Edit' },
        ]}
        style={{ marginBottom: 16 }}
      />

      {/* Page Header */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          marginBottom: 20,
          gap: 16,
        }}
      >
        <div>
          <Title level={1} style={{ margin: 0, fontSize: 24, color: isDark ? '#FFFFFF' : '#1E2933' }}>
            <FileTextOutlined style={{ marginRight: 10, color: isDark ? '#60A5FA' : '#17324D' }} />
            Transport Enquiries
          </Title>
          <Paragraph type="secondary" style={{ margin: 0 }}>
            Manage and track end-to-end transport jobs across all 7 operational stages.
          </Paragraph>
        </div>

        <Space wrap>
          <Button icon={<DownloadOutlined />} onClick={handleExportAll}>
            Export All
          </Button>
          <Link href="/enquiries/new">
            <Button type="primary" icon={<PlusOutlined />} size="large">
              Add New Enquiry
            </Button>
          </Link>
        </Space>
      </div>

      {/* FILTER & SEARCH BAR */}
      <Card style={{ marginBottom: 20, boxShadow: '0 2px 8px rgba(0,0,0,0.03)' }}>
        <Row gutter={[16, 16]}>
          <Col xs={24} sm={12} md={6}>
            <Input
              placeholder="Search Enquiry, TXN, Vehicle, Driver..."
              prefix={<SearchOutlined />}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
              }}
              onPressEnter={() => {
                setDebouncedSearch(search.trim());
                setPage(1);
                if (search.trim() === debouncedSearch) fetchEnquiries();
              }}
              allowClear
            />
          </Col>

          <Col xs={24} sm={12} md={4}>
            <Select
              placeholder="Loading Type"
              value={loadingType}
              onChange={(val) => {
                setLoadingType(val);
                setPage(1);
              }}
              allowClear
              style={{ width: '100%' }}
              options={[
                { value: 'Import', label: 'Import' },
                { value: 'Export', label: 'Export' },
                { value: 'Empty', label: 'Empty' },
                { value: 'Offload', label: 'Offload' },
                { value: 'Flattrack', label: 'Flattrack' },
              ]}
            />
          </Col>

          <Col xs={24} sm={12} md={5}>
            <Select
              placeholder="Filter by Stage"
              value={stage}
              onChange={(val) => {
                setStage(val);
                setPage(1);
              }}
              allowClear
              style={{ width: '100%' }}
              options={Object.entries(STAGE_LABELS).map(([k, v]) => ({
                value: k,
                label: v,
              }))}
            />
          </Col>

          <Col xs={24} sm={12} md={5}>
            <RangePicker
              format="DD-MM-YYYY"
              style={{ width: '100%' }}
              value={dateRange && dateRange[0] && dateRange[1] ? [dayjs(dateRange[0], 'DD-MM-YYYY'), dayjs(dateRange[1], 'DD-MM-YYYY')] : null}
              onChange={(_, dateStrings) => {
                if (dateStrings[0] && dateStrings[1]) {
                  setDateRange([dateStrings[0], dateStrings[1]]);
                } else {
                  setDateRange(null);
                }
                setPage(1);
              }}
            />
          </Col>

          <Col xs={24} sm={12} md={4}>
            <Space wrap style={{ width: '100%', justifyContent: 'flex-end' }}>
              <Button
                type="primary"
                onClick={() => {
                  setDebouncedSearch(search.trim());
                  setPage(1);
                  if (search.trim() === debouncedSearch) fetchEnquiries();
                }}
              >
                Filter
              </Button>
              <Button icon={<DownloadOutlined />} onClick={handleExportFiltered}>
                Export Filtered
              </Button>
              <Button icon={<ReloadOutlined />} onClick={fetchEnquiries} loading={loading}>
                Refresh
              </Button>
              <Button onClick={resetFilters}>Reset</Button>
            </Space>
          </Col>
        </Row>

        {/* Secondary Master Data Filter Row */}
        <Row gutter={[16, 16]} style={{ marginTop: 16, paddingTop: 16, borderTop: '1px dashed #f0f0f0' }}>
          <Col xs={24} sm={8} md={8}>
            <AsyncMasterSelect
              entity="companies"
              placeholder="Filter by Company..."
              value={companyId}
              onChange={(val) => {
                setCompanyId(val);
                setPage(1);
              }}
              allowClear
              showAddNew={false}
            />
          </Col>

          <Col xs={24} sm={8} md={8}>
            <AsyncMasterSelect
              entity="clients"
              placeholder="Filter by Client..."
              value={clientId}
              onChange={(val) => {
                setClientId(val);
                setPage(1);
              }}
              allowClear
              showAddNew={false}
            />
          </Col>

          <Col xs={24} sm={8} md={8}>
            <AsyncMasterSelect
              entity="vendors"
              placeholder="Filter by Vendor..."
              value={vendorId}
              onChange={(val) => {
                setVendorId(val);
                setPage(1);
              }}
              allowClear
              showAddNew={false}
            />
          </Col>
        </Row>
      </Card>

      {/* ENQUIRIES DATA TABLE */}
      {deleteTimeoutWarning && (
        <Alert
          type="warning"
          showIcon
          closable
          onClose={() => setDeleteTimeoutWarning(null)}
          style={{ marginBottom: 12 }}
          message="Uncertain deletion outcome"
          description={deleteTimeoutWarning}
        />
      )}
      {enquiriesQuery.isError && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12 }}
          message="Failed to load fresh enquiries"
          description={(enquiriesQuery.error as Error)?.message || 'Please retry or reset filters.'}
          action={
            <Button size="small" onClick={() => enquiriesQuery.refetch()}>
              Retry
            </Button>
          }
        />
      )}
      <Card style={{ boxShadow: '0 2px 8px rgba(0,0,0,0.04)' }} bodyStyle={{ padding: 0 }}>
        <Table<EnquiryRow>
          columns={columns}
          dataSource={data}
          rowKey="id"
          loading={loading}
          scroll={{ x: 1100 }}
          expandable={{
            expandedRowRender: (record) => (
              <div style={{ padding: '12px 20px', backgroundColor: '#fafafa', borderRadius: 6, border: '1px solid #f0f0f0' }}>
                <Row gutter={[16, 12]}>
                  <Col xs={24} sm={12} md={6}>
                    <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>TXN Number</Text>
                    <Text strong>{record.transactionNumber || '-'}</Text>
                  </Col>
                  <Col xs={24} sm={12} md={6}>
                    <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>Company</Text>
                    <Text strong>{record.companyName || record.companyId || '-'}</Text>
                  </Col>
                  <Col xs={24} sm={12} md={6}>
                    <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>Client</Text>
                    <Text strong>{record.clientName || record.clientId || '-'}</Text>
                  </Col>
                  <Col xs={24} sm={12} md={6}>
                    <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>Driver Info</Text>
                    <Text strong>{record.driverInfo || '-'}</Text>
                  </Col>
                  <Col xs={12} sm={8} md={4}>
                    <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>Freight Amount</Text>
                    <Text strong>{formatCurrencyINR(record.freightAmount)}</Text>
                  </Col>
                  <Col xs={12} sm={8} md={4}>
                    <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>Advance Cash</Text>
                    <Text strong>{formatCurrencyINR(record.advanceAmount)}</Text>
                  </Col>
                  <Col xs={12} sm={8} md={4}>
                    <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>Halting Charges</Text>
                    <Text strong>{formatCurrencyINR(record.haltingAmount)}</Text>
                  </Col>
                  <Col xs={12} sm={8} md={4}>
                    <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>Other Charges</Text>
                    <Text strong>{formatCurrencyINR(record.otherCharges)}</Text>
                  </Col>
                  <Col xs={12} sm={8} md={4}>
                    <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>Vendor Payable</Text>
                    <Text strong style={{ color: '#3F6F4A', fontFamily: 'monospace' }}>{formatCurrencyINR(record.vendorFinance?.totalPayable)}</Text>
                  </Col>
                  <Col xs={12} sm={8} md={4}>
                    <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>Movement Status</Text>
                    <Tag>{record.movement?.movementStatus || 'NOT_MOVED'}</Tag>
                  </Col>
                </Row>
              </div>
            ),
            rowExpandable: () => true,
          }}
          pagination={false}
          onChange={(_, __, sorter: any) => {
            if (sorter && sorter.field) {
              setSortField(sorter.field);
              setSortOrder(sorter.order === 'ascend' ? 'asc' : 'desc');
              setCursorStack([null]);
              setPageIndex(0);
            }
          }}
        />
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 16px', borderTop: '1px solid #f0f0f0', flexWrap: 'wrap', gap: 12 }}>
          <Space size="small">
            <Text type="secondary">
              Page {pageIndex + 1} · Showing {data.length} enquiries
            </Text>
            {enquiriesQuery.isFetching && !enquiriesQuery.isLoading && (
              <Tag color="processing">Refreshing...</Tag>
            )}
          </Space>
          <Space size="small">
            <Select
              size="small"
              value={pageSize}
              onChange={(ps) => {
                setPageSize(ps);
                setCursorStack([null]);
                setPageIndex(0);
              }}
              options={[
                { value: 15, label: '15 / page' },
                { value: 30, label: '30 / page' },
                { value: 50, label: '50 / page' },
                { value: 100, label: '100 / page' },
              ]}
            />
            <Button
              size="small"
              disabled={pageIndex === 0 || loading}
              onClick={() => {
                setCursorStack([null]);
                setPageIndex(0);
              }}
            >
              First
            </Button>
            <Button
              size="small"
              disabled={pageIndex === 0 || loading}
              onClick={() => setPageIndex((i) => Math.max(0, i - 1))}
            >
              Previous
            </Button>
            <Button
              size="small"
              type="primary"
              disabled={!hasMore || !nextCursor || loading}
              onClick={() => {
                if (!nextCursor) return;
                setCursorStack((prev) => {
                  const next = prev.slice(0, pageIndex + 1);
                  next.push(nextCursor);
                  return next;
                });
                setPageIndex((i) => i + 1);
              }}
            >
              Next
            </Button>
          </Space>
        </div>
      </Card>
    </div>
  );
}
