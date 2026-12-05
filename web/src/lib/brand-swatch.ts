// brand-swatch.ts：自 BrandIcon.hashMerchantSwatch 原样抽出（行为逐位不变），BrandIcon 改为从此处导入。
export function merchantSwatchIndex(merchant: string): number {
  const key = merchant.normalize("NFKC").trim().toLowerCase();
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % 8;
}
