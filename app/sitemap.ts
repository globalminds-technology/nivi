import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { productSlug } from "@/core/domain/entities/product";
import { categoryRepository } from "@/infrastructure/categories/category-repository";
import { container } from "@/infrastructure/di/container";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  await connection();
  const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || "https://brandnivi.com").replace(/\/+$/, "");
  const now = new Date();

  const staticEntries: MetadataRoute.Sitemap = [
    { url: `${siteUrl}/`, lastModified: now, changeFrequency: "daily", priority: 1.0 },
    { url: `${siteUrl}/collections`, lastModified: now, changeFrequency: "daily", priority: 0.9 },
    { url: `${siteUrl}/offers`, lastModified: now, changeFrequency: "weekly", priority: 0.8 },
    { url: `${siteUrl}/quiz`, lastModified: now, changeFrequency: "monthly", priority: 0.7 },
    { url: `${siteUrl}/about`, lastModified: now, changeFrequency: "monthly", priority: 0.6 },
  ];

  const [products, categories] = await Promise.all([
    container.listProducts().execute({ status: "active" }).catch(() => []),
    categoryRepository.list().catch(() => []),
  ]);

  const categoryEntries: MetadataRoute.Sitemap = categories.map((c) => ({
    url: `${siteUrl}/collections?category=${encodeURIComponent(c.name)}`,
    lastModified: now,
    changeFrequency: "weekly",
    priority: 0.75,
  }));

  const productEntries: MetadataRoute.Sitemap = products.map((p) => ({
    url: `${siteUrl}/products/${productSlug(p)}`,
    lastModified: now,
    changeFrequency: "weekly",
    priority: 0.8,
  }));

  return [...staticEntries, ...categoryEntries, ...productEntries];
}
