import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // PDF generation reads these files using a computed path at runtime.
  outputFileTracingIncludes: {
    "/*": ["thai-400", "latin-400", "thai-700", "latin-700"].map(
      (face) => `./node_modules/@fontsource/noto-sans-thai/files/noto-sans-thai-${face}-normal.woff`,
    ),
  },
};

export default nextConfig;
