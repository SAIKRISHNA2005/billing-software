'use client';

import React, { useState, useEffect } from 'react';
import { Form, Input, InputNumber, Button, Card, Row, Col, Upload, message, Typography, Divider, Space, Tag } from 'antd';
import { UploadOutlined, DeleteOutlined, SaveOutlined, SafetyCertificateOutlined, NumberOutlined, PictureOutlined } from '@ant-design/icons';
import axios from 'axios';
import { useAutoSaveDraft } from '@/hooks/useAutoSaveDraft';
import { DraftRecoveryBanner } from '@/components/common/DraftRecoveryBanner';

const { Title, Text, Paragraph } = Typography;

export default function CompanyProfilePage() {
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [settings, setSettings] = useState<any>(null);

  const fetchSettings = async () => {
    setLoading(true);
    try {
      const res = await axios.get('/api/settings');
      if (res.data && res.data.success) {
        setSettings(res.data.data);
        form.setFieldsValue(res.data.data);
      } else {
        message.error(res.data?.message || 'Failed to load settings');
      }
    } catch (err: any) {
      message.error(err.response?.data?.message || 'Error fetching company settings');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const t = setTimeout(() => { void fetchSettings(); }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const draft = useAutoSaveDraft({
    formType: 'company_profile',
    entityId: 'DEFAULT',
    form,
    baseUpdatedAt: settings?.updatedAt || null,
    enabled: !loading,
  });

  const handleSave = async (values: any) => {
    const expectedUpdatedAt = settings?.updatedAt;
    if (!expectedUpdatedAt) {
      message.warning('Settings version unavailable. Refreshing...');
      await fetchSettings();
      return;
    }
    setSaving(true);
    try {
      const payload = {
        ...values,
        gstin: values.gstin !== undefined ? String(values.gstin).trim().toUpperCase() : '',
        pan: values.pan !== undefined ? String(values.pan).trim().toUpperCase() : '',
        bankName: values.bankName !== undefined ? String(values.bankName).trim() : '',
        accountNumber: values.accountNumber !== undefined ? String(values.accountNumber).trim() : '',
        ifscCode: values.ifscCode !== undefined ? String(values.ifscCode).trim().toUpperCase() : '',
        branch: values.branch !== undefined ? String(values.branch).trim() : '',
        expectedUpdatedAt,
      };
      const res = await axios.put('/api/settings', payload);
      if (res.data && res.data.success) {
        await draft.markSubmissionSuccess();
        message.success('Company profile & numbering settings updated!');
        setSettings(res.data.data);
        form.setFieldsValue(res.data.data);
      } else {
        const msg = res.data?.message || 'Failed to update settings';
        await draft.markSubmissionFailure(new Error(msg));
        message.error(msg);
      }
    } catch (err: any) {
      await draft.markSubmissionFailure(err);
      if (err.response?.status === 409) {
        message.error('Settings were updated elsewhere. Refreshing latest settings...');
        await fetchSettings();
        return;
      }
      message.error(err.response?.data?.message || 'Error saving settings');
    } finally {
      setSaving(false);
    }
  };

  const handleFileUpload = (type: 'seal' | 'signature') => async (options: any) => {
    const { file, onSuccess, onError } = options;
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = async () => {
      const base64Data = (reader.result as string).split(',')[1];
      try {
        const url = type === 'seal' ? '/api/settings/seal' : '/api/settings/signature';
        const res = await axios.post(url, {
          base64Data,
          contentType: file.type || 'image/png'
        });
        if (res.data && res.data.success) {
          message.success(`${type === 'seal' ? 'Company Seal' : 'Signature'} uploaded successfully!`);
          setSettings(res.data.data);
          onSuccess('OK');
        } else {
          message.error(res.data?.message || 'Upload failed');
          onError(new Error(res.data?.message));
        }
      } catch (err: any) {
        message.error('File upload failed');
        onError(err);
      }
    };
  };

  const handleRemoveImage = async (type: 'seal' | 'signature') => {
    try {
      const url = type === 'seal' ? '/api/settings/seal' : '/api/settings/signature';
      const res = await axios.delete(url);
      if (res.data && res.data.success) {
        message.success(`${type === 'seal' ? 'Company Seal' : 'Signature'} removed`);
        setSettings(res.data.data);
      } else {
        message.error(res.data?.message || 'Removal failed');
      }
    } catch (err: any) {
      message.error('Error removing image');
    }
  };

  return (
    <div style={{ padding: 24, maxWidth: 1200, margin: '0 auto' }}>
      <Title level={1} style={{ marginBottom: 24, fontSize: 24, color: '#1E2933' }}>
        <SafetyCertificateOutlined style={{ marginRight: 8, color: '#17324D' }} />
        Company Profile & Settings
      </Title>

      <DraftRecoveryBanner
        status={draft.status}
        statusMessage={draft.statusMessage}
        recoverableDraft={draft.recoverableDraft}
        hasServerConflict={draft.hasServerConflict}
        onResume={draft.resumeDraft}
        onDiscard={draft.discardDraft}
      />
      <Form form={form} layout="vertical" onFinish={handleSave} disabled={loading} onValuesChange={() => draft.scheduleSave()}>
        <Row gutter={[24, 24]}>
          <Col xs={24} lg={16}>
            <Card title="Company Information" loading={loading} style={{ borderRadius: 8 }}>
              <Row gutter={16}>
                <Col span={24}>
                  <Form.Item
                    name="companyName"
                    label="Company Legal Name"
                    rules={[{ required: true, message: 'Please enter company name' }]}
                  >
                    <Input placeholder="e.g. SAIKRISHNA TRANSPORT & LOGISTICS" />
                  </Form.Item>
                </Col>
                <Col span={24}>
                  <Form.Item name="address" label="Registered Address">
                    <Input.TextArea rows={3} placeholder="Full office address for bill header" />
                  </Form.Item>
                </Col>
                <Col xs={24} md={12}>
                  <Form.Item name="phone" label="Phone Number">
                    <Input placeholder="+91 98765 43210" />
                  </Form.Item>
                </Col>
                <Col xs={24} md={12}>
                  <Form.Item name="email" label="Contact Email" rules={[{ type: 'email', message: 'Enter a valid email address' }]}>
                    <Input placeholder="contact@company.com" />
                  </Form.Item>
                </Col>
              </Row>
            </Card>

            <Card title="Tax Registration" loading={loading} style={{ marginTop: 24, borderRadius: 8 }}>
              <Row gutter={16}>
                <Col xs={24} md={12}>
                  <Form.Item
                    name="gstin"
                    label="GSTIN"
                    rules={[
                      {
                        validator: (_, val) => {
                          const v = String(val ?? '').trim().toUpperCase();
                          if (!v) return Promise.resolve();
                          if (/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(v)) {
                            return Promise.resolve();
                          }
                          return Promise.reject(new Error('Invalid GSTIN (e.g. 33AAAAA0000A1Z5)'));
                        },
                      },
                    ]}
                  >
                    <Input placeholder="33AAAAA0000A1Z5" maxLength={15} style={{ textTransform: 'uppercase' }} />
                  </Form.Item>
                </Col>
                <Col xs={24} md={12}>
                  <Form.Item
                    name="pan"
                    label="PAN"
                    rules={[
                      {
                        validator: (_, val) => {
                          const v = String(val ?? '').trim().toUpperCase();
                          if (!v) return Promise.resolve();
                          if (/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/.test(v)) return Promise.resolve();
                          return Promise.reject(new Error('Invalid PAN (e.g. AAAAA0000A)'));
                        },
                      },
                    ]}
                  >
                    <Input placeholder="AAAAA0000A" maxLength={10} style={{ textTransform: 'uppercase' }} />
                  </Form.Item>
                </Col>
              </Row>
            </Card>

            <Card title="Bank Details (Printed on Invoices)" loading={loading} style={{ marginTop: 24, borderRadius: 8 }}>
              <Row gutter={16}>
                <Col xs={24} md={12}>
                  <Form.Item name="bankName" label="Bank Name" rules={[{ max: 120, message: 'Max 120 characters' }]}>
                    <Input placeholder="e.g. HDFC BANK" />
                  </Form.Item>
                </Col>
                <Col xs={24} md={12}>
                  <Form.Item
                    name="accountNumber"
                    label="Account Number"
                    extra="Stored as text to preserve leading zeros"
                    rules={[
                      {
                        validator: (_, val) => {
                          const v = String(val ?? '').trim();
                          if (!v) return Promise.resolve();
                          if (/^[A-Za-z0-9\- ]{4,34}$/.test(v)) return Promise.resolve();
                          return Promise.reject(new Error('Account number must be 4-34 alphanumeric characters'));
                        },
                      },
                    ]}
                  >
                    <Input placeholder="e.g. 001234567890" maxLength={34} />
                  </Form.Item>
                </Col>
                <Col xs={24} md={12}>
                  <Form.Item
                    name="ifscCode"
                    label="IFSC Code"
                    rules={[
                      {
                        validator: (_, val) => {
                          const v = String(val ?? '').trim().toUpperCase();
                          if (!v) return Promise.resolve();
                          if (/^[A-Z]{4}0[A-Z0-9]{6}$/.test(v)) return Promise.resolve();
                          return Promise.reject(new Error('Invalid IFSC (e.g. HDFC0001234)'));
                        },
                      },
                    ]}
                  >
                    <Input placeholder="e.g. HDFC0001234" maxLength={11} style={{ textTransform: 'uppercase' }} />
                  </Form.Item>
                </Col>
                <Col xs={24} md={12}>
                  <Form.Item name="branch" label="Branch" rules={[{ max: 120, message: 'Max 120 characters' }]}>
                    <Input placeholder="e.g. PARRYS, CHENNAI" />
                  </Form.Item>
                </Col>
              </Row>
            </Card>

            <Card title="Numbering Sequences Configuration" loading={loading} style={{ marginTop: 24, borderRadius: 8 }}>
              <Paragraph type="secondary">
                Configure starting numbers for auto-generated sequences. Modifying start numbers will affect new sequences.
              </Paragraph>
              <Row gutter={16}>
                <Col xs={24} md={12}>
                  <Form.Item
                    name="enquiryStartNumber"
                    label="Enquiry Start Number"
                    rules={[{ required: true, message: 'Enquiry start number is required' }]}
                  >
                    <InputNumber style={{ width: '100%' }} min={1} addonBefore={<NumberOutlined />} />
                  </Form.Item>
                </Col>
                <Col xs={24} md={12}>
                  <Form.Item
                    name="billStartNumber"
                    label="Bill Sequence Start (per FY)"
                    rules={[{ required: true, message: 'Bill start number is required' }]}
                  >
                    <InputNumber style={{ width: '100%' }} min={1} addonBefore={<NumberOutlined />} />
                  </Form.Item>
                </Col>
              </Row>
            </Card>
          </Col>

          <Col xs={24} lg={8}>
            <Card title="Company Seal & Signature" loading={loading} style={{ borderRadius: 8 }}>
              <div style={{ marginBottom: 24 }}>
                <Text strong style={{ display: 'block', marginBottom: 8 }}>
                  <PictureOutlined style={{ marginRight: 6 }} />
                  Company Official Seal
                </Text>
                {settings?.sealViewUrl ? (
                  <div style={{ textAlign: 'center', border: '1px dashed #d9d9d9', borderRadius: 8, padding: 12 }}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={settings.sealViewUrl}
                      alt="Company Seal"
                      style={{ maxHeight: 120, maxWidth: '100%', objectFit: 'contain' }}
                    />
                    <div style={{ marginTop: 8 }}>
                      <Button
                        type="text"
                        danger
                        icon={<DeleteOutlined />}
                        onClick={() => handleRemoveImage('seal')}
                      >
                        Remove Seal
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Upload customRequest={handleFileUpload('seal')} showUploadList={false} accept="image/*">
                    <Button icon={<UploadOutlined />} style={{ width: '100%' }}>
                      Upload Official Seal
                    </Button>
                  </Upload>
                )}
              </div>

              <Divider style={{ margin: '16px 0' }} />

              <div>
                <Text strong style={{ display: 'block', marginBottom: 8 }}>
                  <PictureOutlined style={{ marginRight: 6 }} />
                  Authorized Signature
                </Text>
                {settings?.signatureViewUrl ? (
                  <div style={{ textAlign: 'center', border: '1px dashed #d9d9d9', borderRadius: 8, padding: 12 }}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={settings.signatureViewUrl}
                      alt="Authorized Signature"
                      style={{ maxHeight: 100, maxWidth: '100%', objectFit: 'contain' }}
                    />
                    <div style={{ marginTop: 8 }}>
                      <Button
                        type="text"
                        danger
                        icon={<DeleteOutlined />}
                        onClick={() => handleRemoveImage('signature')}
                      >
                        Remove Signature
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Upload customRequest={handleFileUpload('signature')} showUploadList={false} accept="image/*">
                    <Button icon={<UploadOutlined />} style={{ width: '100%' }}>
                      Upload Signature
                    </Button>
                  </Upload>
                )}
              </div>
            </Card>

            <Card style={{ marginTop: 24, borderRadius: 8, textAlign: 'center' }}>
              <Button
                type="primary"
                icon={<SaveOutlined />}
                size="large"
                loading={saving}
                onClick={() => form.submit()}
                style={{ width: '100%' }}
              >
                Save All Settings
              </Button>
            </Card>
          </Col>
        </Row>
      </Form>
    </div>
  );
}
