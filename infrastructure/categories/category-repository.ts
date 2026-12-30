import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { Category } from "@/core/domain/entities/category";
import { container } from "@/infrastructure/di/container";

const IMAGES_FILE = path.join(process.cwd(), "data", "category-images.json");
const SEO_FILE = path.join(process.cwd(), "data", "category-seo.json");
const R2_SEO_KEY = "settings/category-seo.json";

interface ZohoCategoryRaw {
  category_id: string;
  name: string;
  description?: string;
  url?: string;
  parent_category_id?: string;
  visibility?: boolean;
}

interface ZohoCategoriesResponse {
  code: number;
  message: string;
  categories: ZohoCategoryRaw[];
}

export class CategoryRepository {
  private r2Client: S3Client | null = null;

  private getR2(): { client: S3Client; bucketName: string } | null {
    const accountId = process.env.R2_ACCOUNT_ID;
    const accessKeyId = process.env.R2_ACCESS_KEY_ID;
    const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
    const bucketName = process.env.R2_BUCKET_NAME;

    if (!accountId || !accessKeyId || !secretAccessKey || !bucketName) {
      return null;
    }

    if (!this.r2Client) {
      this.r2Client = new S3Client({
        region: "auto",
        endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
        credentials: {
          accessKeyId,
          secretAccessKey,
        },
      });
    }

    return { client: this.r2Client, bucketName };
  }

  private async getSeoMap(): Promise<Record<string, string>> {
    const r2 = this.getR2();
    if (r2) {
      try {
        const res = await r2.client.send(
          new GetObjectCommand({ Bucket: r2.bucketName, Key: R2_SEO_KEY }),
        );
        const text = await res.Body?.transformToString();
        if (text) {
          const parsed = JSON.parse(text) as Record<string, string>;
          fs.mkdir(path.dirname(SEO_FILE), { recursive: true })
            .then(() => fs.writeFile(SEO_FILE, JSON.stringify(parsed, null, 2), "utf-8"))
            .catch(() => {});
          return parsed;
        }
      } catch (err: unknown) {
        const code = (err as { name?: string })?.name;
        if (code !== "NoSuchKey") {
          console.warn("[CategoryRepository] R2 SEO read failed, falling back to local file:", err);
        }
      }
    }

    try {
      const content = await fs.readFile(SEO_FILE, "utf-8");
      return JSON.parse(content) as Record<string, string>;
    } catch {
      return {};
    }
  }

  private async saveSeoMap(map: Record<string, string>): Promise<void> {
    const r2 = this.getR2();
    if (r2) {
      try {
        await r2.client.send(
          new PutObjectCommand({
            Bucket: r2.bucketName,
            Key: R2_SEO_KEY,
            Body: Buffer.from(JSON.stringify(map, null, 2)),
            ContentType: "application/json",
          }),
        );
      } catch (err) {
        console.error("[CategoryRepository] Failed writing category SEO to R2:", err);
      }
    }

    try {
      await fs.mkdir(path.dirname(SEO_FILE), { recursive: true });
      await fs.writeFile(SEO_FILE, JSON.stringify(map, null, 2), "utf-8");
    } catch (err) {
      console.error("[CategoryRepository] Failed writing category-seo.json:", err);
    }
  }

  private async getImageMap(): Promise<Record<string, string>> {
    try {
      const content = await fs.readFile(IMAGES_FILE, "utf-8");
      return JSON.parse(content);
    } catch {
      return {};
    }
  }

  private async saveImageMap(map: Record<string, string>): Promise<void> {
    try {
      await fs.mkdir(path.dirname(IMAGES_FILE), { recursive: true });
      await fs.writeFile(IMAGES_FILE, JSON.stringify(map, null, 2), "utf-8");
    } catch (err) {
      console.error("[CategoryRepository] Failed writing category-images.json:", err);
    }
  }

  async list(): Promise<Category[]> {
    try {
      const http = container.getZohoHttp();
      const res = await http.get<ZohoCategoriesResponse>("categories");
      const rawCategories = res.categories || [];
      const [imageMap, seoMap] = await Promise.all([this.getImageMap(), this.getSeoMap()]);

      // Filter out ROOT or invalid categories
      const validZohoCategories: Category[] = rawCategories
        .filter((c) => c.category_id !== "-1" && c.name?.toUpperCase() !== "ROOT")
        .map((c, index) => {
          const slug = (c.url || c.name || "")
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9_-]/g, "-");
          return {
            id: c.category_id,
            name: c.name,
            slug,
            description: c.description || null,
            seoText: seoMap[slug] || seoMap[c.category_id] || null,
            imageUrl: imageMap[slug] || imageMap[c.category_id] || null,
            displayOrder: index + 1,
          };
        });

      return validZohoCategories;
    } catch (err) {
      console.error("[CategoryRepository] Failed fetching categories from Zoho Books:", err);
      return [];
    }
  }

  async getBySlug(slug: string): Promise<Category | null> {
    const all = await this.list();
    const clean = slug.toLowerCase().trim();
    const exact = all.find((c) => c.slug.toLowerCase() === clean);
    if (exact) return exact;

    const cleanCompact = clean.replace(/[^a-z0-9]/g, "");
    const compactMatch = all.find(
      (c) =>
        c.slug.replace(/[^a-z0-9]/g, "") === cleanCompact ||
        c.name.toLowerCase().replace(/[^a-z0-9]/g, "") === cleanCompact
    );
    if (compactMatch) return compactMatch;

    return (
      all.find(
        (c) =>
          c.slug.toLowerCase().includes(clean) ||
          clean.includes(c.slug.toLowerCase()) ||
          c.name.toLowerCase().includes(clean) ||
          clean.includes(c.name.toLowerCase())
      ) ?? null
    );
  }

  async upsert(category: Category): Promise<Category> {
    const http = container.getZohoHttp();
    const imageMap = await this.getImageMap();
    const cleanSlug = category.slug.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-");

    // Check if category already exists in Zoho
    const existing = await this.list();
    const match = existing.find(
      (c) =>
        (category.id && c.id === category.id) ||
        c.slug.toLowerCase() === cleanSlug ||
        c.name.toLowerCase() === category.name.trim().toLowerCase(),
    );

    let savedId = category.id;

    if (match && match.id && /^\d+$/.test(match.id)) {
      // Update existing in Zoho
      savedId = match.id;
      await http.put(`categories/${match.id}`, {
        name: category.name.trim(),
        description: category.description || "",
      });
    } else {
      // Create new in Zoho
      const res = await http.post<{ code: number; category: ZohoCategoryRaw }>("categories", {
        name: category.name.trim(),
        parent_category_id: "-1",
        description: category.description || "",
      });
      if (res.category?.category_id) {
        savedId = res.category.category_id;
      }
    }

    // Save cover image if provided
    if (category.imageUrl) {
      imageMap[cleanSlug] = category.imageUrl;
      if (savedId) imageMap[savedId] = category.imageUrl;
      await this.saveImageMap(imageMap);
    }

    // Save or clear SEO text if provided
    const seoMap = await this.getSeoMap();
    if (category.seoText !== undefined) {
      const trimmedSeo = (category.seoText || "").trim();
      if (trimmedSeo) {
        seoMap[cleanSlug] = trimmedSeo;
        if (savedId) seoMap[savedId] = trimmedSeo;
      } else {
        delete seoMap[cleanSlug];
        if (savedId) delete seoMap[savedId];
      }
      await this.saveSeoMap(seoMap);
    }

    return {
      ...category,
      id: savedId || cleanSlug,
      slug: cleanSlug,
      seoText:
        category.seoText !== undefined
          ? category.seoText?.trim() || null
          : (savedId ? seoMap[savedId] : null) || seoMap[cleanSlug] || null,
      imageUrl: category.imageUrl || (savedId ? imageMap[savedId] : null) || imageMap[cleanSlug] || null,
    };
  }

  async delete(slugOrId: string): Promise<void> {
    const http = container.getZohoHttp();
    const all = await this.list();
    const target = all.find(
      (c) =>
        c.id === slugOrId ||
        c.slug.toLowerCase() === slugOrId.toLowerCase(),
    );

    if (target && target.id && /^\d+$/.test(target.id)) {
      try {
        await http.delete(`categories/${target.id}`);
      } catch (err) {
        console.error(`[CategoryRepository] Failed deleting category ${target.id} from Zoho:`, err);
      }
    }

    // Clean up image and SEO mappings
    const [imageMap, seoMap] = await Promise.all([this.getImageMap(), this.getSeoMap()]);
    if (target) {
      delete imageMap[target.slug];
      delete imageMap[target.id];
      delete seoMap[target.slug];
      delete seoMap[target.id];
      await Promise.all([this.saveImageMap(imageMap), this.saveSeoMap(seoMap)]);
    }
  }
}

export const categoryRepository = new CategoryRepository();
