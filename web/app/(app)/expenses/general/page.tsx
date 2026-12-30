'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  Table,
  Card,
  Button,
  Input,
  Select,
  DatePicker,
  Space,
  Tag,
  Typography,
  Row,
  Col,
  Statistic,
  Drawer,
  Form,
  InputNumber,
  Popconfirm,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  PlusOutlined,
  SearchOutlined,
  ReloadOutlined,
  EditOutlined,
  DeleteOutlined,
  ShopOutlined,
  FileDoneOutlined,
  DownloadOutlined,
} from '@ant-design/icons';
import axios from 'axios';
import { useAutoSaveDraft } from '@/hooks/useAutoSaveDraft';
import { DraftRecoveryBanner } from '@/components/common/DraftRecoveryBanner';
import dayjs from 'dayjs';
import { formatCurrencyINR } from '@/lib/utils/format';
import { ActionConfirmPopover } from '@/components/common/ActionConfirmPopover';
import {
  GeneralExpenseItem,
  GENERAL_EXPENSE_CATEGORIES,
  getGeneralCategoryColor,
  formatINR,
  ExpenseTotals,
} from '@/lib/utils/expensesHelper';
import { exportToExcel } from '@/lib/utils/exportHelper';
import { formatDate } from '@/lib/utils/format';

import { useTheme } from '@/components/providers/ThemeContext';

const { Title, Text } = Typography;
const { RangePicker } = DatePicker;

export default function GeneralExpensesPage() {
  const { isDark } = useTheme();
  const [data, setData] = useState<GeneralExpenseItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  // Filters
  const [searchText, setSearchText] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string | undefined>(undefined);
  const [dateRange, setDateRange] = useState<[dayjs.Dayjs | null, dayjs.Dayjs | null] | null>(null);

  // Summary totals
  const [summaryTotals, setSummaryTotals] = useState<ExpenseTotals>({
    totalAmount: 0,
    count: 0,
    categoryBreakdown: {},
  });

  // Drawer state
  const [drawerVisible, setDrawerVisible] = useState(false);
  const [editingItem, setEditingItem] = useState<GeneralExpenseItem | null>(null);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [form] = Form.useForm();

  const fetchExpenses = useCallback(async () => {
    setLoading(true);
    try {
      const params: Record<string, string> = {
        page: String(page),
        limit: String(pageSize),
      };

      if (searchText) params.search = searchText;
      if (categoryFilter) params.category = categoryFilter;
      if (dateRange && dateRange[0] && dateRange[1]) {
        params.fromDate = dateRange[0].format('DD-MM-YYYY');
        params.toDate = dateRange[1].format('DD-MM-YYYY');
      }

      const res = await axios.get('/api/expenses/general', { params });
      if (res.data.success && res.data.data) {
        setData(res.data.data.items || []);
        setTotal(res.data.data.total || 0);
        if (res.data.data.totals) {
          setSummaryTotals(res.data.data.totals);
        }
      } else {
        message.error(res.data.message || 'Failed to fetch general expenses');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error fetching general expenses';
      message.error(msg);
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, searchText, categoryFilter, dateRange]);

  useEffect(() => {
    const t = setTimeout(() => { void fetchExpenses(); }, 0);
    return () => clearTimeout(t);
  }, [fetchExpenses]);

  const handleResetFilters = () => {
    setSearchText('');
    setCategoryFilter(undefined);
    setDateRange(null);
    setPage(1);
  };

  const generalExportColumns = [
    { key: 'id', title: 'Expense ID' },
    { key: 'expenseDate', title: 'Date' },
    { key: 'category', title: 'Category' },
    { key: 'amount', title: 'Amount (INR)' },
    { key: 'description', title: 'Description' },
  ];

  const handleExportFiltered = () => {
    if (data.length === 0) {
      message.warning('No general expense records to export');
      return;
    }
    const formattedData = data.map((item) => ({ ...item, expenseDate: formatDate(item.expenseDate) }));
    exportToExcel(formattedData, generalExportColumns, `General_Expenses_Filtered_${dayjs().format('YYYY-MM-DD')}`);
    message.success(`Exported ${data.length} filtered general expense records to Excel`);
  };

  const handleExportAll = async () => {
    try {
      message.loading({ content: 'Fetching all general expenses for export...', key: 'exportGen' });
      const res = await axios.get('/api/expenses/general?limit=2000');
      const allItems = res.data?.data?.items || data;
      if (allItems.length === 0) {
        message.warning({ content: 'No general expenses available to export', key: 'exportGen' });
        return;
      }
      const formattedItems = allItems.map((item: GeneralExpenseItem) => ({ ...item, expenseDate: formatDate(item.expenseDate) }));
      exportToExcel(formattedItems, generalExportColumns, `General_Expenses_ALL_${dayjs().format('YYYY-MM-DD')}`);
      message.success({ content: `Exported all ${allItems.length} general expense records to Excel`, key: 'exportGen' });
    } catch {
      if (data.length > 0) {
        const formattedData = data.map((item) => ({ ...item, expenseDate: formatDate(item.expenseDate) }));
        exportToExcel(formattedData, generalExportColumns, `General_Expenses_ALL_${dayjs().format('YYYY-MM-DD')}`);
      } else {
        message.error({ content: 'Failed to fetch all general expenses for export', key: 'exportGen' });
      }
    }
  };

  const handleOpenDrawer = (item?: GeneralExpenseItem) => {
    if (item) {
      setEditingItem(item);
      let parsedDate = dayjs();
      if (item.expenseDate) {
        if (/^\d{2}-\d{2}-\d{4}$/.test(item.expenseDate.trim())) {
          const [d, m, y] = item.expenseDate.trim().split('-').map(Number);
          parsedDate = dayjs(new Date(y, m - 1, d));
        } else {
          const p = dayjs(item.expenseDate);
          if (p.isValid()) parsedDate = p;
        }
      }
      form.setFieldsValue({
        expenseDate: parsedDate,
        category: item.category,
        amount: item.amount,
        description: item.description,
      });
    } else {
      setEditingItem(null);
      form.resetFields();
      form.setFieldsValue({
        expenseDate: dayjs(),
        category: 'Office Stationery',
      });
    }
    setDrawerVisible(true);
  };

  const draft = useAutoSaveDraft({
    formType: 'general_expense',
    entityId: editingItem ? editingItem.id : null,
    form,
    baseUpdatedAt: editingItem ? ((editingItem as any).updatedAt || null) : null,
    enabled: drawerVisible,
  });

  const handleDrawerSubmit = async () => {
    try {
      const values = await form.validateFields();
      setDrawerLoading(true);

      const payload = {
        expenseDate: values.expenseDate.format('DD-MM-YYYY'),
        category: values.category,
        amount: values.amount,
        description: values.description || '',
      };

      if (editingItem) {
        const expectedUpdatedAt = (editingItem as { updatedAt?: string }).updatedAt || '';
        const res = await axios.put(`/api/expenses/general/${editingItem.id}`, {
          ...payload,
          expectedUpdatedAt,
        });
        if (res.data.success) {
          await draft.markSubmissionSuccess();
          message.success('General expense updated successfully');
          setDrawerVisible(false);
          fetchExpenses();
        } else {
          const msg = res.data.message || 'Update failed';
          await draft.markSubmissionFailure(new Error(msg));
          message.error(msg);
        }
      } else {
        const idempotencyKey = await draft.beginSubmission();
        if (!idempotencyKey) return;
        const res = await axios.post('/api/expenses/general', payload, {
          headers: { 'x-idempotency-key': idempotencyKey },
        });
        if (res.data.success) {
          await draft.markSubmissionSuccess();
          message.success('General expense recorded successfully');
          setDrawerVisible(false);
          fetchExpenses();
        } else {
          const msg = res.data.message || 'Creation failed';
          await draft.markSubmissionFailure(new Error(msg));
          message.error(msg);
        }
      }
    } catch (err: unknown) {
      await draft.markSubmissionFailure(err);
      if (axios.isAxiosError(err) && err.response?.data?.message) {
        message.error(err.response.data.message);
      } else if (err instanceof Error) {
        message.error(err.message);
      }
    } finally {
      setDrawerLoading(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const res = await axios.delete(`/api/expenses/general/${id}`);
      if (res.data.success) {
        message.success('General expense deleted successfully');
        fetchExpenses();
      } else {
        message.error(res.data.message || 'Failed to delete expense');
      }
    } catch (err: unknown) {
      if (axios.isAxiosError(err) && err.response?.data?.message) {
        message.error(err.response.data.message);
      } else {
        message.error('Delete failed');
      }
    }
  };

  const getCategoryTagStyle = (cat: string) => {
    switch (cat) {
      case 'Office Stationery':
        return { bg: isDark ? '#1E293B' : '#EFF6FF', text: isDark ? '#60A5FA' : '#1D4ED8', border: isDark ? '#3B82F6' : '#93C5FD' };
      case 'Internet':
        return { bg: isDark ? '#134E4A' : '#F0FDFA', text: isDark ? '#2DD4BF' : '#0F766E', border: isDark ? '#14B8A6' : '#99F6E4' };
      case 'Electricity':
        return { bg: isDark ? '#451A03' : '#FEFCE8', text: isDark ? '#FBBF24' : '#B45309', border: isDark ? '#F59E0B' : '#FDE047' };
      case 'Tea/Coffee':
        return { bg: isDark ? '#27272A' : '#F8FAFC', text: isDark ? '#A1A1AA' : '#475569', border: isDark ? '#52525B' : '#CBD5E1' };
      case 'Maintenance':
        return { bg: isDark ? '#1E1B4B' : '#EEF2FF', text: isDark ? '#818CF8' : '#4338CA', border: isDark ? '#6366F1' : '#C7D2FE' };
      case 'Salary-Related':
        return { bg: isDark ? '#052E16' : '#F0FDF4', text: isDark ? '#4ADE80' : '#15803D', border: isDark ? '#22C55E' : '#BBF7D0' };
      case 'Office Repairs':
        return { bg: isDark ? '#312E81' : '#F5F3FF', text: isDark ? '#A78BFA' : '#6D28D9', border: isDark ? '#8B5CF6' : '#DDD6FE' };
      default:
        return { bg: isDark ? '#1E293B' : '#F1F5F9', text: isDark ? '#94A3B8' : '#475569', border: isDark ? '#334155' : '#CBD5E1' };
    }
  };

  const columns: ColumnsType<GeneralExpenseItem> = [
    {
      title: 'Expense Date',
      dataIndex: 'expenseDate',
      key: 'expenseDate',
      width: 130,
      render: (val: string) => <Text strong style={{ color: isDark ? '#F1F5F9' : '#0F172A' }}>{formatDate(val)}</Text>,
    },
    {
      title: 'Category',
      dataIndex: 'category',
      key: 'category',
      width: 180,
      render: (cat: string) => {
        const s = getCategoryTagStyle(cat);
        return (
          <Tag style={{ backgroundColor: s.bg, color: s.text, borderColor: s.border, fontSize: 13, padding: '2px 8px', fontWeight: 600 }}>
            {cat}
          </Tag>
        );
      },
    },
    {
      title: 'Amount',
      dataIndex: 'amount',
      key: 'amount',
      width: 140,
      align: 'right',
      render: (amt: number) => (
        <span style={{ color: isDark ? '#F8FAFC' : '#0F172A', fontSize: 13, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
          {formatINR(amt)}
        </span>
      ),
    },
    {
      title: 'Description',
      dataIndex: 'description',
      key: 'description',
      ellipsis: true,
      render: (desc: string) => <span style={{ color: isDark ? '#CBD5E1' : '#334155' }}>{desc || '-'}</span>,
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 120,
      align: 'center',
      render: (_, record) => (
        <Space size="small">
          <Button
            size="small"
            icon={<EditOutlined />}
            aria-label={`Edit expense ${record.id}`}
            onClick={() => handleOpenDrawer(record)}
            style={{
              color: isDark ? '#93C5FD' : '#2563EB',
              borderColor: isDark ? '#3B82F6' : '#93C5FD',
              backgroundColor: isDark ? '#1E293B' : '#EFF6FF',
            }}
          />
          <ActionConfirmPopover
            title="Delete Expense Record?"
            description="Are you sure you want to permanently delete this administrative expense?"
            okText="Yes, Delete"
            cancelText="No, Keep It"
            onConfirm={() => handleDelete(record.id)}
            placement="topRight"
          >
            <Button
              size="small"
              danger
              icon={<DeleteOutlined />}
              aria-label={`Delete expense ${record.id}`}
              style={{
                color: isDark ? '#F87171' : '#DC2626',
                borderColor: isDark ? '#7F1D1D' : '#FCA5A5',
                backgroundColor: isDark ? '#450A0A' : '#FEF2F2',
              }}
            />
          </ActionConfirmPopover>
        </Space>
      ),
    },
  ];

  return (
    <div style={{ padding: '24px', maxWidth: 1400, margin: '0 auto' }}>
      {/* Header */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 20,
        }}
      >
        <div>
          <Title level={1} style={{ margin: 0, fontSize: 20, color: isDark ? '#F8FAFC' : '#17324D', letterSpacing: '-0.01em' }}>
            General Expenses
          </Title>
          <Text type="secondary" style={{ fontSize: 13, color: isDark ? '#94A3B8' : '#5F6B73' }}>
            Office, administrative, and overhead expenses tracking and itemized categorization.
          </Text>
        </div>
        <Space wrap>
          <Button icon={<DownloadOutlined />} onClick={handleExportAll}>
            Export All
          </Button>
          <Button
            type="primary"
            icon={<PlusOutlined />}
            size="large"
            onClick={() => handleOpenDrawer()}
          >
            Record Expense
          </Button>
        </Space>
      </div>

      {/* KPI Stats Row */}
      <Row gutter={16} style={{ marginBottom: 20 }}>
        <Col xs={24} sm={12} md={6}>
          <Card size="small" className="spt-kpi-card spt-kpi-steel">
            <Statistic
              title={<span style={{ fontSize: 12, textTransform: 'uppercase', color: isDark ? '#94A3B8' : '#5F6B73', fontWeight: 600 }}>Total General Expenses</span>}
              value={formatCurrencyINR(summaryTotals.totalAmount)}
              valueStyle={{ color: isDark ? '#38BDF8' : '#17324D', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}
            />
          </Card>
        </Col>
        <Col xs={24} sm={12} md={6}>
          <Card size="small" className="spt-kpi-card spt-kpi-steel">
            <Statistic
              title={<span style={{ fontSize: 12, textTransform: 'uppercase', color: isDark ? '#94A3B8' : '#5F6B73', fontWeight: 600 }}>Recorded Entries</span>}
              value={summaryTotals.count}
              prefix={<FileDoneOutlined style={{ color: isDark ? '#60A5FA' : '#365A73' }} />}
              valueStyle={{ color: isDark ? '#F8FAFC' : '#1E2933', fontWeight: 600 }}
            />
          </Card>
        </Col>
        <Col xs={24} sm={12} md={6}>
          <Card size="small" className="spt-kpi-card spt-kpi-green">
            <Statistic
              title={<span style={{ fontSize: 12, textTransform: 'uppercase', color: '#5F6B73', fontWeight: 600 }}>Salary-Related</span>}
              value={formatCurrencyINR(summaryTotals.categoryBreakdown['Salary-Related'] || 0)}
              valueStyle={{ color: '#3F6F4A', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}
            />
          </Card>
        </Col>
        <Col xs={24} sm={12} md={6}>
          <Card size="small" className="spt-kpi-card spt-kpi-teal">
            <Statistic
              title={<span style={{ fontSize: 12, textTransform: 'uppercase', color: '#5F6B73', fontWeight: 600 }}>Electricity & Internet</span>}
              value={formatCurrencyINR(
                (summaryTotals.categoryBreakdown['Electricity'] || 0) +
                (summaryTotals.categoryBreakdown['Internet'] || 0)
              )}
              valueStyle={{ color: '#2F6F73', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}
            />
          </Card>
        </Col>
      </Row>

      {/* Filter Bar */}
      <Card size="small" style={{ marginBottom: 16 }}>
        <Row gutter={[12, 12]} align="middle">
          <Col xs={24} sm={12} md={8}>
            <Input
              placeholder="Search ID, Description..."
              aria-label="Search general expenses"
              prefix={<SearchOutlined />}
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              allowClear
            />
          </Col>
          <Col xs={12} sm={6} md={5}>
            <Select
              placeholder="Category"
              aria-label="Filter expenses by category"
              style={{ width: '100%' }}
              value={categoryFilter}
              onChange={setCategoryFilter}
              allowClear
            >
              {GENERAL_EXPENSE_CATEGORIES.map((cat) => (
                <Select.Option key={cat} value={cat}>
                  {cat}
                </Select.Option>
              ))}
            </Select>
          </Col>
          <Col xs={24} sm={12} md={7}>
            <RangePicker
              style={{ width: '100%' }}
              format="DD-MM-YYYY"
              value={dateRange}
              onChange={(val) => setDateRange(val as [dayjs.Dayjs | null, dayjs.Dayjs | null])}
            />
          </Col>
          <Col xs={24} sm={12} md={4} style={{ textAlign: 'right' }}>
            <Space wrap>
              <Button icon={<ReloadOutlined />} onClick={handleResetFilters}>
                Reset
              </Button>
              <Button type="primary" onClick={fetchExpenses}>
                Filter
              </Button>
              <Button icon={<DownloadOutlined />} onClick={handleExportFiltered}>
                Export Filtered
              </Button>
            </Space>
          </Col>
        </Row>
      </Card>

      {/* Table */}
      <Card bordered={false} bodyStyle={{ padding: 0 }}>
        <Table<GeneralExpenseItem>
          scroll={{ x: 'max-content' }}
          columns={columns}
          dataSource={data}
          rowKey="id"
          loading={loading}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            pageSizeOptions: ['10', '20', '50', '100'],
            onChange: (p, ps) => {
              setPage(p);
              setPageSize(ps);
            },
            showTotal: (tot) => `Total ${tot} general expenses`,
          }}
          summary={(pageData) => {
            let pageTotal = 0;
            pageData.forEach((item) => {
              pageTotal += item.amount || 0;
            });
            return (
              <Table.Summary fixed>
                <Table.Summary.Row
                  style={{
                    background: isDark ? '#1E293B' : '#F1F5F9',
                    borderTop: isDark ? '2px solid #334155' : '2px solid #CBD5E1',
                    borderBottom: isDark ? '2px solid #334155' : '2px solid #CBD5E1',
                  }}
                >
                  <Table.Summary.Cell index={0} colSpan={2}>
                    <span style={{ color: isDark ? '#F8FAFC' : '#0F172A', fontWeight: 700, fontSize: 13 }}>
                      Page Total
                    </span>
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={1} align="right">
                    <span style={{ color: isDark ? '#38BDF8' : '#0284C7', fontFamily: 'monospace', fontWeight: 700, fontSize: 14 }}>
                      {formatINR(pageTotal)}
                    </span>
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={2} colSpan={2} />
                </Table.Summary.Row>
              </Table.Summary>
            );
          }}
        />
      </Card>

      {/* Create / Edit Drawer */}
      <Drawer
        title={editingItem ? `Edit General Expense (${editingItem.id})` : 'Record General Expense'}
        width={480}
        onClose={() => setDrawerVisible(false)}
        open={drawerVisible}
        extra={
          <Space>
            <Button onClick={() => setDrawerVisible(false)}>Cancel</Button>
            <ActionConfirmPopover
              title={editingItem ? 'Save Updated Expense?' : 'Record New General Expense?'}
              description={
                editingItem
                  ? 'Confirm saving modifications for this administrative expense entry.'
                  : 'Confirm saving this administrative operational expense.'
              }
              okText={editingItem ? 'Yes, Update' : 'Yes, Save Expense'}
              cancelText="No, Cancel"
              onConfirm={handleDrawerSubmit}
              loading={drawerLoading}
              placement="bottomRight"
            >
              <Button type="primary" loading={drawerLoading}>
                {editingItem ? 'Update' : 'Save Expense'}
              </Button>
            </ActionConfirmPopover>
          </Space>
        }
      >
        <DraftRecoveryBanner
          status={draft.status}
          statusMessage={draft.statusMessage}
          recoverableDraft={draft.recoverableDraft}
          hasServerConflict={draft.hasServerConflict}
          onResume={draft.resumeDraft}
          onDiscard={draft.discardDraft}
        />
        <Form form={form} layout="vertical" onValuesChange={() => draft.scheduleSave()}>
          <Form.Item
            name="expenseDate"
            label="Expense Date"
            rules={[{ required: true, message: 'Please select expense date' }]}
          >
            <DatePicker style={{ width: '100%' }} format="DD-MM-YYYY" />
          </Form.Item>

          <Form.Item
            name="category"
            label="Expense Category"
            rules={[{ required: true, message: 'Please select a category' }]}
          >
            <Select placeholder="Select category">
              {GENERAL_EXPENSE_CATEGORIES.map((cat) => (
                <Select.Option key={cat} value={cat}>
                  <Tag color={getGeneralCategoryColor(cat)} style={{ marginRight: 8 }}>
                    {cat}
                  </Tag>
                </Select.Option>
              ))}
            </Select>
          </Form.Item>

          <Form.Item
            name="amount"
            label="Amount (₹)"
            rules={[
              { required: true, message: 'Please enter amount' },
              { type: 'number', min: 0.01, message: 'Amount must be greater than 0' },
            ]}
          >
            <InputNumber
              style={{ width: '100%' }}
              precision={2}
              prefix="₹"
              placeholder="0.00"
            />
          </Form.Item>

          <Form.Item name="description" label="Description / Notes">
            <Input.TextArea
              rows={4}
              placeholder="Enter details, vendor invoice info, or itemized notes..."
            />
          </Form.Item>
        </Form>
      </Drawer>
    </div>
  );
}
