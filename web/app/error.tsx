'use client';

import React, { useEffect } from 'react';
import { Button, Result } from 'antd';

export default function RootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('[RootError]', error);
  }, [error]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
      <Result
        status="error"
        title="Something went wrong"
        subTitle="We hit an unexpected error loading this page. Your form drafts are safely preserved."
        extra={[
          <Button type="primary" key="retry" onClick={() => reset()}>
            Try Again
          </Button>,
          <Button key="home" onClick={() => { window.location.href = '/dashboard'; }}>
            Back to Dashboard
          </Button>,
        ]}
      />
    </div>
  );
}
