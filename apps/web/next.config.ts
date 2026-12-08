import type { NextConfig } from "next";

// No `transpilePackages`: Turbopack transpiles workspace packages
// automatically under the App Router (see the transpilePackages page in
// node_modules/next/dist/docs).
const nextConfig: NextConfig = {
  typedRoutes: true,
  cacheComponents: true,
  // Unset behaves like false but makes `next build` warn. False keeps the
  // per-link prefetching the dashboard was built and tested against; turning
  // on Partial Prefetching changes what a navigation fetches, so it is a
  // separate change (see the partialPrefetching page in node_modules/next/dist/docs).
  partialPrefetching: false,
};

export default nextConfig;
