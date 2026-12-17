import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const PUMP_IPFS_URL = "https://pump.fun/api/ipfs";
const PLACEHOLDER_IMAGE_URL = "https://placehold.co/512x512.png?text=TST";

export type MetadataInput = {
  name: string;
  symbol: string;
  description: string;
  imagePath: string;
};

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** First non-empty string among the common URL/URI fields of an upload response. */
function pickUri(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const record = body as Record<string, unknown>;
  for (const key of ["metadataUri", "uri", "image", "imageUri", "imageUrl", "url"]) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

/** Download the placeholder image to `imagePath` if it is not already present. */
async function ensureImage(imagePath: string): Promise<void> {
  if (existsSync(imagePath)) return;
  const res = await fetch(PLACEHOLDER_IMAGE_URL);
  if (!res.ok) throw new Error(`failed to download placeholder image (HTTP ${res.status})`);
  writeFileSync(imagePath, Buffer.from(await res.arrayBuffer()));
  console.log(`downloaded placeholder image -> ${imagePath}`);
}

/**
 * Upload the image, then the metadata JSON {name, symbol, description, image}, to pump.fun's
 * IPFS endpoint, and return the metadata URI. Throws on any failure so the caller can abort
 * instead of launching with a placeholder.
 */
export async function uploadMetadata({ name, symbol, description, imagePath }: MetadataInput): Promise<string> {
  await ensureImage(imagePath);

  const image = readFileSync(imagePath);
  const form = new FormData();
  form.append("file", new Blob([image], { type: "image/png" }), basename(imagePath));
  const imageRes = await fetch(PUMP_IPFS_URL, { method: "POST", body: form });
  const imageText = await imageRes.text();
  if (!imageRes.ok) throw new Error(`image upload failed (HTTP ${imageRes.status}): ${imageText.slice(0, 200)}`);
  const imageUri = pickUri(parseJson(imageText));
  if (!imageUri) throw new Error(`image upload returned no URI: ${imageText.slice(0, 200)}`);
  console.log(`image uploaded -> ${imageUri}`);

  const metaRes = await fetch(PUMP_IPFS_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, symbol, description, image: imageUri }),
  });
  const metaText = await metaRes.text();
  if (!metaRes.ok) throw new Error(`metadata upload failed (HTTP ${metaRes.status}): ${metaText.slice(0, 200)}`);
  const metadataUri = pickUri(parseJson(metaText));
  if (!metadataUri) throw new Error(`metadata upload returned no metadataUri: ${metaText.slice(0, 200)}`);
  return metadataUri;
}
