import { NextRequest, NextResponse } from 'next/server';
import { storeUrlForDevice } from '@/lib/download/store-redirect';

// The destination depends on the requesting device; never let a CDN or browser
// cache one customer's redirect and serve it to another device.
export const dynamic = 'force-dynamic';

export function GET(request: NextRequest): NextResponse {
  const destination = storeUrlForDevice(
    request.headers.get('user-agent'),
    request.headers.get('sec-ch-ua-platform'),
  );

  const response = NextResponse.redirect(destination, 302);
  response.headers.set('Cache-Control', 'private, no-store, max-age=0');
  response.headers.set('Vary', 'User-Agent, Sec-CH-UA-Platform');

  return response;
}
