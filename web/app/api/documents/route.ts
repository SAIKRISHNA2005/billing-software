import { NextRequest, NextResponse } from 'next/server';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';
import { DocumentUploadSchema, validateBody, parseJsonObject } from '@/lib/server/validation';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json(
        { success: false, data: null, message: 'Unauthorized session' },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(req.url);
    const vehicleId = searchParams.get('vehicleId') || searchParams.get('id');

    if (!vehicleId) {
      return NextResponse.json(
        { success: false, data: null, message: 'vehicleId query parameter is required' },
        { status: 400 }
      );
    }

    const result = await callAppsScript('documents.list', { vehicleId }, sessionToken);
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, data: null, message: error.message || 'Failed to fetch vehicle documents' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json(
        { success: false, data: null, message: 'Unauthorized session' },
        { status: 401 }
      );
    }

    const __parsed___raw_body = await parseJsonObject(req);
    if (!__parsed___raw_body.ok) {
      return NextResponse.json(__parsed___raw_body.body, { status: __parsed___raw_body.status });
    }
    const __raw_body = __parsed___raw_body.data;
    const __val_body = validateBody(__raw_body, DocumentUploadSchema);
    if (!__val_body.ok) {
      return NextResponse.json({ success: false, data: null, message: __val_body.message, errors: __val_body.errors }, { status: 400 });
    }
    const body = __val_body.data as any;
    if (!body || !body.vehicleId) {
      return NextResponse.json(
        { success: false, data: null, message: 'vehicleId is required' },
        { status: 400 }
      );
    }

    // Align server-side web limit with UI (3 MB raw per file -> ~4 MB base64 JSON, under Vercel 4.5 MB cap)
    const MAX_WEB_UPLOAD_BYTES = 3 * 1024 * 1024;
    const incomingFiles: Array<{ base64Data?: string; fileName?: string }> = Array.isArray(body.files)
      ? body.files
      : body.base64Data
        ? [body]
        : [];
    let totalApproxBytes = 0;
    for (const f of incomingFiles) {
      const b64Len = typeof f?.base64Data === 'string' ? f.base64Data.length : 0;
      const approxBytes = Math.ceil((b64Len * 3) / 4);
      totalApproxBytes += approxBytes;
      if (approxBytes > MAX_WEB_UPLOAD_BYTES) {
        return NextResponse.json(
          {
            success: false,
            data: null,
            message: `VALIDATION_ERROR: File "${f.fileName || 'document'}" exceeds the maximum allowed web upload size of 3 MB.`,
            errors: [{ code: 'PAYLOAD_TOO_LARGE', message: 'File exceeds 3 MB web upload limit' }],
          },
          { status: 413 }
        );
      }
    }
    if (totalApproxBytes > MAX_WEB_UPLOAD_BYTES) {
      return NextResponse.json(
        {
          success: false,
          data: null,
          message: 'VALIDATION_ERROR: Combined upload batch exceeds the maximum allowed web upload size of 3 MB per request.',
          errors: [{ code: 'PAYLOAD_TOO_LARGE', message: 'Upload batch exceeds 3 MB web upload limit' }],
        },
        { status: 413 }
      );
    }

    const result = await callAppsScript('documents.upload', body, sessionToken);
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, data: null, message: error.message || 'Failed to upload vehicle documents' },
      { status: 500 }
    );
  }
}
