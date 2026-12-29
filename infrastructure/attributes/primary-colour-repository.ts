import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

export const DEFAULT_PRIMARY_COLOURS = [
  "Red / Maroon",
  "Green / Emerald / Olive",
  "Royal Blue / Navy / Indigo",
  "Blush Pink / Rose",
  "Lavender / Purple",
  "Mint / Sage",
  "Beige / Cream / Ivory",
  "Rust / Mustard / Turmeric",
  "Coral / Peach / Fuchsia",
  "Black / Charcoal",
] as const;

const COLOURS_FILE = path.join(process.cwd(), "data", "primary-colours.json");
const R2_COLOURS_KEY = "settings/primary-colours.json";

/**
 * Persists the admin-managed list of Primary Colour options in Cloudflare R2
 * with a local `data/primary-colours.json` fallback.
 */
export class PrimaryColourRepository {
  private r2Client: S3Client | null = null;
  private memoryCache: { data: string[]; timestamp: number } | null = null;
  private readonly CACHE_TTL_MS = 10_000;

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

  private normalizeList(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [...DEFAULT_PRIMARY_COLOURS];
    const seen = new Set<string>();
    const result: string[] = [];

    for (const item of raw) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim();
      if (!trimmed) continue;
      const key = trimmed.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(trimmed);
    }

    return result.length > 0 ? result : [...DEFAULT_PRIMARY_COLOURS];
  }

  async list(): Promise<string[]> {
    if (this.memoryCache && Date.now() - this.memoryCache.timestamp < this.CACHE_TTL_MS) {
      return this.memoryCache.data;
    }

    const r2 = this.getR2();
    if (r2) {
      try {
        const res = await r2.client.send(
          new GetObjectCommand({
            Bucket: r2.bucketName,
            Key: R2_COLOURS_KEY,
          }),
        );
        const text = await res.Body?.transformToString();
        if (text) {
          const colours = this.normalizeList(JSON.parse(text));
          this.memoryCache = { data: colours, timestamp: Date.now() };
          fs.mkdir(path.dirname(COLOURS_FILE), { recursive: true })
            .then(() => fs.writeFile(COLOURS_FILE, JSON.stringify(colours, null, 2), "utf-8"))
            .catch(() => {});
          return colours;
        }
      } catch (err: unknown) {
        const code = (err as { name?: string })?.name;
        if (code !== "NoSuchKey") {
          console.warn("[PrimaryColourRepository] R2 read failed, falling back to local file:", err);
        }
      }
    }

    try {
      const content = await fs.readFile(COLOURS_FILE, "utf-8");
      const colours = this.normalizeList(JSON.parse(content));
      this.memoryCache = { data: colours, timestamp: Date.now() };
      return colours;
    } catch {
      const defaults = [...DEFAULT_PRIMARY_COLOURS];
      this.memoryCache = { data: defaults, timestamp: Date.now() };
      return defaults;
    }
  }

  async add(rawColour: string): Promise<{ colour: string; colours: string[] }> {
    const trimmed = rawColour.trim();
    if (!trimmed) {
      throw new Error("Colour name cannot be empty.");
    }

    // Force fresh read before mutating
    this.memoryCache = null;
    const existing = await this.list();

    const match = existing.find((c) => c.toLowerCase() === trimmed.toLowerCase());
    if (match) {
      return { colour: match, colours: existing };
    }

    const updated = [...existing, trimmed];

    const r2 = this.getR2();
    if (r2) {
      await r2.client.send(
        new PutObjectCommand({
          Bucket: r2.bucketName,
          Key: R2_COLOURS_KEY,
          Body: Buffer.from(JSON.stringify(updated, null, 2)),
          ContentType: "application/json",
        }),
      );
    }

    try {
      await fs.mkdir(path.dirname(COLOURS_FILE), { recursive: true });
      await fs.writeFile(COLOURS_FILE, JSON.stringify(updated, null, 2), "utf-8");
    } catch (err) {
      console.warn("[PrimaryColourRepository] Failed writing local primary-colours.json:", err);
    }

    this.memoryCache = { data: updated, timestamp: Date.now() };
    return { colour: trimmed, colours: updated };
  }

  async rename(
    rawOldColour: string,
    rawNewColour: string,
  ): Promise<{ colour: string; colours: string[] }> {
    const oldTrimmed = rawOldColour.trim();
    const newTrimmed = rawNewColour.trim();
    if (!oldTrimmed || !newTrimmed) {
      throw new Error("Colour name cannot be empty.");
    }

    this.memoryCache = null;
    const existing = await this.list();

    const oldIndex = existing.findIndex((c) => c.toLowerCase() === oldTrimmed.toLowerCase());
    const duplicateIndex = existing.findIndex((c) => c.toLowerCase() === newTrimmed.toLowerCase());

    let updated: string[];
    if (oldIndex === -1) {
      updated = duplicateIndex === -1 ? [...existing, newTrimmed] : [...existing];
    } else if (duplicateIndex !== -1 && duplicateIndex !== oldIndex) {
      // Target name already exists elsewhere: drop the old entry to avoid duplicates
      updated = existing.filter((_, idx) => idx !== oldIndex);
    } else {
      updated = existing.map((c, idx) => (idx === oldIndex ? newTrimmed : c));
    }

    const r2 = this.getR2();
    if (r2) {
      await r2.client.send(
        new PutObjectCommand({
          Bucket: r2.bucketName,
          Key: R2_COLOURS_KEY,
          Body: Buffer.from(JSON.stringify(updated, null, 2)),
          ContentType: "application/json",
        }),
      );
    }

    try {
      await fs.mkdir(path.dirname(COLOURS_FILE), { recursive: true });
      await fs.writeFile(COLOURS_FILE, JSON.stringify(updated, null, 2), "utf-8");
    } catch (err) {
      console.warn("[PrimaryColourRepository] Failed writing local primary-colours.json:", err);
    }

    this.memoryCache = { data: updated, timestamp: Date.now() };
    return { colour: newTrimmed, colours: updated };
  }
}

export const primaryColourRepository = new PrimaryColourRepository();
