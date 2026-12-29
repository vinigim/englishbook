/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    serverActions: { bodySizeLimit: "2mb" },
  },
  async redirects() {
    return [
      // A raiz do site leva direto à agenda do Lux Derma.
      { source: "/", destination: "/derma-lux", permanent: false },
      // Atalhos para o registro de envios, que mora em /derma-lux/leads/envios
      // (#200, ideia 3): os dois davam 404.
      { source: "/envios", destination: "/derma-lux/leads/envios", permanent: false },
      { source: "/derma-lux/envios", destination: "/derma-lux/leads/envios", permanent: false },
    ];
  },
};

export default nextConfig;
