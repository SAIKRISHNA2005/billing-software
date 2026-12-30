'use client';

import React, { useState, useEffect } from 'react';
import { Card, Row, Col, Table, Tag, Button, Typography, Space, Descriptions, Modal, Form, Input, InputNumber, Select, DatePicker, Spin, message } from 'antd';
import { FileTextOutlined, ArrowLeftOutlined, EditOutlined, DownloadOutlined, DollarOutlined, PrinterOutlined, EyeOutlined } from '@ant-design/icons';
import { useRouter, useParams } from 'next/navigation';
import axios from 'axios';
import { useAutoSaveDraft } from '@/hooks/useAutoSaveDraft';
import { DraftRecoveryBanner } from '@/components/common/DraftRecoveryBanner';
import dayjs from 'dayjs';
import { formatCurrencyINR, formatDate } from '@/lib/utils/format';
import { ActionConfirmPopover } from '@/components/common/ActionConfirmPopover';
import { createIdempotencyKey } from '@/lib/utils/idempotency';
import { useTheme } from '@/components/providers/ThemeContext';
import { downloadBillPdf } from '@/lib/client/billDownloader';

const { Title, Text } = Typography;
const { Option } = Select;

export default function ProcessedBillDetailPage() {
  const router = useRouter();
  const params = useParams();
  const id = params.id as string;
  const { themeMode } = useTheme();
  const isDark = themeMode === 'dark';

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [bill, setBill] = useState<any>(null);

  // PDF Modal State
  const [pdfModalVisible, setPdfModalVisible] = useState(false);
  const [pdfGenerating, setPdfGenerating] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [pdfData, setPdfData] = useState<{ pdfUrl?: string; pdfBase64?: string; html?: string } | null>(null);
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);

  // Payment Modal State
  const [paymentModalVisible, setPaymentModalVisible] = useState(false);
  const [recordingPayment, setRecordingPayment] = useState(false);
  const [processingDraft, setProcessingDraft] = useState(false);
  const [form] = Form.useForm();

  const handleProcessDraft = async () => {
    if (processingDraft || !bill || String(bill.status || '').toUpperCase() !== 'DRAFT') return;
    setProcessingDraft(true);
    try {
      const res = await axios.post(
        `/api/billing/bills/${id}/process`,
        {
          billingDate: bill.billingDate,
          remarks: bill.remarks,
          items: bill.items,
        },
        { headers: { 'x-idempotency-key': createIdempotencyKey(`draft_proc_${id}`) } }
      );
      if (res.data && res.data.success) {
        message.success(`Draft promoted! Assigned Bill Number: ${res.data.data?.billNumber || ''}`);
        await fetchBillDetail();
      } else {
        message.error(res.data?.message || 'Failed to process draft bill');
      }
    } catch (err: any) {
      message.error(err.response?.data?.message || err.message || 'Error processing draft bill');
    } finally {
      setProcessingDraft(false);
    }
  };

  const fetchBillDetail = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await axios.get(`/api/billing/bills/${id}`);
      if (res.data && res.data.success && res.data.data) {
        setBill(res.data.data);
      } else {
        const msg = res.data?.message || 'Bill not found';
        setBill(null);
        setLoadError(msg);
        message.error(msg);
      }
    } catch (err: any) {
      const msg = err.response?.data?.message || 'Error loading bill';
      setBill(null);
      setLoadError(msg);
      message.error(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!id) return;
    const t = setTimeout(() => { void fetchBillDetail(); }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Direct PDF Download with exact Invoice ID filename
  const handleDownloadPdf = async () => {
    setDownloadingPdf(true);
    const invoiceNum = bill?.billNumber ? String(bill.billNumber).replace(/[\/\\]/g, '-') : id;
    const filename = `Invoice_${invoiceNum}.pdf`;
    const hideLoading = message.loading(`Preparing PDF invoice for ${bill?.billNumber || id}...`, 0);
    try {
      let base64 = pdfData?.pdfBase64;
      let html = pdfData?.html;

      if (!base64 && !html) {
        const res = await axios.get(`/api/billing/pdf/${id}`);
        if (!res.data || !res.data.success) {
          throw new Error(res.data?.message || 'Failed to fetch bill PDF');
        }
        base64 = res.data.data?.pdfBase64;
        html = res.data.data?.html;
        setPdfData(res.data.data);
      }

      await downloadBillPdf({ pdfBase64: base64, html, filename });
      message.success(`Invoice ${bill?.billNumber || id} downloaded successfully!`);
    } catch (err: any) {
      const errorMsg = err.response?.data?.message || err.message || 'Error downloading PDF';
      message.error(errorMsg);
    } finally {
      hideLoading();
      setDownloadingPdf(false);
    }
  };

  const handleGeneratePdf = async () => {
    setPdfGenerating(true);
    try {
      const res = await axios.get(`/api/billing/pdf/${id}`);
      if (res.data && res.data.success) {
        setPdfData(res.data.data);
        if (res.data.data?.pdfBase64) {
          try {
            const byteCharacters = atob(res.data.data.pdfBase64);
            const byteNumbers = new Array(byteCharacters.length);
            for (let i = 0; i < byteCharacters.length; i++) {
              byteNumbers[i] = byteCharacters.charCodeAt(i);
            }
            const byteArray = new Uint8Array(byteNumbers);
            const blob = new Blob([byteArray], { type: 'application/pdf' });
            const blobUrl = URL.createObjectURL(blob);
            setPreviewBlobUrl(blobUrl);
          } catch (blobErr) {
            console.error('Error creating Blob URL:', blobErr);
          }
        }
        setPdfModalVisible(true);
      } else {
        message.error(res.data?.message || 'Failed to generate PDF');
      }
    } catch (err: any) {
      message.error(err.response?.data?.message || 'Error generating PDF');
    } finally {
      setPdfGenerating(false);
    }
  };

  const draft = useAutoSaveDraft({
    formType: 'bill_payment',
    entityId: id,
    form,
    enabled: paymentModalVisible,
  });

  const handleRecordPayment = async (values: any) => {
    setRecordingPayment(true);
    try {
      const idempotencyKey = await draft.beginSubmission();
      if (!idempotencyKey) return;
      const payload = {
        billId: id,
        amount: values.amount,
        paymentDate: values.paymentDate ? values.paymentDate.format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD'),
        paymentMode: values.paymentMode,
        referenceNo: values.referenceNo,
        notes: values.notes,
      };

      const res = await axios.post('/api/billing/payments', payload, {
        headers: { 'x-idempotency-key': idempotencyKey },
      });
      if (res.data && res.data.success) {
        await draft.markSubmissionSuccess();
        message.success('Client payment recorded successfully!');
        setPaymentModalVisible(false);
        form.resetFields();
        fetchBillDetail();
      } else {
        const msg = res.data?.message || 'Failed to record payment';
        await draft.markSubmissionFailure(new Error(msg));
        message.error(msg);
      }
    } catch (err: any) {
      await draft.markSubmissionFailure(err);
      message.error(err.response?.data?.message || 'Error recording payment');
    } finally {
      setRecordingPayment(false);
    }
  };

  if (loading) {
    return (
      <div style={{ padding: 48, textAlign: 'center' }}>
        <Spin size="large" />
        <div style={{ marginTop: 12 }}>
          <Text>Loading bill details...</Text>
        </div>
      </div>
    );
  }

  if (loadError || !bill) {
    return (
      <div style={{ padding: 24, maxWidth: 720, margin: '0 auto' }}>
        <Card>
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            <Title level={1} style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>Bill Not Found</Title>
            <Text type="secondary">
              {loadError || `Could not locate processed bill with ID "${id}".`}
            </Text>
            <Space>
              <Button type="primary" icon={<ArrowLeftOutlined />} onClick={() => router.push('/billing/processed')}>
                Back to Processed Bills
              </Button>
              <Button onClick={() => void fetchBillDetail()}>Retry</Button>
            </Space>
          </Space>
        </Card>
      </div>
    );
  }

  const itemColumns = [
    { title: '#', dataIndex: 'sortOrder', key: 'sortOrder', width: 60 },
    { title: 'Item Description', dataIndex: 'description', key: 'description' },
    {
      title: 'Linked Enquiry ID',
      dataIndex: 'enquiryId',
      key: 'enquiryId',
      render: (enqId: string) =>
        enqId ? (
          <Button type="link" style={{ padding: 0, color: isDark ? '#60A5FA' : '#1D4ED8', fontWeight: 600 }} onClick={() => router.push(`/enquiries/${enqId}`)}>
            {enqId}
          </Button>
        ) : (
          '-'
        ),
    },
    {
      title: 'Amount (₹)',
      dataIndex: 'amount',
      key: 'amount',
      align: 'right' as const,
      render: (amt: number) => <Text strong style={{ color: isDark ? '#F1F5F9' : '#17324D' }}>{formatCurrencyINR(amt)}</Text>,
    },
  ];

  return (
    <div style={{ padding: '4px 0 24px', maxWidth: 1050, margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, flexWrap: 'wrap', gap: 12 }}>
        <Space>
          <Button icon={<ArrowLeftOutlined />} onClick={() => router.back()}>
            Back to Directory
          </Button>
          <Title level={1} style={{ margin: 0, color: isDark ? '#F1F5F9' : '#1E2933', fontSize: 22, fontWeight: 600 }}>
            <FileTextOutlined style={{ marginRight: 8, color: isDark ? '#60A5FA' : '#17324D' }} />
            Invoice ({bill.billNumber})
          </Title>
        </Space>
        <Space wrap>
          <Button
            type="primary"
            icon={<DownloadOutlined />}
            loading={downloadingPdf}
            style={{ backgroundColor: isDark ? '#2563EB' : '#1D4ED8', borderColor: isDark ? '#2563EB' : '#1D4ED8' }}
            onClick={handleDownloadPdf}
          >
            Download PDF
          </Button>
          <Button
            icon={<EyeOutlined />}
            loading={pdfGenerating}
            onClick={() => handleGeneratePdf()}
          >
            Preview Bill
          </Button>
          {String(bill.status || '').toUpperCase() === 'DRAFT' && (
            <ActionConfirmPopover
              title="Process & Promote Draft Bill?"
              description={`Permanently allocate the next official Bill Number for ${formatCurrencyINR(bill.totalAmount)}? This action cannot be undone.`}
              okText="Yes, Process Bill"
              cancelText="No, Keep Draft"
              onConfirm={handleProcessDraft}
              loading={processingDraft}
              placement="bottomRight"
            >
              <Button
                type="primary"
                loading={processingDraft}
                style={{ backgroundColor: '#15803D', borderColor: '#15803D' }}
              >
                Process Draft Bill
              </Button>
            </ActionConfirmPopover>
          )}
          <Button
            type="primary"
            style={{ backgroundColor: isDark ? '#16A34A' : '#3F6F4A', borderColor: isDark ? '#16A34A' : '#3F6F4A' }}
            icon={<DollarOutlined />}
            onClick={() => {
              form.setFieldsValue({
                paymentDate: dayjs(),
                paymentMode: 'BANK_TRANSFER',
                amount: bill.pendingAmount || (bill.totalAmount - (bill.paidAmount || 0)),
              });
              setPaymentModalVisible(true);
            }}
          >
            Record Payment
          </Button>
          <Button
            type="primary"
            icon={<EditOutlined />}
            onClick={() => router.push(`/billing/processed/${id}/edit`)}
          >
            Edit Invoice
          </Button>
        </Space>
      </div>

      <Card style={{ borderRadius: 4, marginBottom: 20 }}>
        <Row gutter={[16, 16]}>
          <Col span={24}>
            <Descriptions title="Invoice Overview" bordered column={{ xs: 1, sm: 2, md: 3 }}>
              <Descriptions.Item label="Bill Number">
                <Text strong style={{ color: isDark ? '#60A5FA' : '#17324D', fontSize: 15 }}>{bill.billNumber}</Text>
              </Descriptions.Item>
              <Descriptions.Item label="Financial Year">
                <Tag color="default">{bill.financialYear || bill.fy}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="Payment Status">
                <Tag
                  style={{
                    fontWeight: 600,
                    borderRadius: 3,
                    background: bill.paymentStatus === 'PAID'
                      ? (isDark ? 'rgba(34, 197, 94, 0.15)' : '#EBF4ED')
                      : bill.paymentStatus === 'PARTIAL'
                      ? (isDark ? 'rgba(234, 179, 8, 0.15)' : '#FDF6E8')
                      : (isDark ? 'rgba(239, 68, 68, 0.15)' : '#FBEFEF'),
                    color: bill.paymentStatus === 'PAID'
                      ? (isDark ? '#4ADE80' : '#166534')
                      : bill.paymentStatus === 'PARTIAL'
                      ? (isDark ? '#FACC15' : '#854D0E')
                      : (isDark ? '#F87171' : '#991B1B'),
                    border: `1px solid ${
                      bill.paymentStatus === 'PAID'
                        ? (isDark ? 'rgba(74, 222, 128, 0.3)' : '#B7D9BF')
                        : bill.paymentStatus === 'PARTIAL'
                        ? (isDark ? 'rgba(250, 204, 21, 0.3)' : '#E8CCA1')
                        : (isDark ? 'rgba(248, 113, 113, 0.3)' : '#E5BDB9')
                    }`,
                  }}
                >
                  {bill.paymentStatus || 'UNPAID'}
                </Tag>
              </Descriptions.Item>
              <Descriptions.Item label="Billing Date">
                {formatDate(bill.billingDate)}
              </Descriptions.Item>
              <Descriptions.Item label="Company Name">
                <strong>{bill.companyName}</strong>
              </Descriptions.Item>
              <Descriptions.Item label="Client Name">
                <strong>{bill.clientName}</strong>
              </Descriptions.Item>
              <Descriptions.Item label="Total Amount">
                <Text strong style={{ color: isDark ? '#F1F5F9' : '#17324D' }}>{formatCurrencyINR(bill.totalAmount)}</Text>
              </Descriptions.Item>
              <Descriptions.Item label="Paid Amount">
                <Text strong style={{ color: isDark ? '#4ADE80' : '#166534' }}>{formatCurrencyINR(bill.paidAmount || 0)}</Text>
              </Descriptions.Item>
              <Descriptions.Item label="Pending Amount">
                <Text strong style={{ color: isDark ? '#F87171' : '#A8473C' }}>{formatCurrencyINR(bill.pendingAmount !== undefined ? bill.pendingAmount : (bill.totalAmount - (bill.paidAmount || 0)))}</Text>
              </Descriptions.Item>
              <Descriptions.Item label="Remarks" span={3}>
                {bill.remarks || 'No remarks provided.'}
              </Descriptions.Item>
            </Descriptions>
          </Col>
        </Row>
      </Card>

      <Card title="Itemized Invoice Charges" style={{ borderRadius: 4, marginBottom: 20 }}>
        <Table
          columns={itemColumns}
          dataSource={bill.items || []}
          rowKey="id"
          pagination={false}
          footer={() => (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text strong style={{ fontSize: 14, color: isDark ? '#94A3B8' : '#34424C' }}>Total Billed Amount:</Text>
              <Title level={3} style={{ margin: 0, color: isDark ? '#F1F5F9' : '#17324D', fontWeight: 700 }}>
                {formatCurrencyINR(bill.totalAmount)}
              </Title>
            </div>
          )}
        />
      </Card>

      {/* PDF Preview Modal */}
      <Modal
        title={`Invoice PDF Preview - ${bill.billNumber || id}`}
        open={pdfModalVisible}
        onCancel={() => setPdfModalVisible(false)}
        width={960}
        style={{ top: 20 }}
        footer={[
          <Button key="close" onClick={() => setPdfModalVisible(false)}>
            Close
          </Button>,
          <Button
            key="download-pdf"
            type="primary"
            icon={<DownloadOutlined />}
            loading={downloadingPdf}
            style={{ backgroundColor: isDark ? '#2563EB' : '#1D4ED8', borderColor: isDark ? '#2563EB' : '#1D4ED8' }}
            onClick={handleDownloadPdf}
          >
            Download PDF
          </Button>,
          pdfData?.pdfUrl && (
            <Button
              key="download-drive"
              icon={<DownloadOutlined />}
              onClick={() => window.open(pdfData.pdfUrl, '_blank')}
            >
              Open Drive File
            </Button>
          ),
        ]}
      >
        <div style={{ height: '75vh', width: '100%', display: 'flex', flexDirection: 'column' }}>
          {previewBlobUrl || pdfData?.pdfBase64 ? (
            <iframe
              src={previewBlobUrl || `data:application/pdf;base64,${pdfData?.pdfBase64}`}
              style={{ width: '100%', height: '100%', border: 'none', borderRadius: 4 }}
              title="PDF Preview"
            />
          ) : pdfData?.html ? (
            <iframe
              srcDoc={pdfData.html}
              style={{ width: '100%', height: '100%', border: 'none', borderRadius: 4, background: '#fff' }}
              title="Invoice HTML Preview"
            />
          ) : (
            <div style={{ textAlign: 'center', padding: 40, margin: 'auto' }}>
              <Spin tip="Generating PDF preview..." />
            </div>
          )}
        </div>
      </Modal>

      {/* Record Payment Modal */}
      <Modal
        title={`Record Client Payment for Bill ${bill.billNumber}`}
        open={paymentModalVisible}
        onCancel={() => setPaymentModalVisible(false)}
        onOk={() => form.submit()}
        confirmLoading={recordingPayment}
        okText="Save Payment"
      >
        <DraftRecoveryBanner
          status={draft.status}
          statusMessage={draft.statusMessage}
          recoverableDraft={draft.recoverableDraft}
          hasServerConflict={draft.hasServerConflict}
          onResume={draft.resumeDraft}
          onDiscard={draft.discardDraft}
        />
        <Form form={form} layout="vertical" onFinish={handleRecordPayment} onValuesChange={() => draft.scheduleSave()}>
          <Form.Item
            name="amount"
            label="Payment Amount (₹)"
            rules={[{ required: true, message: 'Please enter payment amount' }]}
          >
            <InputNumber
              style={{ width: '100%' }}
              min={1}
              max={bill.pendingAmount || bill.totalAmount}
              formatter={(value) => `₹ ${value}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}
              parser={(value) => value?.replace(/₹\s?|(,*)/g, '') as unknown as number}
            />
          </Form.Item>

          <Form.Item
            name="paymentDate"
            label="Payment Date"
            rules={[{ required: true, message: 'Please select payment date' }]}
          >
            <DatePicker style={{ width: '100%' }} format="DD-MM-YYYY" />
          </Form.Item>

          <Form.Item
            name="paymentMode"
            label="Payment Mode"
            rules={[{ required: true, message: 'Please select payment mode' }]}
          >
            <Select>
              <Option value="BANK_TRANSFER">Bank Transfer (NEFT/RTGS/IMPS)</Option>
              <Option value="CASH">Cash</Option>
              <Option value="CHEQUE">Cheque</Option>
              <Option value="UPI">UPI / Digital Wallet</Option>
            </Select>
          </Form.Item>

          <Form.Item name="referenceNo" label="Reference / UTR / Cheque No">
            <Input placeholder="e.g. UTR12345678" />
          </Form.Item>

          <Form.Item name="notes" label="Notes / Remarks">
            <Input.TextArea rows={2} placeholder="Optional payment notes" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
