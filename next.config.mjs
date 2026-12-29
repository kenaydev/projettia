/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    serverActions: true,
  },
  // Mobile-first optimizations
  compress: true,
  poweredByHeader: false,
  reactStrictMode: true,
  swcMinify: true,
  // Next 13 has no patch for the image optimizer RCE advisories
  // (GHSA-2464-fhr4-w9xw, GHSA-2xp9-vwfh-vxw4), so keep /_next/image disabled.
  images: { unoptimized: true },
  // PWA-like optimizations for mobile
  headers: async () => {
    return [
      {
        source: '/:path*',
        headers: [
          {
            key: 'X-Frame-Options',
            value: 'DENY',
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'Referrer-Policy',
            value: 'origin-when-cross-origin',
          },
          // Mobile viewport protection
          {
            key: 'X-UA-Compatible',
            value: 'IE=edge',
          },
        ],
      },
    ]
  },
};

export default nextConfig;
