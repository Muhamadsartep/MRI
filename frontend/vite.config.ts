import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const BACKEND = process.env["BACKEND_URL"] ?? "http://localhost:3001";

// In dev the app is same-origin with the backend too: everything except the UI goes to port 3001.
const proxied = Object.fromEntries(
  ["/api", "/health", "/ohif", "/dicom-web", "/wado"].map((p) => [p, { target: BACKEND, changeOrigin: false }]),
);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    rolldownOptions: {
      output: {
        // React + router rarely change between releases: their own file stays cached across app updates.
        codeSplitting: {
          groups: [{ name: "react-vendor", test: /node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/ }],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: proxied,
  },
});
