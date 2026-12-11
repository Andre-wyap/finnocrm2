import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Builds use webpack (see package.json): Hostinger's build server stops the
  // separate process Turbopack starts for CSS.
  // That server also reports 58 CPUs, so Next would start 57 build workers and
  // run out of memory. Same settings as the andrew.my project.
  experimental: { cpus: 4 },
};

export default nextConfig;
