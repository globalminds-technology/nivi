export interface Category {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  seoText?: string | null;
  imageUrl: string | null;
  displayOrder?: number;
}
