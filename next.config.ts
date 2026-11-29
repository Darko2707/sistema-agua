import type { NextConfig } from 'next';
import { withSentryConfig } from '@sentry/nextjs';

// CSP estático compatible con páginas estáticas SSG/SSR de Next.js 16 y Checkout de Mercado Pago:
// un nonce por petición en proxy.ts rompería la hidratación de las páginas prerenderizadas estáticamente.
// Por ello se acotan explícitamente los orígenes permitidos en script-src, img-src, connect-src y frame-src,
// junto con object-src 'none', base-uri 'self' y frame-ancestors 'none'.
const isDev = process.env.NODE_ENV === 'development';
const isPlaywrightE2E = process.env.E2E_PLAYWRIGHT === '1';
const isPreview = process.env.VERCEL_ENV === 'preview';
const vercelLiveSources = isDev || isPreview
  ? ' https://vercel.live https://*.vercel.live'
  : '';
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' https://sdk.mercadopago.com https://http2.mlstatic.com${isDev ? " 'unsafe-eval'" : ''}${vercelLiveSources}`,
  "style-src 'self' 'unsafe-inline'",
  // Imágenes permitidas: propio dominio, blob/data previews, Vercel Blob y activos de Mercado Pago
  "img-src 'self' blob: data: https://*.public.blob.vercel-storage.com https://*.blob.vercel-storage.com https://*.mercadopago.com https://*.mercadolibre.com",
  "font-src 'self'",
  // APIs permitidas: propio dominio, Mercado Pago, Vercel Blob y Sentry ingest (global/US)
  `connect-src 'self' https://*.mercadopago.com https://*.mercadolibre.com https://*.blob.vercel-storage.com https://*.ingest.sentry.io https://*.ingest.us.sentry.io${vercelLiveSources} wss://*.vercel.live`,
  "frame-src 'self' https://www.mercadopago.com.mx https://www.mercadopago.com https://www.mercadolibre.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "upgrade-insecure-requests",
].join('; ');

const securityHeaders = [
  { key: 'Content-Security-Policy',   value: csp },
  { key: 'X-Content-Type-Options',    value: 'nosniff' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  { key: 'X-Frame-Options',           value: 'SAMEORIGIN' },
  { key: 'Referrer-Policy',           value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy',        value: 'camera=(), microphone=(), geolocation=(), interest-cohort=()' },
  { key: 'X-DNS-Prefetch-Control',    value: 'on' },
];

const serviceWorkerHeaders = [
  { key: 'Content-Type', value: 'application/javascript; charset=utf-8' },
  { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
  { key: 'Content-Security-Policy', value: "default-src 'self'; script-src 'self'" },
  { key: 'Service-Worker-Allowed', value: '/' },
];

const nextConfig: NextConfig = {
  // Keep Playwright's dev server independent from a developer's .next/dev cache and lock.
  ...(isPlaywrightE2E && isDev ? { distDir: '.next-e2e' } : {}),
  experimental: {
    // Evita colisiones de bloqueo EPERM concurrentes en el sistema de archivos de Windows
    ...(process.platform === 'win32' ? { cpus: 1 } : {}),
  },
  async headers() {
    return [
      { source: '/(.*)', headers: securityHeaders },
      { source: '/sw.js', headers: serviceWorkerHeaders },
    ];
  },
};

export default withSentryConfig(nextConfig, {
  org:     process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  silent:  true,
  // Source map upload requires SENTRY_AUTH_TOKEN; disable until CI pipeline is configured
  sourcemaps: { disable: !process.env.SENTRY_AUTH_TOKEN },
  // Disable auto-instrumentation: we use instrumentation.ts / instrumentation-client.ts instead.
  // This avoids conflicts with Next.js 16 breaking changes (proxy rename, etc.)
  webpack: {
    autoInstrumentServerFunctions: false,
    autoInstrumentMiddleware:      false,
    autoInstrumentAppDirectory:    false,
  },
});
