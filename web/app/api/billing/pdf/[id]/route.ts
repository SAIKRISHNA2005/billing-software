import { NextRequest, NextResponse } from 'next/server';
import { getSessionToken } from '@/lib/server/session';
import { mapBillData, BillNotFoundError, InvalidBillIdentifierError } from '@/lib/server/pdf/billDataMapper';
import { generateBillHtml } from '@/lib/server/pdf/billTemplate';
import { generateBillPdfBuffer, generateBillPdfBase64 } from '@/lib/server/pdf/billPdfGenerator';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json({ success: false, message: 'Unauthorized session' }, { status: 401 });
    }

    const billId = (await params).id;
    if (!billId || !billId.trim()) {
      return NextResponse.json({ success: false, message: 'Bill ID is required' }, { status: 400 });
    }

    // 1. Fetch & map bill data from Excel / Production sources
    const billData = await mapBillData(billId, sessionToken);

    // 2. Render structured HTML using the Sri Ponniamman Trans A4 bill template
    const html = generateBillHtml(billData);

    const safeNumber = (billData.billNumber || billData.id).replace(/[\/\\]/g, '-');
    const filename = `Invoice_${safeNumber}.pdf`;

    const searchParams = req.nextUrl.searchParams;
    const format = searchParams.get('format');

    // If direct PDF streaming is requested
    if (format === 'pdf' || format === 'binary') {
      try {
        const pdfBuffer = await generateBillPdfBuffer(html);
        return new NextResponse(new Uint8Array(pdfBuffer), {
          status: 200,
          headers: {
            'Content-Type': 'application/pdf',
            'Content-Disposition': `attachment; filename="${filename}"`,
            'Cache-Control': 'no-cache, no-store, must-revalidate',
          },
        });
      } catch (pdfErr) {
        console.warn('[BillPDFRoute] Server-side PDF generation unavailable in this environment, falling back to HTML stream:', pdfErr);
        return new NextResponse(html, {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'X-PDF-Fallback': 'html',
          },
        });
      }
    }

    // Default: Return JSON with Base64 for the Processed Bills UI instant download
    let pdfBase64: string | null = null;
    try {
      pdfBase64 = await generateBillPdfBase64(html);
    } catch (pdfErr) {
      console.warn('[BillPDFRoute] Server-side Puppeteer PDF rendering unavailable (e.g., serverless/Vercel):', pdfErr);
    }

    return NextResponse.json({
      success: true,
      data: {
        billId: billData.id,
        billNumber: billData.billNumber,
        pdfBase64,
        html,
        amountInWords: billData.totalInWords,
        clientName: billData.client.name,
        totalAmount: billData.totals.grandTotal,
        taxAmount: billData.totals.taxAmount ?? 0,
        paidAmount: billData.totals.paidAmount ?? 0,
        outstandingAmount: billData.totals.outstandingAmount ?? 0,
        snapshotSource: billData.snapshotSource,
        snapshotWarning: billData.snapshotWarning,
      },
      message: pdfBase64 ? 'Bill PDF generated successfully' : 'Bill HTML rendered successfully (Client Print mode)',
    });
  } catch (error: unknown) {
    console.error('[BillPDFRoute] Error:', error);
    if (error instanceof InvalidBillIdentifierError) {
      return NextResponse.json(
        { success: false, data: null, message: error.message },
        { status: 400 }
      );
    }
    if (error instanceof BillNotFoundError) {
      return NextResponse.json(
        { success: false, data: null, message: error.message },
        { status: 404 }
      );
    }
    const statusCode = typeof (error as any)?.status === 'number' ? (error as any).status : null;
    if (statusCode === 401 || statusCode === 403) {
      return NextResponse.json(
        { success: false, data: null, message: statusCode === 401 ? 'Unauthorized session' : 'Forbidden' },
        { status: statusCode }
      );
    }
    return NextResponse.json(
      {
        success: false,
        data: null,
        message: 'Failed to generate bill PDF',
      },
      { status: 500 }
    );
  }
}
