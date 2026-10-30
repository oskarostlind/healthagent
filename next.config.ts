import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async rewrites() {
    return [
      { source: "/.well-known/oauth-authorization-server", destination: "/api/oauth-metadata/authorization-server" },
      { source: "/.well-known/oauth-authorization-server/:path*", destination: "/api/oauth-metadata/authorization-server" },
      { source: "/.well-known/openid-configuration", destination: "/api/oauth-metadata/authorization-server" },
      { source: "/.well-known/oauth-protected-resource", destination: "/api/oauth-metadata/protected-resource" },
      { source: "/.well-known/oauth-protected-resource/:path*", destination: "/api/oauth-metadata/protected-resource" },
    ];
  },
};

export default nextConfig;
