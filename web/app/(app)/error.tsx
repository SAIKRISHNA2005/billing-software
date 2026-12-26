'use client';

import React, { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Button, Result } from 'antd';

export default function AppSectionError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const router = useRouter();

  useEffect(() => {
    console.error('[AppSectionError]', error);
  }, [error]);

  return (
    <div className="p-8 flex items-center justify-center min-h-[60vh]">
      <Result
        status="500"
        title="Page temporarily unavailable"
        subTitle="An error occurred while rendering this module. No business records were modified."
        extra={[
          <Button type="primary" key="retry" onClick={() => reset()}>
            Retry
          </Button>,
          <Button key="dashboard" onClick={() => router.push('/dashboard')}>
            Dashboard
          </Button>,
        ]}
      />
    </div>
  );
}
