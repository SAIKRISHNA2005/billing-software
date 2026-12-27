'use client';

import React from 'react';
import { Alert, Button, Space, Tag, Typography } from 'antd';
import {
  CheckCircleOutlined,
  CloudSyncOutlined,
  DisconnectOutlined,
  ExclamationCircleOutlined,
  HistoryOutlined,
  LoadingOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import type { DraftUiStatus } from '@/hooks/useAutoSaveDraft';
import type { StoredDraftRecord } from '@/lib/drafts/draftStorage';

const { Text } = Typography;

export interface DraftRecoveryBannerProps {
  status: DraftUiStatus;
  statusMessage?: string;
  recoverableDraft: StoredDraftRecord | null;
  hasServerConflict?: boolean;
  onResume: () => void;
  onDiscard: () => void;
}

export const DraftRecoveryBanner: React.FC<DraftRecoveryBannerProps> = ({
  status,
  statusMessage,
  recoverableDraft,
  hasServerConflict = false,
  onResume,
  onDiscard,
}) => {
  const renderStatusPill = () => {
    if (status === 'idle' || status === 'succeeded') return null;

    const tagMap: Record<string, { color: string; icon: React.ReactNode; label: string }> = {
      unsaved: { color: 'default', icon: <HistoryOutlined />, label: 'Unsaved changes' },
      saving: { color: 'processing', icon: <LoadingOutlined />, label: 'Saving locally...' },
      saved: { color: 'success', icon: <CheckCircleOutlined />, label: 'Draft saved on this device' },
      recovered: { color: 'success', icon: <HistoryOutlined />, label: 'Draft recovered' },
      offline: { color: 'warning', icon: <DisconnectOutlined />, label: 'Offline — draft is safe locally' },
      reconnected: { color: 'cyan', icon: <CloudSyncOutlined />, label: 'Connection restored' },
      submitting: { color: 'processing', icon: <LoadingOutlined />, label: 'Submitting safely...' },
      unknown: {
        color: 'orange',
        icon: <ExclamationCircleOutlined />,
        label: 'Submission outcome unknown — safe retry ready',
      },
      failed: { color: 'error', icon: <WarningOutlined />, label: 'Submission failed — draft preserved' },
      conflict: { color: 'red', icon: <WarningOutlined />, label: statusMessage || 'Record modified elsewhere' },
      storageError: { color: 'warning', icon: <WarningOutlined />, label: statusMessage || 'Local draft storage warning' },
    };

    const cfg = tagMap[status];
    if (!cfg) return null;

    return (
      <div style={{ marginBottom: 12, display: 'flex', justifyContent: 'flex-end' }}>
        <Tag color={cfg.color} icon={cfg.icon} style={{ marginInlineEnd: 0 }}>
          {cfg.label}
        </Tag>
      </div>
    );
  };

  return (
    <>
      {renderStatusPill()}
      {recoverableDraft && (
        <Alert
          type={hasServerConflict ? 'warning' : 'info'}
          showIcon
          icon={<HistoryOutlined />}
          style={{ marginBottom: 16 }}
          message={
            hasServerConflict
              ? 'This record was modified elsewhere since your draft was saved'
              : 'An unfinished draft was found on this device'
          }
          description={
            <Space direction="vertical" size={6} style={{ width: '100%', minWidth: 0 }}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                Last saved locally:{' '}
                {recoverableDraft.updatedAt
                  ? new Date(recoverableDraft.updatedAt).toLocaleString()
                  : 'recently'}
                {recoverableDraft.submissionState === 'unknown'
                  ? ' (Previous submission timed out or was interrupted; resuming will reuse the same idempotency key to prevent duplicates.)'
                  : ''}
              </Text>
              {hasServerConflict && (
                <Text type="warning" style={{ fontSize: 12 }}>
                  Review the latest server values before saving so you do not overwrite another user&apos;s changes.
                </Text>
              )}
              <Space wrap size={8} style={{ marginTop: 2 }}>
                <Button size="small" type="primary" onClick={onResume}>
                  {hasServerConflict ? 'Load Draft to Review' : 'Resume Draft'}
                </Button>
                <Button size="small" onClick={onDiscard}>
                  Discard
                </Button>
              </Space>
            </Space>
          }
        />
      )}
    </>
  );
};
