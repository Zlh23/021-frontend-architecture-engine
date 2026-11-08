import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  distDir: process.env.FE_TEST_DIST_DIR || ".next",
  cacheComponents: true,
  partialPrefetching: true,
  transpilePackages: ["@021/frontend-engine-ui"],
};

export default nextConfig;
