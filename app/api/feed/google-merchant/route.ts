import { NextResponse, connection } from "next/server";
import { productSlug } from "@/core/domain/entities/product";
import { container } from "@/infrastructure/di/container";

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function toAbsoluteUrl(url: string | null | undefined, siteUrl: string): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `${siteUrl}${trimmed.startsWith("/") ? "" : "/"}${trimmed}`;
}

export async function GET() {
  await connection();

  const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || "https://brandnivi.com").replace(/\/+$/, "");

  const [products, shippingOptions] = await Promise.all([
    container.listProducts().execute({ status: "active" }),
    container.getShippingOptions().catch(() => []),
  ]);

  const standardShipping =
    shippingOptions.find((o) => o.type === "standard") ?? shippingOptions[0];
  const shippingPriceInr = standardShipping
    ? (standardShipping.rateMinor / 100).toFixed(2)
    : "0.00";

  const itemsXml = products
    .map((p) => {
      const link = `${siteUrl}/products/${productSlug(p)}`;
      const primaryImg =
        toAbsoluteUrl(p.primaryImageUrl, siteUrl) ||
        toAbsoluteUrl(p.gallery[0], siteUrl);

      const additionalImgs = p.gallery
        .map((g) => toAbsoluteUrl(g, siteUrl))
        .filter((u): u is string => Boolean(u) && u !== primaryImg)
        .slice(0, 10);

      const regularMinor = p.price.minor;
      let saleMinor: number | null = null;
      if (p.offer?.active) {
        const discounted =
          p.offer.type === "percent"
            ? Math.round(regularMinor * (1 - p.offer.percent / 100))
            : Math.max(0, regularMinor - p.offer.amount.minor);
        if (discounted < regularMinor) {
          saleMinor = discounted;
        }
      }

      const availability = p.stock > 0 ? "in_stock" : "out_of_stock";
      const description = (p.description || p.name).trim();

      const lines = [
        `    <item>`,
        `      <g:id>${escapeXml(p.sku || p.id)}</g:id>`,
        `      <g:title>${escapeXml(p.name)}</g:title>`,
        `      <g:description>${escapeXml(description)}</g:description>`,
        `      <g:link>${escapeXml(link)}</g:link>`,
        ...(primaryImg ? [`      <g:image_link>${escapeXml(primaryImg)}</g:image_link>`] : []),
        ...additionalImgs.map(
          (img) => `      <g:additional_image_link>${escapeXml(img)}</g:additional_image_link>`,
        ),
        `      <g:availability>${availability}</g:availability>`,
        `      <g:price>${(regularMinor / 100).toFixed(2)} INR</g:price>`,
        ...(saleMinor !== null
          ? [`      <g:sale_price>${(saleMinor / 100).toFixed(2)} INR</g:sale_price>`]
          : []),
        `      <g:brand>NiVi</g:brand>`,
        `      <g:condition>new</g:condition>`,
        ...(p.category ? [`      <g:product_type>${escapeXml(p.category)}</g:product_type>`] : []),
        `      <g:shipping>`,
        `        <g:country>IN</g:country>`,
        `        <g:service>${escapeXml(standardShipping?.name || "Standard Shipping")}</g:service>`,
        `        <g:price>${shippingPriceInr} INR</g:price>`,
        `      </g:shipping>`,
        `    </item>`,
      ];

      return lines.join("\n");
    })
    .join("\n");

  const xml = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">`,
    `  <channel>`,
    `    <title>NiVi Sarees Product Feed</title>`,
    `    <link>${escapeXml(siteUrl)}</link>`,
    `    <description>Curated handcrafted sarees by NiVi, delivered across India.</description>`,
    itemsXml,
    `  </channel>`,
    `</rss>`,
  ].join("\n");

  return new NextResponse(xml, {
    status: 200,
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
    },
  });
}
