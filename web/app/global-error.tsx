'use client';

import React, { useEffect } from 'react';
import { Button, Result } from 'antd';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('[GlobalError]', error);
  }, [error]);

  return (
    <html lang="en">
      <body className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
        <Result
          status="error"
          title="Unexpected Application Error"
          subTitle="An unexpected error occurred while rendering the TMS application. Your saved drafts remain protected in local storage."
          extra={[
            <Button type="primary" key="retry" onClick={() => reset()}>
              Try Again
            </Button>,
            <Button key="home" onClick={() => { window.location.href = '/dashboard'; }}>
              Go to Dashboard
            </Button>,
          ]}
        />
      </body>
    </html>
  );
}
