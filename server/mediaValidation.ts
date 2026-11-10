export const mediaTypes = ["video/mp4", "video/webm", "video/quicktime"] as const;
export type MediaType = typeof mediaTypes[number];

export function matchesMediaSignature(bytes: Buffer, mimeType: MediaType): boolean {
  if (mimeType === "video/webm") return bytes.length >= 8 && bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) && bytes.subarray(0, Math.min(bytes.length, 4096)).includes(Buffer.from("webm"));
  if (bytes.length < 16 || bytes.toString("ascii", 4, 8) !== "ftyp") return false;
  const boxSize = bytes.readUInt32BE(0);
  if (boxSize < 16 || boxSize > bytes.length || boxSize > 4096 || (boxSize - 16) % 4 !== 0) return false;
  // HEIF/AVIF images also have an ftyp box; reject their brands even if labeled video.
  const imageBrands = new Set(["avif", "avis", "heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1"]);
  if (imageBrands.has(bytes.toString("ascii", 8, 12))) return false;
  for (let offset = 16; offset < boxSize; offset += 4) if (imageBrands.has(bytes.toString("ascii", offset, offset + 4))) return false;
  // These lightweight signatures are not a full codec/playability validation.
  return true;
}
