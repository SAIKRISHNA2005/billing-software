import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { SESSION_COOKIE_NAME } from '@/lib/server/session';

const LoginSchema = z.object({
  email: z.string().email('Please enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

interface LoginResponseData {
  token: string;
  user: {
    id: string;
    name: string;
    email: string;
  };
}

export async function POST(req: NextRequest) {
  try {
    // Reject cross-origin login requests (CSRF defense-in-depth alongside SameSite=Lax)
    const originHeader = req.headers.get('origin');
    const hostHeader = req.headers.get('x-forwarded-host') || req.headers.get('host');
    if (originHeader && hostHeader) {
      try {
        const originHost = new URL(originHeader).host;
        if (originHost !== hostHeader) {
          return NextResponse.json(
            { success: false, data: null, message: 'Forbidden: Cross-origin request rejected' },
            { status: 403 }
          );
        }
      } catch {
        return NextResponse.json(
          { success: false, data: null, message: 'Forbidden: Invalid Origin header' },
          { status: 403 }
        );
      }
    }

    let body: Record<string, unknown>;
    try {
      const parsed = await req.json();
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return NextResponse.json(
          {
            success: false,
            data: null,
            message: 'Request body must be a valid JSON object',
            errors: [{ code: 'INVALID_JSON', message: 'Request body must be a valid JSON object' }],
          },
          { status: 400 }
        );
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        {
          success: false,
          data: null,
          message: 'Invalid JSON request body',
          errors: [{ code: 'INVALID_JSON', message: 'Request body must be valid JSON' }],
        },
        { status: 400 }
      );
    }

    const parseResult = LoginSchema.safeParse(body);

    if (!parseResult.success) {
      return NextResponse.json(
        {
          success: false,
          data: null,
          message: parseResult.error.issues[0]?.message || 'Invalid input',
          errors: parseResult.error.issues,
        },
        { status: 400 }
      );
    }

    const { email, password } = parseResult.data;

    // Resolve client IP and Geolocation
    const forwarded = req.headers.get('x-forwarded-for');
    const realIp = req.headers.get('x-real-ip');
    const cfIp = req.headers.get('cf-connecting-ip');
    const ip = forwarded ? forwarded.split(',')[0].trim() : realIp || cfIp || '127.0.0.1';

    const city = req.headers.get('x-vercel-ip-city') || req.headers.get('cf-ipcity');
    const region = req.headers.get('x-vercel-ip-country-region') || req.headers.get('cf-region');
    const country = req.headers.get('x-vercel-ip-country') || req.headers.get('cf-ipcountry');

    // Privacy minimization (F-26): store coarse city/region/country rather than raw GPS coordinates
    let location = body.location || body.clientLocation;
    if (typeof location === 'string') {
      location = location.replace(/\s*\[?GPS:[^\]]*\]?/gi, '').trim();
    }
    if (!location) {
      if (city && country) {
        location = `${city}, ${region ? region + ', ' : ''}${country}`;
      } else {
        location = 'Unknown location';
      }
    }

    // Call Google Apps Script backend
    const result = await callAppsScript<LoginResponseData>('auth.login', {
      email,
      password,
      location,
      ipAddress: ip,
    });

    if (!result.success || !result.data?.token) {
      const isBackendError = result.errors?.some(
        (e) =>
          e.code?.startsWith('APPS_SCRIPT_') ||
          e.code === 'BACKEND_CONNECTION_ERROR' ||
          e.code === 'INVALID_JSON_RESPONSE'
      );
      const isLocked = result.message?.toLowerCase().includes('locked');
      const status = isBackendError
        ? getHttpStatusForApiResponse(result)
        : isLocked
          ? 429
          : 401;

      return NextResponse.json(
        {
          success: false,
          data: null,
          message: result.message || 'Login failed. Please verify your credentials.',
          errors: result.errors,
        },
        { status }
      );
    }

    // Set httpOnly secure cookie with the opaque token (removed dead serverCache write; /api/auth/me validates authoritatively)
    const response = NextResponse.json({
      success: true,
      data: { user: result.data.user },
      message: 'Login successful',
    });

    response.cookies.set(SESSION_COOKIE_NAME, result.data.token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 7 * 24 * 60 * 60, // 7 days in seconds
    });

    return response;
  } catch (error: unknown) {
    console.error('[AuthLoginRoute] Unexpected error:', error);
    const msg = 'An unexpected error occurred during login';
    return NextResponse.json(
      {
        success: false,
        data: null,
        message: msg,
        errors: [{ code: 'INTERNAL_ERROR', message: msg }],
      },
      { status: 500 }
    );
  }
}
