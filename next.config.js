const path = require('path');

/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: { cpus: 2 },
  serverExternalPackages: ['playwright-core'],
  webpack: (config) => {
    config.resolve.alias['@'] = path.join(__dirname, 'src');
    return config;
  },
};

module.exports = nextConfig;
