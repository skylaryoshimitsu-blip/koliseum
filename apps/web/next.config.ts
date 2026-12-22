import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /** `@koliseum/core` is published as TypeScript source from the workspace. */
  transpilePackages: ["@koliseum/core"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
