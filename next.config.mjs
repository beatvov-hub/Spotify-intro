/** @type {import('next').NextConfig} */
const isPages = process.env.GITHUB_PAGES === "true";
const repository = process.env.GITHUB_REPOSITORY?.split("/")[1] ?? "";
const basePath = isPages && !repository.endsWith(".github.io") ? `/${repository}` : "";

const nextConfig = isPages ? { output: "export", basePath, trailingSlash: true } : {};

export default nextConfig;
