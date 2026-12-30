import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || "https://brandnivi.com").replace(/\/+$/, "");

  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/", "/products/", "/collections/", "/api/images/", "/_next/image"],
        disallow: ["/admin/", "/checkout", "/cart", "/api/cron/", "/api/webhooks/", "/api/products"],
      },
    ],
    sitemap: `${siteUrl}/sitemap.xml`,
  };
}
