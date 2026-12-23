import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  base: mode === "diagnostics" ? "/diagnostics-ui/" : "/",
  build: {
    outDir: mode === "diagnostics" ? "dist-diagnostics" : "dist",
    assetsInlineLimit: 0,
    rolldownOptions: {
      input: mode === "diagnostics" ? "diagnostics.html" : "index.html",
      output: {
        strictExecutionOrder: true,
        codeSplitting: {
          groups: [
            {
              name: "react-vendor",
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 30,
            },
            {
              name: "motion-vendor",
              test: /node_modules[\\/](motion|motion-dom|motion-utils)[\\/]/,
              priority: 20,
            },
            {
              name: "icons-vendor",
              test: /node_modules[\\/]@tabler[\\/]icons-react[\\/]/,
              priority: 20,
            },
            {
              name: "vendor",
              test: /node_modules[\\/]/,
              priority: 10,
            },
          ],
        },
      },
    },
  },
  server: {
    host: "0.0.0.0",
    port: 5173
  }
}));
